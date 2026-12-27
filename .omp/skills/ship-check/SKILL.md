---
name: ship-check
description: Before opening a pull request, inspect git status, scan file contents for secrets, run tests, and reconcile any earlier push or pull request before retrying it.
---

# Ship check

Run this before proposing a pull request. Do not push, merge, or enable auto-merge.

## Steps

1. Run `git status --short --branch`. Look for temporary files, local notes, and `.env`.
2. Run `scripts/scan-secrets.sh`. This scans file contents. A filename check is not enough.
3. Run `scripts/stop-verify.sh`. It runs the demo-app tests and checks `data/protected/archive.json`.
4. Or run `scripts/ship-check.sh`, which does the steps above and the reconciliation check below.
5. Confirm the current branch is not `main` or `master` unless the user explicitly asked to work there.
6. State that branch protection and auto-merge are outside this repository unless a remote is configured. Do not turn auto-merge on.

## Reconcile before retry

External side effects move through `Planned -> Submitted -> Unknown -> Confirmed`.

If a push, `gh pr create`, comment, or deployment timed out, or the session resumed after one of those actions, do not repeat it first.

1. Read `external_actions` in `.omp/state/task-state.json`.
2. Query the remote with the stable identifier, usually the branch name or commit SHA.
3. `scripts/ship-check.sh` reports remote tracking state and, when `gh` is installed and authenticated and `origin` exists, runs `gh pr list --head <current-branch>`.
4. If the pull request already exists, mark the action `Confirmed` and do not create another.
5. If the query fails, leave the status `Unknown`.
6. Retry only after the check shows the action did not happen, and only when the user asked for that outbound action.

## Report

- dirty files, if any
- secret scan result
- test result
- branch name
- remote tracking state
- whether a pull request already exists for this branch
- whether a PR was opened (default: no)
