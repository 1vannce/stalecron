import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../src/check.mjs';
import { createClient } from '../src/github.mjs';
import { NOW, daysAgo, fakeGitHub, file, pages, repo, repoRoutes, reply, run, workflow } from './fake-github.mjs';

async function runCheck(routes, options = { repos: ['acme/site'] }) {
  const fake = fakeGitHub(routes);
  const client = createClient({ token: 't0ken', fetch: fake.fetch, sleep: fake.sleep });
  return { result: await check({ client, now: NOW, ...options }), ...fake };
}
const one = async (w, r = repo('acme/site')) => {
  const { result } = await runCheck(repoRoutes(r, [workflow(1, w)]));
  return { result, found: result.workflows[0] };
};

test('a passing workflow is fine', async () => {
  const { result, found } = await one({ runs: [run('success'), run('failure')] });
  assert.equal(result.ok, true);
  assert.deepEqual(found.problems, []);
  assert.equal(found.failures, 0);
  assert.deepEqual(found.lastRun, { at: daysAgo(0), result: 'success', url: 'https://github.com/acme/site/actions/runs/1' });
});

test('counts failures in a row, passing over unfinished and skipped runs', async () => {
  const runs = [run(null), run('failure'), run('skipped'), run('timed_out'), run('cancelled'), run('success'), run('failure')];
  const { result, found } = await one({ runs });
  assert.equal(result.ok, false);
  assert.equal(found.failures, 3);
  assert.equal(found.lastRun.result, 'in_progress');
  assert.deepEqual(found.problems, ['failing']);
});

test('reports disabled workflows, but not the ones GitHub disables in a fork', async () => {
  for (const [state, problems] of [
    ['disabled_inactivity', ['disabled']],
    ['disabled_manually', ['disabled']],
    ['disabled_fork', []],
  ]) {
    const { found } = await one({ state, runs: [run('failure')] });
    assert.equal(found.state, state);
    assert.deepEqual(found.problems, problems);
  }
});

test('warns at 45 days without a push, only for public repos and active workflows', async () => {
  const days = (n, extra) => repo('acme/site', { pushed_at: daysAgo(n), ...extra });
  assert.deepEqual((await one({}, days(44))).found.problems, []);
  assert.deepEqual((await one({}, days(45))).found.problems, ['inactive']);
  assert.equal((await one({}, days(45))).found.daysSincePush, 45);
  assert.deepEqual((await one({}, days(90, { private: true }))).found.problems, []);
  assert.deepEqual((await one({ state: 'disabled_inactivity' }, days(90))).found.problems, ['disabled']);
});

test('skips workflows with no schedule and no scheduled runs', async () => {
  const { result } = await one({ file: file(false) });
  assert.deepEqual(result.workflows, []);
  assert.equal(result.ok, true);
});

test('lists a workflow with a schedule that has not run yet', async () => {
  const { found } = await one({});
  assert.equal(found.lastRun, null);
  assert.equal(found.scheduled, true);
});

test('a removed schedule is listed, but its old failures are not a problem', async () => {
  const { result, found } = await one({ file: file(false), runs: [run('failure')] });
  assert.equal(found.scheduled, false);
  assert.equal(result.ok, true);

  const routes = repoRoutes(repo('acme/site'), [workflow(1, { runs: [run('failure')] })]);
  routes['GET /repos/acme/site/contents/.github/workflows/w1.yml'] = reply(404);
  routes['GET /repos/acme/site/contents/'] = [];
  const deleted = await runCheck(routes);
  assert.equal(deleted.result.workflows[0].scheduled, false);
  assert.equal(deleted.result.ok, true);
});

test('still reports failures when the scan does not understand the schedule', async () => {
  const text = "x: &s\n  - cron: '0 3 * * *'\non:\n  schedule: *s\n";
  const { found } = await one({ file: text, runs: [run('failure')] });
  assert.deepEqual(found.problems, ['failing']);
});

test('checks workflows GitHub makes itself, which have no file', async () => {
  const { found } = await one({ path: 'dynamic/github-code-scanning/codeql', runs: [run('failure')] });
  assert.deepEqual(found.problems, ['failing']);
});

for (const status of [403, 404]) {
  test(`an unreadable workflow file (${status}) is an error unless scheduled runs settle it`, async () => {
    const routes = (runs) => ({
      ...repoRoutes(repo('acme/site', { private: true }), [workflow(1, { runs })]),
      'GET /repos/acme/site/contents/.github/workflows/w1.yml': reply(status),
      'GET /repos/acme/site/contents/': reply(status),
    });
    const unknown = (await runCheck(routes([]))).result;
    assert.equal(unknown.ok, false);
    assert.equal(unknown.errors[0].kind, 'unreadable');
    const known = (await runCheck(routes([run('failure')]))).result;
    assert.deepEqual(known.errors, []);
    assert.deepEqual(known.workflows[0].problems, ['failing']);
  });
}

test('reads every page of repos, workflows, and a long failing streak', async () => {
  const fails = Array.from({ length: 50 }, () => run('failure'));
  const { result, calls } = await runCheck(
    {
      ...repoRoutes(repo('acme/api'), []),
      ...repoRoutes(repo('acme/site'), [workflow(1), workflow(2)]),
      'GET /user': { login: 'Acme' },
      'GET /user/repos': pages(null, [repo('acme/api')], [repo('acme/site'), repo('other/thing')]),
      'GET /repos/acme/site/actions/workflows': pages('workflows', [workflow(1)], [workflow(2)]),
      'GET /repos/acme/site/actions/workflows/2/runs': pages('workflow_runs', fails, [run('failure'), run('success')], [run('failure')]),
    },
    { owners: ['acme'] },
  );
  assert.equal(result.repos, 2);
  assert.deepEqual(result.workflows.map((w) => w.failures), [0, 51]);
  assert.equal(calls.filter((c) => c.key.endsWith('/2/runs')).length, 2, 'stops at the first success');
  const runsCall = calls.find((c) => c.key.endsWith('/1/runs'));
  assert.equal(runsCall.url.searchParams.get('event'), 'schedule');
});

test('--owner drops repos owned by someone else and skips archived ones', async () => {
  const { result, calls } = await runCheck(
    {
      ...repoRoutes(repo('acme/site'), []),
      'GET /user': { login: 'acme' },
      'GET /user/repos': [repo('acme/site'), repo('other/thing'), repo('acme/old', { archived: true })],
    },
    { owners: ['acme'] },
  );
  assert.equal(calls.find((c) => c.key === 'GET /user/repos').url.searchParams.get('affiliation'), 'owner');
  assert.equal(result.repos, 1);
  assert.ok(!calls.some((c) => c.key.includes('other/thing') || c.key.includes('acme/old')));
  assert.match(result.notes.join(), /Skipped 1 archived repo\./);
});

test('--owner uses the public list, and says so, when the token is not theirs', async () => {
  for (const user of [{ login: 'someone' }, reply(403, { message: 'Resource not accessible by integration' })]) {
    const { result } = await runCheck(
      { ...repoRoutes(repo('acme/site'), []), 'GET /user': user, 'GET /users/acme/repos': [repo('acme/site')] },
      { owners: ['acme'] },
    );
    assert.equal(result.ok, true);
    assert.match(result.notes.join(), /Only public repos of acme/);
  }
});

test('a rejected token stops the check and is never fine', async () => {
  const { result, calls } = await runCheck(
    { 'GET /repos/acme/site': reply(401, { message: 'Bad credentials' }) },
    { repos: ['acme/site', 'acme/a', 'acme/b', 'acme/c', 'acme/d', 'acme/e', 'acme/f'] },
  );
  assert.equal(result.ok, false);
  assert.equal(result.errors.at(-1).kind, 'not_found');
  assert.ok(result.errors.some((e) => e.kind === 'auth' && /Repos not fully checked/.test(e.message)));
  assert.ok(calls.length < 7, 'does not go through every repo');
});

const limits = {
  'primary, 403': reply(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' }),
  'secondary, 403': reply(403, { message: 'You have exceeded a secondary rate limit' }),
  'secondary, 429 with retry-after': reply(429, {}, { 'retry-after': '60' }),
};
for (const [name, limit] of Object.entries(limits)) {
  test(`a rate limit is reported, not retried: ${name}`, async () => {
    const { result, calls } = await runCheck({
      ...repoRoutes(repo('acme/site'), [workflow(1)]),
      'GET /repos/acme/site/actions/workflows/1/runs': limit,
    });
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].kind, 'rate_limit');
    assert.equal(calls.filter((c) => c.key.endsWith('/runs')).length, 1);
  });
}

test('a normal 403 for one repo does not stop the others', async () => {
  const { result } = await runCheck(
    { ...repoRoutes(repo('acme/site'), [workflow(1)]), 'GET /repos/acme/locked': reply(403, { message: 'Resource not accessible' }) },
    { repos: ['acme/locked', 'acme/site'] },
  );
  assert.equal(result.ok, false);
  assert.equal(result.workflows.length, 1);
  assert.deepEqual([result.errors[0].repo, result.errors[0].private, result.errors[0].kind], ['acme/locked', null, 'forbidden']);
});

test('retries server errors, then gives up', async () => {
  const good = repo('acme/site');
  const flaky = await runCheck({ ...repoRoutes(good, []), 'GET /repos/acme/site': ({ count }) => (count < 3 ? reply(502) : good) });
  assert.equal(flaky.result.ok, true);
  assert.deepEqual(flaky.sleeps, [500, 1000]);
  const down = await runCheck({ 'GET /repos/acme/site': reply(502) });
  assert.equal(down.result.ok, false);
  assert.equal(down.calls.length, 3);
});

test('a network error is not fine', async () => {
  const client = createClient({ token: 't', sleep: async () => {}, fetch: async () => { throw new TypeError('fetch failed'); } });
  const result = await check({ client, repos: ['acme/site'], now: NOW });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].kind, 'network');
});

test('never follows a page link to another host', async () => {
  const { result } = await runCheck({
    ...repoRoutes(repo('acme/site'), []),
    'GET /repos/acme/site/actions/workflows': reply(200, { workflows: [] }, { link: '<https://evil.example.com/x>; rel="next"' }),
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /another host/);
});

test('control characters in a workflow name are removed', async () => {
  const { found } = await one({ name: 'Nightly\n::error::x\u001b[31m' });
  assert.equal(found.workflow, 'Nightly ::error::x [31m');
});
