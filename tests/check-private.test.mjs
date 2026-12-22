import { test } from 'node:test';
import assert from 'node:assert/strict';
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
