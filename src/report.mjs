import { LIMIT_DAYS } from './check.mjs';

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const formatTime = (iso) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

export function describeState({ scheduled, state }) {
  if (!scheduled) return 'schedule removed, kept only for its old runs';
  if (state === 'active') return 'active';
  if (state === 'disabled_inactivity') return 'disabled by GitHub for inactivity';
  if (state === 'disabled_manually') return 'disabled by hand';
  if (state === 'disabled_fork') return 'disabled because the repo is a fork';
  return state;
}

// One line per problem, for the terminal and the issue.
export function describeProblems(w) {
  return w.problems.map((problem) => {
    if (problem === 'failing') return `failed ${plural(w.failures, 'time')} in a row`;
    if (problem === 'inactive') {
      return `no push for ${plural(w.daysSincePush, 'day')} (estimate: GitHub disables schedules after ${LIMIT_DAYS} days without activity)`;
    }
    return describeState(w);
  });
}

export function summarize(result) {
  const problems = result.workflows.filter((w) => w.problems.length).length;
  const scope = `${plural(result.workflows.length, 'scheduled workflow')} in ${plural(result.repos, 'repo')}`;
  if (result.errors.length) {
    return `Incomplete: ${plural(result.errors.length, 'error')}. Found problems in ${problems} of ${scope}.`;
  }
  if (problems) return `Found problems in ${problems} of ${scope}.`;
  return result.workflows.length ? `All fine: ${scope}.` : `No scheduled workflows found in ${plural(result.repos, 'repo')}.`;
}

export function formatText(result) {
  const lines = [];
  let repo = null;
  for (const w of result.workflows) {
    if (w.repo !== repo) {
      if (repo) lines.push('');
      repo = w.repo;
      lines.push(repo);
    }
    lines.push(`  ${w.problems.length ? 'PROBLEM' : 'ok     '}  ${w.workflow} (${w.path})`);
    for (const problem of describeProblems(w)) lines.push(`           ${problem}`);
    if (!w.problems.includes('disabled')) lines.push(`           state: ${describeState(w)}`);
    if (w.lastRun) {
      const streak = w.failures && !w.problems.includes('failing') ? `, ${plural(w.failures, 'failure')} in a row` : '';
      lines.push(`           last scheduled run: ${formatTime(w.lastRun.at)}, ${w.lastRun.result}${streak}`);
      lines.push(`           ${w.lastRun.url}`);
    } else {
      lines.push('           no scheduled run yet');
    }
  }
  if (lines.length) lines.push('');
  for (const e of result.errors) lines.push(`ERROR  ${[e.repo, e.workflow].filter(Boolean).join(': ')}${e.repo ? ': ' : ''}${e.message}`);
  for (const note of result.notes) lines.push(`note: ${note}`);
  if (result.errors.length || result.notes.length) lines.push('');
  lines.push(summarize(result));
  return lines.join('\n');
}
