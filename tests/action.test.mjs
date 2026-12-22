import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAction } from '../src/action.mjs';
import { MARKER } from '../src/issue.mjs';
import { NOW, fakeGitHub, pages, repo, repoRoutes, reply, run, workflow } from './fake-github.mjs';

const HOME = 'octo-demo/home';
const ISSUES = `/repos/${HOME}/issues`;
const bot = { user: { login: 'github-actions[bot]' }, author_association: 'NONE' };
const report = (extra = {}) => ({ number: 7, state: 'open', body: `${MARKER}\nold`, ...bot, ...extra });

async function action({ routes = {}, inputs = {}, visibility = 'public', issues = [], homeRuns = [run('failure')] }) {
  const homeRepo = repo(HOME, { visibility, private: visibility !== 'public' });
  const fake = fakeGitHub({
    ...repoRoutes(homeRepo, [workflow(1, { name: 'Home nightly', runs: homeRuns })]),
    [`GET ${ISSUES}`]: issues,
    [`POST ${ISSUES}`]: reply(201, { html_url: 'https://github.com/octo-demo/home/issues/7' }),
    [`PATCH ${ISSUES}/7`]: { html_url: 'https://github.com/octo-demo/home/issues/7' },
    ...routes,
  });
  const log = [];
  const code = await runAction({
    env: { GITHUB_REPOSITORY: HOME, INPUT_TOKEN: 'read-t', 'INPUT_GITHUB-TOKEN': 'write-t', ...inputs },
    log: (s) => log.push(s),
    fetch: fake.fetch,
    sleep: fake.sleep,
    now: NOW,
  });
  const writes = fake.calls.filter((c) => !c.key.startsWith('GET '));
  return { code, log: log.join('\n'), writes, calls: fake.calls };
}

test('opens one issue for the current repo and does not fail the job', async () => {
  const { code, writes } = await action({});
  assert.equal(code, 0);
  assert.deepEqual(writes.map((w) => w.key), [`POST ${ISSUES}`]);
  assert.equal(writes[0].token, 'Bearer write-t');
  assert.match(writes[0].body.body, /Home nightly/);
  assert.match(writes[0].body.body, /failed 1 time in a row/);
});

test('a second run updates the same issue', async () => {
  const { code, writes } = await action({ issues: [report()] });
  assert.equal(code, 0);
  assert.deepEqual(writes.map((w) => w.key), [`PATCH ${ISSUES}/7`]);
  assert.equal(writes[0].body.state, 'open');
});

test('finds the issue on a later page', async () => {
  const issues = pages(null, [{ number: 1, state: 'open', body: null, ...bot }], [report()]);
  const { writes } = await action({ routes: { [`GET ${ISSUES}`]: issues } });
  assert.deepEqual(writes.map((w) => w.key), [`PATCH ${ISSUES}/7`]);
});

test('reopens the closed issue instead of opening a second one', async () => {
  const { writes, calls } = await action({ issues: [report({ state: 'closed' })] });
  assert.deepEqual(writes.map((w) => [w.key, w.body.state]), [[`PATCH ${ISSUES}/7`, 'open']]);
  assert.equal(calls.find((c) => c.key === `GET ${ISSUES}`).url.searchParams.get('state'), 'all');
});

test('closes the issue when everything is fine, and opens none', async () => {
  const homeRuns = [run('success')];
  const closed = await action({ homeRuns, issues: [report()] });
  assert.equal(closed.writes[0].body.state, 'closed');
  assert.equal((await action({ homeRuns })).writes.length, 0);
  assert.equal((await action({ homeRuns, issues: [report({ state: 'closed' })] })).writes.length, 0);
});

test('ignores a marker planted by a stranger or in a pull request', async () => {
  const issues = [
    report({ number: 2, user: { login: 'stranger' }, author_association: 'NONE' }),
    report({ number: 3, pull_request: {} }),
  ];
  const { writes } = await action({ issues });
  assert.deepEqual(writes.map((w) => w.key), [`POST ${ISSUES}`]);
});

// One public and two private repos, plus one repo the token cannot see.
const mixed = {
  routes: {
    ...repoRoutes(repo('acme/open-site'), [workflow(2, { name: 'Open nightly', runs: [run('failure')] })]),
    ...repoRoutes(repo('acme/hidden-one', { private: true }), [
      workflow(3, { name: 'Hidden nightly', runs: [run('failure', { html_url: 'https://github.com/acme/hidden-one/actions/runs/9' })] }),
    ]),
    ...repoRoutes(repo('acme/hidden-two', { private: true }), [workflow(4, { name: 'Hidden weekly' })]),
    'GET /repos/acme/hidden-two/actions/workflows/4/runs': reply(403, { message: 'no access to hidden-two' }),
  },
  inputs: { INPUT_REPOS: 'acme/open-site acme/hidden-one\nacme/hidden-two, acme/hidden-three' },
};

for (const visibility of ['public', 'internal', undefined]) {
  test(`a ${visibility} repo's issue and log show private repos only as a count`, async () => {
    const { code, log, writes } = await action({ ...mixed, visibility });
    const text = `${log}\n${JSON.stringify(writes.map((w) => w.body))}`;
    assert.doesNotMatch(text, /hidden-|Hidden/);
    assert.match(text, /Open nightly/);
    const body = writes[0].body.body;
    assert.match(body, /1 workflow with a problem in private repos \(names hidden\)/);
    assert.match(body, /2 errors in private or unknown repos \(names hidden\)/);
    assert.equal(code, 1, 'the check could not finish');
  });
}

test('a private repo may show private names', async () => {
  const { writes } = await action({ ...mixed, visibility: 'private' });
  assert.match(writes[0].body.body, /Hidden nightly/);
});

test('an error fails the job, leaves the issue open, and never says all is fine', async () => {
  const routes = { [`GET /repos/${HOME}/actions/workflows/1/runs`]: reply(429) };
  const { code, log, writes } = await action({ routes, issues: [report()] });
  assert.equal(code, 1);
  assert.match(log, /::error::.*rate limit/);
  assert.equal(writes[0].body.state, 'open');
  assert.match(writes[0].body.body, /did not finish/);
  assert.doesNotMatch(writes[0].body.body, /No problems/);
  assert.equal((await action({ routes })).writes.length, 0);
});

test('fails clearly when the issue cannot be written or an input is bad', async () => {
  const denied = await action({ routes: { [`POST ${ISSUES}`]: reply(403) } });
  assert.equal(denied.code, 1);
  assert.match(denied.log, /issues: write/);
  assert.equal((await action({ inputs: { INPUT_TOKEN: '' } })).code, 1);
  assert.equal((await action({ inputs: { INPUT_REPOS: 'nope' } })).code, 1);
});

test('a write is not retried, so it cannot open two issues', async () => {
  const { code, writes } = await action({ routes: { [`POST ${ISSUES}`]: reply(502) } });
  assert.equal(code, 1);
  assert.equal(writes.length, 1);
});

test('a workflow name cannot add markdown, mentions, or table cells', async () => {
  const name = '` @someone | [x](https://example.com) `';
  const routes = repoRoutes(repo(HOME, { visibility: 'public' }), [workflow(1, { name, runs: [run('failure')] })]);
  const { writes } = await action({ routes });
  assert.match(writes[0].body.body, /\| `' @someone \/ \[x\]\(https:\/\/example\.com\) '` \|/);
});

// The body the Action wrote for a run, fed into the next run.
const next = (writes, extra) => [report({ body: writes[0].body.body, ...extra })];

test('an unfinished check keeps the issue open until a full check works', async () => {
  const routes = { [`GET /repos/${HOME}/actions/workflows/1/runs`]: reply(429) };
  const first = await action({});
  const second = await action({ routes, issues: next(first.writes) });
  assert.equal(second.writes[0].body.state, 'open');
  assert.match(second.writes[0].body.body, /earlier reports may still apply/);
  const fixed = await action({ homeRuns: [run('success')], issues: next(second.writes) });
  assert.equal(fixed.writes[0].body.state, 'closed');
  assert.doesNotMatch(fixed.writes[0].body.body, /earlier reports/);
});

test('a token that lost the private repos cannot close the issue', async () => {
  const inputs = { INPUT_OWNER: 'acme' };
  const full = { ...mixed.routes, 'GET /user': { login: 'acme' }, 'GET /user/repos': [repo('acme/hidden-one', { private: true })] };
  const lost = { 'GET /user': reply(403), 'GET /users/acme/repos': [] };
  const first = await action({ inputs, routes: full });
  const second = await action({ inputs, routes: lost, issues: next(first.writes) });
  const third = await action({ inputs, routes: lost, issues: next(second.writes) });
  for (const { writes } of [second, third]) {
    assert.equal(writes[0].body.state, 'open');
    assert.match(writes[0].body.body, /Only public repos were checked/);
    assert.match(writes[0].body.body, /earlier reports may still apply/);
  }
  const good = { ...full, ...repoRoutes(repo('acme/hidden-one', { private: true }), [workflow(3, { runs: [run('success')] })]) };
  const back = await action({ inputs, routes: good, issues: next(third.writes) });
  assert.equal(back.writes[0].body.state, 'closed');
});

test('an issue that only ever covered public repos can close', async () => {
  const inputs = { INPUT_OWNER: 'acme' };
  const routes = (conclusion) => ({
    ...repoRoutes(repo('acme/open-site'), [workflow(2, { runs: [run(conclusion)] })]),
    'GET /user': reply(403),
    'GET /users/acme/repos': [repo('acme/open-site')],
  });
  const first = await action({ inputs, routes: routes('failure') });
  const second = await action({ inputs, routes: routes('success'), issues: next(first.writes) });
  assert.equal(second.writes[0].body.state, 'closed');

  // One error in between must not leave it stuck open.
  for (const broken of [{ 'GET /repos/acme/open-site/actions/workflows/2/runs': reply(429) }, { 'GET /user': reply(502) }]) {
    const error = await action({ inputs, routes: { ...routes('failure'), ...broken }, issues: next(first.writes) });
    assert.equal(error.writes[0].body.state, 'open');
    const after = await action({ inputs, routes: routes('success'), issues: next(error.writes) });
    assert.equal(after.writes[0].body.state, 'closed');
  }
});

test('names from an earlier report are not repeated once a repo is private or the home repo is public', async () => {
  const first = await action({ ...mixed, visibility: 'private' });
  assert.match(first.writes[0].body.body, /Hidden nightly/);
  const second = await action({ ...mixed, visibility: 'public', issues: next(first.writes) });
  assert.doesNotMatch(second.writes[0].body.body, /hidden-|Hidden/);

  const inputs = { INPUT_REPOS: 'acme/open-site' };
  const before = await action({ inputs, routes: mixed.routes });
  assert.match(before.writes[0].body.body, /open-site/);
  const turned = {
    ...repoRoutes(repo('acme/open-site', { private: true }), [workflow(2)]),
    'GET /repos/acme/open-site/actions/workflows/2/runs': reply(502),
  };
  const after = await action({ inputs, routes: turned, issues: next(before.writes) });
  assert.doesNotMatch(after.writes[0].body.body, /open-site|Open nightly/);
});

test('a full report of long rows fits in an issue', async () => {
  const name = `acme/${'n'.repeat(95)}`;
  const many = Array.from({ length: 120 }, (_, i) =>
    workflow(i + 1, { name: `${i} ${'w'.repeat(200)}`, runs: [run('failure', { html_url: `https://github.com/${name}/actions/runs/50774238568` })] }),
  );
  const routes = repoRoutes(repo(name, { pushed_at: '2025-12-01T00:00:00Z' }), many);
  const inputs = { INPUT_REPOS: `${name} acme/missing` };
  const first = await action({ inputs, routes });
  const second = await action({ inputs, routes, issues: next(first.writes) });
  assert.match(second.writes[0].body.body, /And 60 more/);
  assert.ok(second.writes[0].body.body.length < 65_536);
});
