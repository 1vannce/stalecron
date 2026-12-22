import { parseArgs } from 'node:util';
import { check } from './check.mjs';
import { createClient } from './github.mjs';
import { formatText } from './report.mjs';
import { currentRepo, findToken } from './token.mjs';

export const HELP = `Usage: stalecron check [options]

Checks scheduled GitHub Actions workflows and reports which are failing,
disabled, or about to be disabled. It only reads.

Options:
  --repo owner/name  Check one repo. You can repeat it.
  --owner name       Check every repo this person owns.
  --json             Print JSON.
  --help             Show this help.

With no --repo or --owner, it checks the repo of the current folder.

Token: GITHUB_TOKEN or GH_TOKEN, else the one from "gh auth token".

Exit codes:
  0  all fine
  1  a problem was found, or the check could not finish
  2  bad usage`;

export const isRepo = (text) => /^[\w-]+\/[\w.-]+$/.test(text) && !/\/\.{1,2}$/.test(text);
export const isOwner = (text) => /^[\w-]+$/.test(text);

function parse(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: 'string', multiple: true, default: [] },
      owner: { type: 'string', multiple: true, default: [] },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) return values;
  if (positionals.length !== 1 || positionals[0] !== 'check') throw new Error('The only command is "check".');
  for (const repo of values.repo) if (!isRepo(repo)) throw new Error('--repo must look like owner/name.');
  for (const owner of values.owner) if (!isOwner(owner)) throw new Error('--owner must be a GitHub user name.');
  return values;
}

// Returns the exit code. The options after argv are there for tests.
export async function main(argv, { out = console.log, err = console.error, getToken = findToken, getRepo = currentRepo, fetch, sleep, now } = {}) {
  let options;
  try {
    options = parse(argv);
    if (options.help) {
      out(HELP);
      return 0;
    }
    if (!options.repo.length && !options.owner.length) {
      const repo = getRepo();
      if (!repo) throw new Error('This folder has no GitHub origin remote. Use --repo or --owner.');
      options.repo = [repo];
    }
  } catch (error) {
    err(`${error.message}\nRun "stalecron --help" for usage.`);
    return 2;
  }

  const token = getToken();
  if (!token) {
    err('No GitHub token found. Set GITHUB_TOKEN or GH_TOKEN, or run "gh auth login".');
    return 1;
  }
  const client = createClient({ token, fetch, sleep });
  const result = await check({ client, repos: options.repo, owners: options.owner, now });
  out(options.json ? JSON.stringify(result, null, 2) : formatText(result));
  return result.ok ? 0 : 1;
}
