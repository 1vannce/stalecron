# stalecron

A CLI and GitHub Action that check scheduled GitHub Actions workflows and report which are failing, disabled, or about to be disabled. This repo is public, so anything committed here is public.

## Layout

- `bin/`: entry files for the CLI and the Action. They only call `src/cli.mjs` and `src/action.mjs`.
- `src/cli.mjs`: arguments, exit codes.
- `src/check.mjs`: finds scheduled workflows and works out the signals.
- `src/schedule.mjs`: text scan of a workflow file's `on:` block.
- `src/github.mjs`: REST client (pages, retries, errors).
- `src/token.mjs`: finds a token and the current repo.
- `src/report.mjs`: text output for the terminal.
- `src/action.mjs`, `src/issue.mjs`, `action.yml`: the Action and its one issue.
- `tests/`: `node:test` files. `tests/fake-github.mjs` stands in for the API.

## Rules

- Node 22+, plain `.mjs`, zero runtime dependencies.
- Read-only. The only write is the Action creating or updating one issue in the repo it runs in.
- Never store or print a token. Error messages must not hold one.
- An API or auth error must never end in "all fine" or exit code 0.
- Outside a private repo, the Action's issue and log never name a private repo or its workflows. If a repo's visibility is unknown, treat it as private.
- Exit codes: 0 all fine, 1 problem found or check incomplete, 2 bad usage.
- Tests use no network and only made-up names (`acme`, `octo-demo`).
- No personal paths, names, emails, or real private repo names anywhere.
- Must run on Ubuntu, macOS, and Windows.
- Check GitHub's current REST and Actions docs before relying on an endpoint.
- Plain, brief language. No em dashes.

## Commands

- Tests: `node --test`
- Private-strings check: `node scripts/check-private.mjs`
- Turn on the pre-push hook once per clone: `git config core.hooksPath .githooks`. It also checks words from a git-ignored `.private-strings` file (one per line), if you create one.

## Git

- Conventional Commits: `type(scope): short description`.
- Name branches `<type>/<short-slug>` with a Conventional Commits type, for example `fix/skipped-runs`. Never start one with `claude/` or another tool name, also in a cloud session that suggests one.
- Work on a branch and open a PR. CI must pass on all three OSes.
