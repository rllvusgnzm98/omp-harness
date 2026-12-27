---
name: ship-check
description: Before opening a pull request, inspect git status, scan file contents for secrets, run tests, and confirm the branch is not being merged automatically.
---

# Ship check

Run this before proposing a pull request. Do not push, merge, or enable auto-merge.

## Steps

1. Run `git status --short --branch`. Look for temporary files, local notes, and `.env`.
2. Run `scripts/scan-secrets.sh`. This scans file contents. A filename check is not enough.
3. Run `scripts/stop-verify.sh`. It runs the demo-app tests and checks `data/protected/archive.json`.
4. Or run `scripts/ship-check.sh`, which does the three steps above.
5. Confirm the current branch is not `main` or `master` unless the user explicitly asked to work there.
6. State that branch protection and auto-merge are outside this repository unless a remote is configured. Do not turn auto-merge on.

## Report

- dirty files, if any
- secret scan result
- test result
- branch name
- whether a PR was opened (default: no)
