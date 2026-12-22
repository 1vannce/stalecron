import { describeProblems, formatTime, plural } from './report.mjs';

export const MARKER = '<!-- stalecron-report -->';
export const TITLE = 'Scheduled workflows need attention';
const MAX_ROWS = 100; // keeps the body under GitHub's size limit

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
    problems: problems.filter(visible),
    hiddenProblems: problems.filter((w) => !visible(w)).length,
    // An error with no repo is about the whole check. Its text never holds a repo name.
    errors: result.errors.filter((e) => e.repo === null || visible(e)),
    hiddenErrors: result.errors.filter((e) => e.repo !== null && !visible(e)).length,
  };
}

export function issueBody(report) {
  const lines = [MARKER, ''];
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
    lines.push(errors.length || hiddenErrors ? 'No problems found, but the check did not finish.' : 'No problems right now.', '');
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
  lines.push(`Last checked: ${formatTime(report.checkedAt)}. This issue is updated by [stalecron](https://github.com/1vannce/stalecron).`);
  return lines.join('\n');
}

// In a public repo anyone can open an issue holding the marker, so check who wrote it.
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const isReport = (issue) =>
  !issue.pull_request &&
  issue.body?.startsWith(MARKER) &&
  (issue.user?.login === 'github-actions[bot]' || TRUSTED.has(issue.author_association));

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
  const incomplete = report.errors.length + report.hiddenErrors > 0;
  const body = issueBody(report);
  if (!issue) {
    if (!hasProblems) return { action: 'none' };
    const created = await client.post(path, { title: TITLE, body });
    return { action: 'opened', url: created.html_url };
  }
  if (issue.state === 'closed' && !hasProblems) return { action: 'none' };
  // An unfinished check cannot say the problems are gone, so it leaves the issue open.
  const state = hasProblems || incomplete ? 'open' : 'closed';
  const updated = await client.patch(`${path}/${issue.number}`, { body, state });
  return { action: state === issue.state ? 'updated' : state === 'closed' ? 'closed' : 'reopened', url: updated.html_url };
}
