# stalecron

A CLI that checks scheduled GitHub Actions workflows and reports which are failing, disabled, or about to be disabled.

GitHub emails a failed scheduled run only to one person, and it turns schedules off in public repos after 60 days without activity. stalecron tells you before you find out the hard way. It only reads.

## Install

Needs Node 22 or newer. No other dependencies.

```sh
npx github:1vannce/stalecron#v0.1.0 check --repo acme/site
```

To get the `stalecron` command, install it:

```sh
npm install -g github:1vannce/stalecron#v0.1.0
```

It is not on npm yet.

## Use

```sh
stalecron check                      # the repo of the current folder
stalecron check --repo acme/site     # one repo, can be repeated
stalecron check --owner acme         # every repo this person owns
stalecron check --owner acme --json  # JSON for scripts
```

Sample output, from made-up repos:

```text
acme/api
  PROBLEM  Nightly backup (.github/workflows/backup.yml)
           failed 3 times in a row
           state: active
           last scheduled run: 2026-01-31 03:07 UTC, failure
           https://github.com/acme/api/actions/runs/1001

acme/docs
  PROBLEM  Link check (.github/workflows/links.yml)
           no push for 48 days (estimate: GitHub disables schedules after 60 days without activity)
           state: active
           last scheduled run: 2026-01-31 06:12 UTC, success
           https://github.com/acme/docs/actions/runs/1002

acme/site
  ok       Weekly report (.github/workflows/report.yml)
           state: active
           last scheduled run: 2026-01-26 08:03 UTC, success
           https://github.com/acme/site/actions/runs/1003

Found problems in 2 of 3 scheduled workflows in 3 repos.
```

| Exit code | Meaning |
| --- | --- |
| 0 | All fine |
| 1 | A problem was found, or the check could not finish (API or auth error) |
| 2 | Bad usage |

## Token

stalecron uses the first one it finds, and never stores or prints it:

1. `GITHUB_TOKEN`
2. `GH_TOKEN`
3. `gh auth token`, if you are logged in to the [GitHub CLI](https://cli.github.com)

For your own token, create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for the repos you want, with read-only **Actions**, **Contents**, and **Metadata**. `--owner` includes private repos only when the token belongs to that owner.

## What it checks

A workflow counts as scheduled if its `on:` block has a `schedule` with a `cron`, or if it has runs started by a schedule.

- **Failing:** the last scheduled runs did not succeed. Cancelled and timed out runs count as failures, since GitHub can mark a job that ran too long as cancelled. Skipped and unfinished runs are passed over.
- **Disabled:** GitHub turned it off for inactivity, or someone turned it off by hand. Schedules that are off because the repo is a fork are listed, but are not a problem.
- **About to be disabled:** a public repo with no push for 45 days or more. This is an estimate of GitHub's 60-day limit, because GitHub does not say exactly what counts as activity.

If only the schedule was removed from the file, the workflow is still listed for its old runs, but its old failures are not a problem. Deleted workflows and archived repos are skipped.

It does not notice a schedule that is late or never ran, and it works with github.com only.

## GitHub Action

The Action checks once a day and keeps one issue in the repo it runs in. It opens the issue on the first problem, updates it on later runs, closes it when all is fine, and reopens the same one if a problem comes back.

```yaml
name: stalecron

on:
  schedule:
    - cron: '23 5 * * *'
  workflow_dispatch:

permissions:
  actions: read
  issues: write
  # contents: read  # add this in a private repo

concurrency:
  group: stalecron

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: 1vannce/stalecron@v0.1.0
```

The job does not fail when it finds a problem. It fails only when the check could not finish. Then the issue stays open, and earlier reports are in its edit history.

| Input | Default | What it does |
| --- | --- | --- |
| `repos` | the current repo | Repos to check, as `owner/name`, split by spaces or new lines |
| `owner` | none | Check every repo this person owns |
| `token` | the job's token | Reads workflows. For private repos elsewhere, use a secret with a fine-grained token |
| `github-token` | the job's token | Writes the issue. Leave the default. A GitHub App token would open a new issue each day |

To check all your repos, save a token as a secret and pass it:

```yaml
      - uses: 1vannce/stalecron@v0.1.0
        with:
          owner: acme
          token: ${{ secrets.STALECRON_TOKEN }}
```

**Private repos stay private.** When the Action runs in a public repo, the issue and the log show private repos only as a count, with no names. In a public repo, use `owner` and not `repos` for private ones, because anyone can read the workflow file and the inputs in its log. To see the names, run the Action from a private repo.

## Development

```sh
node --test
node scripts/check-private.mjs
git config core.hooksPath .githooks   # once per clone
```

## License

[MIT](LICENSE)
