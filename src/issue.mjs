import { describeProblems, formatTime, plural } from './report.mjs';

export const MARKER = '<!-- stalecron-report -->';
export const TITLE = 'Scheduled workflows need attention';
const MAX_ROWS = 40; // keeps a body with an earlier report in it under GitHub's size limit
// Hidden notes in the body, read back on the next run.
const EARLIER = '<!-- stalecron-earlier -->';
const PRIVATE = '<!-- stalecron-private -->';
const PUBLIC_ONLY = '<!-- stalecron-public-only -->';

// Code format stops a workflow name from adding links, mentions, or table cells.
const code = (text) => `\`${text.replace(/`/g, "'").replace(/\|/g, '/').slice(0, 100)}\``;

// Splits a result into what may be shown in `home` (the repo the Action runs in) and
// counts for the rest. Only a private home repo may show private names.
export function redact(result, home) {
  const visible = (item) =>
    home.visibility === 'private' ||
    item.private === false ||
    (item.repo !== null && item.repo.toLowerCase() === home.name.toLowerCase());
  const problems = result.workflows.filter((w) => w.problems.length);
  return {
    checkedAt: result.checkedAt,
    namesShown: home.visibility === 'private',
    publicOnly: result.publicOnly,
    problems: problems.filter(visible),
    hiddenProblems: problems.filter((w) => !visible(w)).length,
    // An error with no repo is about the whole check. Its text never holds a repo name.
    errors: result.errors.filter((e) => e.repo === null || visible(e)),
    hiddenErrors: result.errors.filter((e) => e.repo !== null && !visible(e)).length,
  };
}

const isIncomplete = (report) => report.errors.length + report.hiddenErrors > 0;

// `earlier` is the last full report, kept while a newer check could not see everything.
export function issueBody(report, earlier = '') {
  const lines = [MARKER];
  if (report.namesShown) lines.push(PRIVATE);
  if (report.publicOnly) lines.push(PUBLIC_ONLY);
  lines.push('');
  const { problems, hiddenProblems, errors, hiddenErrors } = report;
  if (problems.length) {
    lines.push('| Repo | Workflow | Problem | Last scheduled run |', '| --- | --- | --- | --- |');
    for (const w of problems.slice(0, MAX_ROWS)) {
      const run = w.lastRun ? `[${formatTime(w.lastRun.at)}, ${w.lastRun.result}](${w.lastRun.url})` : 'none yet';
      lines.push(`| ${code(w.repo)} | ${code(w.workflow)} | ${describeProblems(w).join('<br>')} | ${run} |`);
    }
    if (problems.length > MAX_ROWS) lines.push('', `And ${problems.length - MAX_ROWS} more.`);
    lines.push('');
  }
  if (hiddenProblems) lines.push(`${plural(hiddenProblems, 'workflow')} with a problem in private repos (names hidden).`, '');
  if (!problems.length && !hiddenProblems) {
    lines.push(isIncomplete(report) ? 'The check did not finish, so there may be problems it did not see.' : 'No problems right now.', '');
  }
  if (errors.length || hiddenErrors) {
    lines.push('Could not check everything:', '');
    for (const e of errors.slice(0, MAX_ROWS)) {
      lines.push(`- ${[e.repo, e.workflow].filter(Boolean).map((s) => `${code(s)}: `).join('')}${e.message}`);
    }
    if (errors.length > MAX_ROWS) lines.push(`- And ${errors.length - MAX_ROWS} more.`);
    if (hiddenErrors) lines.push(`- ${plural(hiddenErrors, 'error')} in private or unknown repos (names hidden).`);
    lines.push('');
  }
  if (report.publicOnly) lines.push('Only public repos were checked, because the token does not belong to the owner.', '');
  lines.push(`Last checked: ${formatTime(report.checkedAt)}. This issue is updated by [stalecron](https://github.com/1vannce/stalecron).`);
  if (earlier) lines.push('', EARLIER, '### Earlier report', '', 'The latest check saw less than this one, so these may still apply.', '', earlier);
  return lines.join('\n');
}

// In a public repo anyone can open an issue holding the marker, so check who wrote it.
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const isReport = (issue) =>
  !issue.pull_request &&
  issue.body?.startsWith(MARKER) &&
  (issue.user?.login === 'github-actions[bot]' || TRUSTED.has(issue.author_association));

// The last full report in an issue body, without its hidden notes.
function earlierReport(body, report) {
  // Written while this repo was private. Do not repeat names now that others can read them.
  if (body.includes(PRIVATE) && !report.namesShown) return '';
  const text = body.replace(/\r\n/g, '\n');
  const [current, kept] = text.split(EARLIER);
  if (kept) return kept.split('may still apply.\n\n').slice(1).join('');
  return current.replace(/<!--.*?-->\n?/g, '').trim();
}

// Keeps one issue: opens it on the first problem, then edits, closes, or reopens that same one.
export async function syncIssue(client, home, report) {
  const path = `/repos/${home.name}/issues`;
  let issue = null;
  // Oldest first, so the answer stays the same even if a second report issue exists.
  for await (const item of client.paginate(`${path}?state=all&sort=created&direction=asc&per_page=100`)) {
    if (isReport(item)) {
      issue = item;
      break;
    }
  }
  const hasProblems = report.problems.length + report.hiddenProblems > 0;
  if (!issue) {
    if (!hasProblems) return { action: 'none' };
    const created = await client.post(path, { title: TITLE, body: issueBody(report) });
    return { action: 'opened', url: created.html_url };
  }
  if (issue.state === 'closed' && !hasProblems) return { action: 'none' };
  // A check that saw less than the last one (an error, or a token that lost the private repos)
  // cannot say the problems are gone. It keeps the last full report and leaves the issue open.
  const [last, kept] = issue.body.split(EARLIER);
  const sawLess = isIncomplete(report) || (report.publicOnly && (Boolean(kept) || !last.includes(PUBLIC_ONLY)));
  const body = issueBody(report, sawLess && issue.state === 'open' ? earlierReport(issue.body, report) : '');
  const state = hasProblems || sawLess ? 'open' : 'closed';
  const updated = await client.patch(`${path}/${issue.number}`, { body, state });
  return { action: state === issue.state ? 'updated' : state === 'closed' ? 'closed' : 'reopened', url: updated.html_url };
}
