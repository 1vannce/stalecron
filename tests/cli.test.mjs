import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../src/cli.mjs';
import { findToken, parseRemote } from '../src/token.mjs';
import { NOW, daysAgo, fakeGitHub, repo, repoRoutes, reply, run, workflow } from './fake-github.mjs';

const SECRET = 'sekret-token-value';
async function cli(argv, routes = {}, options = {}) {
  const fake = fakeGitHub(routes);
  const out = [];
  const err = [];
  const code = await main(argv, {
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    getToken: () => SECRET,
    getRepo: () => null,
    fetch: fake.fetch,
    sleep: fake.sleep,
    now: NOW,
    ...options,
  });
  const all = [...out, ...err].join('\n');
  assert.ok(!all.includes(SECRET), 'the token is never printed');
  return { code, out: out.join('\n'), err: err.join('\n'), calls: fake.calls };
}
const site = (w) => repoRoutes(repo('acme/site'), [workflow(1, { name: 'Nightly build', ...w })]);

test('exit 0 when all is fine, with only GET requests', async () => {
  const { code, out, calls } = await cli(['check', '--repo', 'acme/site'], site({ runs: [run('success')] }));
  assert.equal(code, 0);
  assert.match(out, /All fine: 1 scheduled workflow in 1 repo\./);
  assert.ok(calls.every((c) => c.key.startsWith('GET ')));
  assert.equal(calls[0].token, `Bearer ${SECRET}`);
  assert.equal(calls[0].headers['x-github-api-version'], '2026-03-10');
});

test('exit 1 with details when a workflow is failing', async () => {
  const { code, out } = await cli(['check', '--repo', 'acme/site'], site({ runs: [run('failure'), run('failure')] }));
  assert.equal(code, 1);
  assert.match(out, /PROBLEM {2}Nightly build/);
  assert.match(out, /failed 2 times in a row/);
  assert.match(out, /https:\/\/github\.com\/acme\/site\/actions\/runs\/1/);
});

test('the inactivity warning says it is an estimate', async () => {
  const routes = repoRoutes(repo('acme/site', { pushed_at: daysAgo(50) }), [workflow(1)]);
  const { code, out } = await cli(['check', '--repo', 'acme/site'], routes);
  assert.equal(code, 1);
  assert.match(out, /no push for 50 days \(estimate: .*60 days/);
});

test('--json prints the result, also when it failed', async () => {
  const good = await cli(['check', '--repo', 'acme/site', '--json'], site({ runs: [run('success')] }));
  assert.equal(JSON.parse(good.out).ok, true);
  const bad = await cli(['check', '--repo', 'acme/site', '--json'], { 'GET /repos/acme/site': reply(401) });
  assert.equal(bad.code, 1);
  assert.equal(JSON.parse(bad.out).ok, false);
});

test('API and auth errors exit 1 and never say all fine', async () => {
  for (const status of [401, 403, 404, 429, 500]) {
    const { code, out } = await cli(['check', '--repo', 'acme/site'], { 'GET /repos/acme/site': reply(status) });
    assert.equal(code, 1);
    assert.match(out, /ERROR/);
    assert.match(out, /Incomplete/);
    assert.doesNotMatch(out, /all fine/i);
  }
});

test('no token exits 1', async () => {
  const { code, err } = await cli(['check', '--repo', 'acme/site'], {}, { getToken: () => null });
  assert.equal(code, 1);
  assert.match(err, /No GitHub token/);
});

test('bad usage exits 2 and calls nothing', async () => {
  for (const argv of [
    [],
    ['fix'],
    ['check', 'extra'],
    ['check', '--nope'],
    ['check', '--repo'],
    ['check', '--repo', 'site'],
    ['check', '--repo', 'acme/..'],
    ['check', '--repo', 'acme/site?x=1'],
    ['check', '--owner', ''],
    ['check', '--owner', 'acme/site'],
    ['check'],
  ]) {
    const { code, err, calls } = await cli(argv);
    assert.equal(code, 2, argv.join(' '));
    assert.match(err, /--help/);
    assert.equal(calls.length, 0);
  }
});

test('--help exits 0', async () => {
  for (const argv of [['--help'], ['check', '--help']]) {
    const { code, out } = await cli(argv);
    assert.equal(code, 0);
    assert.match(out, /Usage: stalecron check/);
  }
});

test('with no options it checks the current repo', async () => {
  const { code } = await cli(['check'], site({ runs: [run('success')] }), { getRepo: () => 'acme/site' });
  assert.equal(code, 0);
});

test('token order: GITHUB_TOKEN, GH_TOKEN, then gh', () => {
  const gh = (command, args) => (assert.deepEqual([command, ...args], ['gh', 'auth', 'token']), 'from-gh');
  assert.equal(findToken({ GITHUB_TOKEN: 'a', GH_TOKEN: 'b' }, gh), 'a');
  assert.equal(findToken({ GITHUB_TOKEN: ' ', GH_TOKEN: 'b\n' }, gh), 'b');
  assert.equal(findToken({}, gh), 'from-gh');
  assert.equal(findToken({}, () => ''), null);
});

test('reads owner/name from GitHub remotes only', () => {
  for (const url of [
    'https://github.com/acme/site.git',
    'https://github.com/acme/site',
    `https://user:pw${'@'}github.com/acme/site.git`,
    'git@github.com:acme/site.git',
    'ssh://git@github.com/acme/site.git',
    'ssh://git@github.com:22/acme/site.git',
  ]) assert.equal(parseRemote(url), 'acme/site', url);
  for (const url of ['', 'https://gitlab.com/acme/site.git', 'https://notgithub.com/acme/site', 'https://example.com/github.com/acme/site']) {
    assert.equal(parseRemote(url), null, url);
  }
});
