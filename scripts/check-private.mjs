#!/usr/bin/env node
// Fails if a tracked file contains a private string.
// Public patterns are generic. Personal words come from a git-ignored
// .private-strings file (one per line), used only on the maintainer's machine.
//
//   node scripts/check-private.mjs            scan tracked files
//   node scripts/check-private.mjs --pushed   also scan the messages and added lines of
//                                             the commits being pushed (hook feeds stdin)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Placeholder names that are fine in examples, like /home/user/ or C:\Users\you\.
const NAMES = 'user|username|you|me|name|runner|public|default|all users';
const END = String.raw`(?=[\\/\s"'\x60),;:]|$)`;
const PLACEHOLDER = String.raw`(?!(?:${NAMES}|<[^>]*>|\$\w*|%\w+%)${END})`;
const USER = String.raw`[A-Za-z0-9._-]+${END}`;
// Real-looking email addresses. Example domains, GitHub noreply, and git@ remotes are fine.
const EMAIL = String.raw`(?<![\w.+-])(?!git@)[\w.+-]+@(?!(?:[\w-]+\.)*(?:example\.(?:com|org|net)|noreply\.github\.com)\b)[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b`;
// Tokens: classic and app tokens (ghp_, gho_, ghs_...) and fine-grained ones.
const TOKEN = String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})`;
export const PUBLIC_PATTERNS = [
  { label: 'GitHub token', re: new RegExp(TOKEN) },
  { label: 'email address', re: new RegExp(EMAIL) },
  { label: 'Windows user path', re: new RegExp(String.raw`[A-Za-z]:[\\/]+Users[\\/]+` + PLACEHOLDER + USER, 'i') },
  // Case matters here: /users/<name> is a GitHub API path.
  { label: 'macOS user path', re: new RegExp('/Users/' + PLACEHOLDER + USER) },
  { label: 'Linux user path', re: new RegExp(String.raw`(?<![\w.-])/home/` + PLACEHOLDER + USER, 'i') },
];

// This test file holds fake private strings on purpose. Personal words are still checked there.
const PATTERN_EXEMPT = new Set(['tests/check-private.test.mjs']);

export function findPrivate(text, words = [], { patterns = true } = {}) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (patterns) {
      // One pattern hit per line: a Windows path written with slashes also looks like a macOS path.
      const found = PUBLIC_PATTERNS.find(({ re }) => re.test(line));
      if (found) hits.push({ line: i + 1, label: found.label });
    }
    const lower = line.toLowerCase();
    for (const word of words) {
      if (lower.includes(word.toLowerCase())) hits.push({ line: i + 1, label: 'personal word' });
    }
  });
  return hits;
}

// Parses pre-push stdin ("<local ref> <local sha> <remote ref> <remote sha>" per line)
// into git log range arguments.
export function pushRanges(stdin) {
  const zero = /^0+$/;
  const ranges = [];
  for (const line of stdin.split(/\r?\n/)) {
    const [, localSha, , remoteSha] = line.trim().split(/\s+/);
    if (!localSha || zero.test(localSha)) continue; // branch deletion
    ranges.push(remoteSha && !zero.test(remoteSha) ? [`${remoteSha}..${localSha}`] : [localSha, '--not', '--remotes']);
  }
  return ranges;
}

function readWords(root) {
  const file = join(root, '.private-strings');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((w) => w.trim())
    .filter((w) => w && !w.startsWith('#'));
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// Windows PowerShell writes UTF-16 by default, which would otherwise look binary.
export function decode(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return Buffer.from(buffer.subarray(0, buffer.length & ~1)).swap16().toString('utf16le');
  return buffer.toString('utf8');
}

function scanTree(root, words, report) {
  const files = git(root, ['ls-files', '-z']).split('\0').filter(Boolean);
  for (const file of files) {
    for (const hit of findPrivate(file, words)) report(`${file}: ${hit.label} in the file name`);
    let text;
    try {
      text = decode(readFileSync(join(root, file)));
    } catch {
      continue; // listed but deleted in the working tree
    }
    if (text.includes('\0')) continue; // binary
    for (const hit of findPrivate(text, words, { patterns: !PATTERN_EXEMPT.has(file) })) {
      report(`${file}:${hit.line}: ${hit.label}`);
    }
  }
  return files.length;
}

function scanPushed(root, words, report) {
  const stdin = readFileSync(0, 'utf8');
  for (const range of pushRanges(stdin)) {
    // --text shows UTF-16 files too. Dropping the zero bytes makes their text readable.
    // %x01 marks the commit line, so a message cannot be mistaken for one.
    const log = git(root, ['log', '-p', '--text', '--diff-merges=first-parent', '--no-color', '--no-ext-diff', '--format=%x01%h%n%B', ...range]);
    let commit = '';
    let file = null; // null while reading the commit message
    for (const line of log.replaceAll('\0', '').split(/\r?\n/)) {
      if (line.startsWith('\x01')) {
        commit = line.slice(1);
        file = null;
      } else if (line.startsWith('diff --git ')) {
        file = '';
        for (const hit of findPrivate(line, words)) report(`commit ${commit}: ${hit.label} in a file name`);
      } else if (file === null) {
        for (const hit of findPrivate(line, words)) report(`commit ${commit} message: ${hit.label}`);
      } else if (line.startsWith('+++ ')) file = line.replace(/^\+\+\+ (b\/)?/, '');
      else if (line.startsWith('+')) {
        const opts = { patterns: !PATTERN_EXEMPT.has(file) };
        for (const hit of findPrivate(line.slice(1), words, opts)) {
          report(`commit ${commit} ${file}: ${hit.label}`);
        }
      }
    }
  }
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const words = readWords(root);
  let count = 0;
  // Never print the matched text: it may be the private word itself.
  const report = (msg) => {
    console.error(msg);
    count++;
  };
  const files = scanTree(root, words, report);
  if (process.argv.includes('--pushed')) scanPushed(root, words, report);
  if (count) {
    console.error(`\n${count} private string(s) found.`);
    process.exit(1);
  }
  const extra = words.length ? ` (with ${words.length} personal words)` : '';
  console.log(`No private strings in ${files} files${extra}.`);
}

// realpath: argv[1] keeps a symlink or junction in the path, import.meta.url does not.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) main();
