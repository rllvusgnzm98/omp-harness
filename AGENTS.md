# Agent instructions

These rules apply to work in this repository. Keep this file short. If the same mistake is corrected twice, add the rule here or turn the procedure into a skill.

## Contract and state

- The active contract is `.omp/contracts/current.yaml`: goal, non-goals, forbidden paths, invariants, and acceptance checks.
- Requirements stay in the contract. Working hypotheses, stage, confirmed facts, rejected hypotheses, and the external-action ledger live in `.omp/state/task-state.json`.
- `implementation-notes.md` is the human-readable record of deviations and design rationale. Do not use it as the only progress record.
- Do not rewrite the contract, `.omp/extensions/`, or the verification scripts to make a check pass. Those files are read-only for the executor unless a human sets `OMP_ALLOW_HARNESS_EDIT=1`.
- A blocked run, a budget-limited run, and a successful run are different outcomes. Do not report them all as finished.

## Stage graph

Move in this order: `Investigate -> Reproduce -> Implement -> Verify -> Deliver -> Approval`.

- Record the current stage in `.omp/state/task-state.json`.
- For a bug fix, do not start Implement until Reproduce has a failing command and its observed output.
- If one unit fails verification, send only that unit back. Use an isolated worktree subagent (`isolated: true`) for the rework so passing modules stay unchanged.
- After a local fix, run the assembled acceptance checks again.

## Align before large work

- For a large or ambiguous task, load `interview-first` before editing. It ends by writing the contract and the task state.
- Read the code first. Ask only questions that change the design, one at a time, and include your default guess.
- Small, fully specified fixes can start immediately.

## Outcome, not a script of steps

- Treat the requested result and its constraints as the contract.
- Choose the implementation yourself unless the user named a required approach.
- When a decision departs from the agreed plan, append it to `implementation-notes.md` and to `decisions` in the task state.

## Verify the running app

- After a change, run the relevant tests and the contract's `acceptance_checks`.
- If the change can affect `demo-app`, also load `verify-app`: start the server, call `/health`, and call `/export`, including an invalid `limit`.
- Do not treat a passing unit test as proof that the service starts.
- Before finishing, run `scripts/stop-verify.sh`. A non-zero result means the work is not done.
- `.omp/extensions/guardrails.ts` runs that script on `session_stop` and asks for a continuation when it fails, up to 3 times.

## Challenge the conclusion

- For a bug claim or a risky conclusion, launch `adversarial-verifier` against `.omp/contracts/current.yaml`.
- When isolated checkouts are enabled, spawn it with `isolated: true`.
- Keep only findings that include a command and the output that reproduced them.
- The verifier reports five evidence types: structural, behavioral, integration, source, and judgment.
- Use `risk-reviewer` when the diff touches deletion, migrations, credentials, or protected data.

## Protect files and outbound actions

- Do not read or edit `.env` or `.env.*`, except `.env.example`.
- Do not edit or delete `data/protected/**`, harness files, or paths listed in the contract.
- Do not run `git push`, `git push --force`, or `git reset --hard`.
- Do not open a pull request or merge unless the user explicitly asked for that action.
- Do not enable auto-merge.

## Reconcile before retry

External side effects use `Planned -> Submitted -> Unknown -> Confirmed` in `external_actions`.

- Before `git push`, `gh pr create`, a comment, or a deployment, record the action as `Planned` with a stable idempotency key, such as the branch name or commit SHA.
- After a timeout, a lost response, or a resumed session, do not retry yet. Query the remote with that identifier.
- For a pull request, run `gh pr list --head <branch>` or `scripts/ship-check.sh`. If the action already happened, mark it `Confirmed`. If it did not, then retry.
- If the query itself fails, leave the status `Unknown`.

## Repeated corrections

- If the user corrects the same mistake twice, write the missing rule into this file or into a skill, and add a regression case to `tests/extension-guard.test.ts` when the rule is enforced by the harness.
- Ask what context was missing the first time.

## Review brief before handoff

Before you say the work is ready, load `review-brief` and output these four items:

1. Which changes are hardest to roll back.
2. Which verification commands actually ran, and their results.
3. What was not tested.
4. Which decisions departed from the plan.

Before proposing a pull request, load `ship-check`.

## Demo app

- Start: `PORT=8787 node demo-app/src/server.mjs`
- Test: `cd demo-app && node --test`
- Health: `GET /health`
- Export: `GET /export?limit=` accepts integers from 1 to 100. `0`, `101`, and non-integers return 400.
