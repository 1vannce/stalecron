import { hasSchedule, mentionsCron } from './schedule.mjs';

const DAY = 24 * 60 * 60 * 1000;
export const WARN_DAYS = 45;
export const LIMIT_DAYS = 60;
const REPOS_AT_ONCE = 4;
const PASSED = new Set(['success', 'neutral']);

// GitHub can put any text in a workflow name. Keep it on one line, with no control characters.
const clean = (text) => String(text ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim();

const repoPath = (fullName) => `/repos/${fullName.split('/').map(encodeURIComponent).join('/')}`;

const toRepo = (data) => ({
  name: data.full_name,
  owner: data.owner.login,
  private: data.private !== false,
  archived: data.archived === true,
  pushedAt: data.pushed_at ?? null,
});

async function listOwnedRepos(client, owner, result) {
  let me = null;
  try {
    me = (await client.get('/user')).login;
  } catch (error) {
    // The Actions GITHUB_TOKEN is not a user, so it gets a 403 here.
    if (error.kind !== 'forbidden') throw error;
  }
  const mine = me?.toLowerCase() === owner.toLowerCase();
  if (!mine) {
    result.publicOnly = true;
    result.notes.push(`Only public repos of ${owner} are checked, because the token does not belong to ${owner}.`);
  }
  const path = mine
    ? '/user/repos?affiliation=owner&per_page=100'
    : `/users/${encodeURIComponent(owner)}/repos?type=owner&per_page=100`;
  const repos = [];
  for await (const data of client.paginate(path)) {
    const repo = toRepo(data);
    if (repo.owner.toLowerCase() === owner.toLowerCase()) repos.push(repo);
  }
  return repos;
}

// 'yes', 'no' (no schedule in the file), 'gone' (no such file), 'unclear', or 'unreadable'.
async function readSchedule(client, repo, path, canReadCode) {
  let text;
  try {
    text = await client.getRaw(`${repoPath(repo.name)}/contents/${path.split('/').map(encodeURIComponent).join('/')}`);
  } catch (error) {
    if (error.kind === 'forbidden') return 'unreadable';
    if (error.kind === 'not_found') return (await canReadCode()) ? 'gone' : 'unreadable';
    throw error;
  }
  if (hasSchedule(text)) return 'yes';
  return mentionsCron(text) ? 'unclear' : 'no';
}

// Newest first. Reads more pages only while every run so far has failed.
async function readRuns(client, repo, workflowId) {
  const path = `${repoPath(repo.name)}/actions/workflows/${workflowId}/runs?event=schedule&exclude_pull_requests=true&per_page=50`;
  let lastRun = null;
  let failures = 0;
  for await (const run of client.paginate(path, 'workflow_runs')) {
    lastRun ??= { at: run.created_at, result: run.conclusion ?? run.status, url: run.html_url };
    // Unfinished and skipped runs say nothing about whether the workflow works.
    if (!run.conclusion || run.conclusion === 'skipped') continue;
    if (PASSED.has(run.conclusion)) break;
    failures++;
  }
  return { lastRun, failures };
}

function findProblems({ state, failures, daysSincePush }) {
  if (state === 'disabled_inactivity' || state === 'disabled_manually') return ['disabled'];
  if (state !== 'active') return [];
  const problems = [];
  if (failures > 0) problems.push('failing');
  if (daysSincePush !== null && daysSincePush >= WARN_DAYS) problems.push('inactive');
  return problems;
}

async function checkRepo(client, repo, now, result) {
  // Tells a missing file from a token that cannot read code. Asked at most once per repo.
  let codeAccess;
  const canReadCode = () =>
    (codeAccess ??= client.get(`${repoPath(repo.name)}/contents/`).then(
      () => true,
      (error) => {
        if (error.kind === 'forbidden' || error.kind === 'not_found') return false;
        throw error;
      },
    ));

  for await (const workflow of client.paginate(`${repoPath(repo.name)}/actions/workflows?per_page=100`, 'workflows')) {
    if (workflow.state === 'deleted') continue;
    const name = clean(workflow.name) || clean(workflow.path);
    try {
      // GitHub makes "dynamic/..." workflows itself (like code scanning). They have no file.
      const file = workflow.path.startsWith('.github/')
        ? await readSchedule(client, repo, workflow.path, canReadCode)
        : 'dynamic';
      const { lastRun, failures } = await readRuns(client, repo, workflow.id);
      if (!lastRun && file !== 'yes') {
        if (file === 'unreadable') {
          result.errors.push({
            kind: 'unreadable',
            repo: repo.name,
            private: repo.private,
            workflow: name,
            message: 'Could not read the workflow file, so it may have a schedule. The token needs "contents: read".',
          });
        }
        continue;
      }
      // It ran on a schedule before, but the file or its cron line is gone. Old failures no longer matter.
      const scheduled = file !== 'no' && file !== 'gone';
      const daysSincePush =
        repo.private || !repo.pushedAt ? null : Math.max(0, Math.floor((now - Date.parse(repo.pushedAt)) / DAY));
      const found = {
        repo: repo.name,
        private: repo.private,
        workflow: name,
        path: clean(workflow.path),
        url: workflow.html_url,
        scheduled,
        state: workflow.state,
        lastRun,
        failures,
        daysSincePush,
      };
      result.workflows.push({ ...found, problems: scheduled ? findProblems(found) : [] });
    } catch (error) {
      if (!error.kind || error.fatal) throw error;
      result.errors.push({ kind: error.kind, repo: repo.name, private: repo.private, workflow: name, message: error.message });
    }
  }
}

// repos: ['owner/name'], owners: ['name']. Reads only. Never throws for a GitHub error:
// it goes in `errors`, and `ok` is true only when there are no errors and no problems.
export async function check({ client, repos = [], owners = [], now = Date.now() }) {
  const result = {
    checkedAt: new Date(now).toISOString(),
    ok: false,
    publicOnly: false, // true when an owner's private repos could not be listed
    repos: 0,
    workflows: [],
    errors: [],
    notes: [],
  };
  let fatal = null;
  // `where` is the repo, when the error belongs to one. Unknown visibility stays null.
  const record = (error, where = {}) => {
    if (!error.kind) throw error; // a bug, not a GitHub error
    if (error.fatal) fatal ??= error;
    else result.errors.push({ kind: error.kind, repo: null, private: null, workflow: null, ...where, message: error.message });
  };

  const queue = new Map();
  for (const owner of owners) {
    if (fatal) break;
    try {
      for (const repo of await listOwnedRepos(client, owner, result)) queue.set(repo.name.toLowerCase(), repo);
    } catch (error) {
      record(error);
    }
  }
  for (const name of repos) if (!queue.has(name.toLowerCase())) queue.set(name.toLowerCase(), { name, private: null });

  const waiting = [...queue.values()];
  let unfinished = 0;
  let archived = 0;
  async function worker() {
    while (waiting.length && !fatal) {
      let repo = waiting.shift();
      try {
        if (repo.private === null) repo = toRepo(await client.get(repoPath(repo.name)));
        if (repo.archived) {
          archived++;
          continue;
        }
        await checkRepo(client, repo, now, result);
        result.repos++;
      } catch (error) {
        if (error.fatal) unfinished++;
        record(error, { repo: repo.name, private: repo.private });
      }
    }
  }
  await Promise.all(Array.from({ length: REPOS_AT_ONCE }, worker));

  if (archived) result.notes.push(`Skipped ${archived} archived ${archived === 1 ? 'repo' : 'repos'}.`);
  if (fatal) {
    const left = unfinished + waiting.length;
    const message = left ? `${fatal.message} Repos not fully checked: ${left}.` : fatal.message;
    result.errors.push({ kind: fatal.kind, repo: null, private: null, workflow: null, message });
  }
  const order = (a, b) => (a.repo ?? '').localeCompare(b.repo ?? '') || (a.workflow ?? '').localeCompare(b.workflow ?? '');
  result.workflows.sort(order);
  result.errors.sort(order);
  result.ok = !result.errors.length && result.workflows.every((w) => !w.problems.length);
  return result;
}
