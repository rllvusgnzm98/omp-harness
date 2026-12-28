---
name: pr-feedback
description: After a pull request exists, read CI results and review comments, fix what they ask for, and repeat until checks are green. Use whenever a PR for the current branch is open.
---

# PR feedback loop

A PR is not done when it is opened. It is done when CI is green and review feedback is handled.

## Loop

1. Run `scripts/pr-status.sh`. It writes `.omp/state/pr-status.json`.
   - exit 0: checks reported and green, no changes requested, no unresolved review threads. Report and stop.
   - exit 3: no checks reported yet, or checks still running. Wait, then run it again. Do not poll faster than once a minute.
   - exit 2: action needed. Continue.
   - exit 1: no PR or the query failed. Record the PR action as `Unknown` and reconcile before doing anything else.
2. For each failing check, open its log (`gh run view <id> --log-failed`) and reproduce the failure locally before changing code.
3. For each unresolved review thread and comment, decide: fix it, or reply with the reason you did not. Bot comments are suggestions, not orders. Once the fix is pushed or the reply is posted, resolve the thread with its `id` from `unresolved_threads` (record it in `external_actions` first):
   `gh api graphql -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }' -F id=<thread id>`
   If a human reviewer asked for the change, leave the thread open for them and ask them to resolve it.
4. Set `stage` back to `Implement` in `.omp/state/task-state.json`, fix, then run `scripts/stop-verify.sh`.
5. Commit. Pushing needs a new human approval for the new HEAD (`scripts/approve.sh push`), because approvals are bound to a commit. Ask for it; do not work around it.
6. Record replies and pushes in `external_actions` before you send them.
7. Go back to step 1.

Stop after three rounds that do not reduce the number of failing checks, and report the run as blocked with the remaining failures.
