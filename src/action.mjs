import { check } from './check.mjs';
import { isOwner, isRepo } from './cli.mjs';
import { createClient } from './github.mjs';
import { redact, syncIssue } from './issue.mjs';
import { plural } from './report.mjs';

const input = (env, name) => (env[`INPUT_${name.toUpperCase()}`] ?? '').trim();

// Returns the exit code of the job step. The log is public in a public repo, so it
// follows the same rule as the issue: private names never appear in it.
export async function runAction({ env = process.env, log = console.log, fetch, sleep, now } = {}) {
  const fail = (message) => {
    log(`::error::${message}`);
    return 1;
  };
  const homeName = env.GITHUB_REPOSITORY ?? '';
  const readToken = input(env, 'token');
  const writeToken = input(env, 'github-token');
  const repos = input(env, 'repos').split(/[\s,]+/).filter(Boolean);
  const owner = input(env, 'owner');
  if (!isRepo(homeName)) return fail('GITHUB_REPOSITORY is not set.');
  if (!readToken || !writeToken) return fail('A token input is empty. Check that the secret exists.');
  if (!repos.every(isRepo)) return fail('Each entry in "repos" must look like owner/name.');
  if (owner && !isOwner(owner)) return fail('"owner" must be a GitHub user name.');
  if (!repos.length && !owner) repos.push(homeName);

  const writer = createClient({ token: writeToken, fetch, sleep });
  const reader = createClient({ token: readToken, fetch, sleep });
  try {
    const { visibility } = await writer.get(`/repos/${homeName}`);
    const home = { name: homeName, visibility };
    const result = await check({ client: reader, repos, owners: owner ? [owner] : [], now });
    const report = redact(result, home);

    for (const w of report.problems) log(`Problem: ${w.repo}: ${w.workflow}: ${w.problems.join(', ')}`);
    if (report.hiddenProblems) log(`Problem: ${plural(report.hiddenProblems, 'workflow')} in private repos (names hidden)`);
    for (const note of result.notes) log(`Note: ${note}`);
    log(`Checked ${plural(result.repos, 'repo')}.`);

    const { action, url } = await syncIssue(writer, home, report);
    log(action === 'none' ? 'No issue needed.' : `Issue ${action}: ${url}`);

    // Problems do not fail the job. A check that could not finish does.
    for (const e of report.errors) fail([e.repo, e.workflow, e.message].filter(Boolean).join(': '));
    if (report.hiddenErrors) fail(`${plural(report.hiddenErrors, 'error')} in private or unknown repos (names hidden).`);
    return result.errors.length ? 1 : 0;
  } catch (error) {
    if (!error.kind) throw error;
    const hint = error.kind === 'forbidden' || error.kind === 'not_found' ? ' The job needs "issues: write".' : '';
    return fail(`Could not read this repo or write its issue. ${error.message}${hint}`);
  }
}
