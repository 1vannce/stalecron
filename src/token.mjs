import { execFileSync } from 'node:child_process';

// gh can take many seconds to read the system keyring, so the limit is generous.
function run(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 }).trim();
  } catch {
    return '';
  }
}

// Env first, then the gh CLI. The token is only kept in memory.
export function findToken(env = process.env, exec = run) {
  return env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || exec('gh', ['auth', 'token']) || null;
}

export function parseRemote(url) {
  const match = /^(?:(?:https?|ssh|git):\/\/(?:[^/@]*@)?|(?:[^/@]*@)?)github\.com(?::\d+\/|[/:])([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url);
  return match ? `${match[1]}/${match[2]}` : null;
}

// The repo of the current folder, from its origin remote.
export const currentRepo = (exec = run) => parseRemote(exec('git', ['remote', 'get-url', 'origin']));
