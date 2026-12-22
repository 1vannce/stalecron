import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPrivate, pushRanges } from '../scripts/check-private.mjs';

test('flags real user paths on every OS', () => {
  assert.equal(findPrivate('see C:\\Users\\alice\\repo').length, 1);
  assert.equal(findPrivate('see c:/users/alice/repo').length, 1);
  assert.equal(findPrivate('cd /Users/alice/code').length, 1);
  assert.equal(findPrivate('cd /home/alice/code').length, 1);
});

test('flags user paths with no trailing slash', () => {
  assert.equal(findPrivate('cd /home/alice').length, 1);
  assert.equal(findPrivate('see /Users/alice and').length, 1);
  assert.equal(findPrivate('"/home/alice"').length, 1);
  assert.equal(findPrivate('C:\\Users\\alice').length, 1);
});

test('allows placeholder paths used in docs', () => {
  assert.deepEqual(findPrivate('cd /home/user/project'), []);
  assert.deepEqual(findPrivate('C:\\Users\\you\\.claude'), []);
  assert.deepEqual(findPrivate('C:\\Users\\Public\\Desktop'), []);
  assert.deepEqual(findPrivate('C:\\Users\\%USERNAME%\\x'), []);
  assert.deepEqual(findPrivate('/Users/<name>/skills'), []);
  assert.deepEqual(findPrivate('/home/$USER/skills'), []);
  assert.deepEqual(findPrivate('~/.claude/skills and $HOME/.agents/skills'), []);
});

test('does not treat a placeholder prefix as a placeholder', () => {
  assert.equal(findPrivate('/home/username2/code').length, 1);
  assert.equal(findPrivate('C:\\Users\\mel\\code').length, 1);
});

test('flags personal words without case, even when patterns are skipped', () => {
  const hits = findPrivate('line one\nwritten by Alice Example in /home/alice', ['alice example'], { patterns: false });
  assert.deepEqual(hits, [{ line: 2, label: 'personal word' }]);
});

test('turns pre-push input into log ranges', () => {
  const z = '0'.repeat(40);
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const stdin = [
    `refs/heads/x ${b} refs/heads/x ${a}`,
    `refs/heads/new ${b} refs/heads/new ${z}`,
    `(delete) ${z} refs/heads/old ${a}`,
    '',
  ].join('\n');
  assert.deepEqual(pushRanges(stdin), [[`${a}..${b}`], [b, '--not', '--remotes']]);
});

test('flags emails and tokens, but not example or noreply addresses', () => {
  assert.equal(findPrivate('mail alice@mail.test-company.io').length, 1);
  assert.equal(findPrivate(`token ghp_${'a1'.repeat(18)}`).length, 1);
  assert.equal(findPrivate(`token github_pat_${'a1'.repeat(18)}`).length, 1);
  assert.deepEqual(findPrivate('alice@example.com and 1+alice@users.noreply.github.com'), []);
  assert.deepEqual(findPrivate('git@github.com:acme/site.git'), []);
  assert.deepEqual(findPrivate('uses: actions/checkout@v7'), []);
});

test('does not take GitHub API and repo paths for user paths', () => {
  assert.deepEqual(findPrivate('GET /users/acme/repos'), []);
  assert.deepEqual(findPrivate('/repos/octo-demo/home/issues'), []);
  assert.equal(findPrivate('cd /c/Users/alice/code').length, 1);
});

// Runs the real script in a temp repo whose .private-strings holds "zebraword".
function tempRepo(t) {
  const base = mkdtempSync(join(tmpdir(), 'check-private-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
  const root = join(base, 'repo');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  cpSync(fileURLToPath(new URL('../scripts/check-private.mjs', import.meta.url)), join(root, 'scripts', 'check-private.mjs'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const write = (name, data) => writeFileSync(join(root, name), data);
  const commit = (message) => (git('add', '-A'), git('commit', '-q', '--allow-empty', '-m', message), git('rev-parse', 'HEAD'));
  git('init', '-q', '-b', 'main');
  write('.gitignore', '.private-strings\n');
  write('.private-strings', '# words\nzebraword\n');
  const first = commit('chore: start');
  const scan = (from, dir = root) => {
    const args = [join(dir, 'scripts', 'check-private.mjs'), ...(from ? ['--pushed'] : [])];
    const input = from ? `refs/heads/main ${git('rev-parse', 'HEAD')} refs/heads/main ${from}\n` : '';
    const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: dir, input, encoding: 'utf8' });
    return { status, text: stdout + stderr };
  };
  return { base, root, git, write, commit, scan, first };
}

test('the script passes a clean repo and blocks a private word in a file, a name, or UTF-16', (t) => {
  const { git, write, scan } = tempRepo(t);
  assert.equal(scan().status, 0);
  for (const [name, data] of [
    ['a.txt', 'about Zebraword'],
    ['zebraword.md', 'hi'],
    ['b.txt', Buffer.from('\uFEFFabout zebraword', 'utf16le')],
  ]) {
    write(name, data);
    git('add', '-A');
    assert.equal(scan().status, 1, name);
    git('rm', '-qf', name);
  }
  assert.equal(scan().status, 0);
});

test('the script blocks a push with a private word in a message or a removed line', (t) => {
  const { git, write, commit, scan, first } = tempRepo(t);
  commit('chore: about Zebraword');
  assert.match(scan(first).text, /message: personal word/);
  assert.equal(scan(first).status, 1);
  git('reset', '-q', '--hard', first);

  write('a.txt', 'cd /home/alice/code');
  commit('chore: add');
  git('rm', '-q', 'a.txt');
  commit('chore: remove');
  assert.equal(scan().status, 0, 'the files are clean now');
  assert.equal(scan(first).status, 1, 'the history is not');
  git('reset', '-q', '--hard', first);

  write('b.txt', Buffer.from('\uFEFFone\r\nabout zebraword\r\n', 'utf16le'));
  commit('chore: add UTF-16');
  git('rm', '-q', 'b.txt');
  commit('chore: remove');
  assert.equal(scan(first).status, 1, 'UTF-16 history is read too');
});

test('the script blocks text added only in a merge commit', (t) => {
  const { git, write, commit, scan, first } = tempRepo(t);
  git('switch', '-q', '-c', 'side');
  write('side.txt', 'x');
  commit('chore: side');
  git('switch', '-q', 'main');
  write('main.txt', 'x');
  commit('chore: main');
  git('merge', '-q', '--no-commit', '--no-ff', 'side');
  write('merge.txt', 'zebraword');
  commit('chore: merge');
  git('rm', '-q', 'merge.txt');
  commit('chore: remove');
  assert.equal(scan(first).status, 1);
});

test('the script still scans when run through a link', (t) => {
  const { base, root, git, write, scan } = tempRepo(t);
  const link = join(base, 'link');
  symlinkSync(root, link, 'junction');
  write('a.txt', 'zebraword');
  git('add', '-A');
  assert.equal(scan(null, link).status, 1);
});
