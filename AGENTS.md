# Agent instructions

These rules apply to work in this repository. Keep this file short. If the same mistake is corrected twice, add the rule here or turn the procedure into a skill.

## Align before large work

- For a large or ambiguous task, load the `interview-first` skill before editing.
- Read the code first. Ask only questions that change the design, one at a time, and include your default guess.
- On an unfamiliar codebase, do a blind-spot scan first: startup path, tests, protected files, and unknowns.
- Small, fully specified fixes can start immediately.

## Outcome, not a script of steps

- Treat the requested result and its constraints as the contract.
- Choose the implementation yourself unless the user named a required approach.
- When a decision departs from the agreed plan, append it to `implementation-notes.md` with the reason and what was left undone.

## Verify the running app

- After a change, run the relevant tests.
- If the change can affect `demo-app`, also load `verify-app`: start the server, call `/health`, and call `/export`, including an invalid `limit`.
- Do not treat a passing unit test as proof that the service starts.
- Before finishing, run `scripts/stop-verify.sh`. A non-zero result means the work is not done.
- The project extension `.omp/extensions/guardrails.ts` runs that script on `session_stop` and asks for a continuation when it fails, up to 3 times.

## Challenge the conclusion

- For a bug claim or a risky conclusion, launch the `adversarial-verifier` subagent with the claim and the reproduction context.
- When isolated checkouts are enabled, spawn it with `isolated: true` so it runs in its own worktree.
- Keep only findings that include a command and the output that reproduced them.
- Use `risk-reviewer` when the diff touches deletion, migrations, credentials, or protected data.

## Protect files and outbound actions

- Do not read or edit `.env` or `.env.*`, except `.env.example`.
- Do not edit or delete `data/protected/**`.
- Do not run `git push`, `git push --force`, or `git reset --hard`.
- Do not open a pull request or merge unless the user explicitly asked for that action.
- Do not enable auto-merge.

## Repeated corrections

- If the user corrects the same mistake twice, write the missing rule into this file or into a skill.
- Ask what context was missing the first time. If a command, log, or document was missing, add that check to the skill.

## Review brief before handoff

Before you say the work is ready, load `review-brief` and output these four items:

1. Which changes are hardest to roll back.
2. Which verification commands actually ran, and their results.
3. What was not tested.
4. Which decisions departed from the plan.

Before proposing a pull request, load `ship-check`. It checks `git status`, scans file contents for secrets, and reruns verification.

## Demo app

- Start: `PORT=8787 node demo-app/src/server.mjs`
- Test: `cd demo-app && node --test`
- Health: `GET /health`
- Export: `GET /export?limit=` accepts integers from 1 to 100. `0`, `101`, and non-integers return 400.
