# Implementation notes

Record decisions that depart from the agreed plan.

Machine-readable stage, confirmed facts, rejected hypotheses, and the external-action ledger live in `.omp/state/task-state.json`. This file is the human-readable record of deviations and design rationale.

| Date | Decision | Why | Not done |
| --- | --- | --- | --- |
| 2026-12-27 | The verification gate is an ExtensionAPI module in `.omp/extensions/guardrails.ts`, not a file under `.omp/hooks/pre`. | In omp 19.8.14, `HookAPI` has no `session_stop` overload. `ExtensionAPI` does, and `session_stop` can return `{ decision: "block", reason }` to continue the turn. | Legacy hook files are not used. |
| 2026-12-27 | Worktree isolation is a task-tool argument, `isolated: true`, plus `task.isolation.enabled: true`. | Agent frontmatter has no `isolated` field. Isolation is requested when the parent spawns the subagent. | No isolated run was launched through a live model in this setup. |
| 2026-12-27 | Advisor stays disabled in `.omp/config.yml`. | `advisor.enabled` defaults to false, and a second model costs extra tokens. | Advisor was not turned on. |
| 2026-12-27 | The task contract is a small YAML subset read by `guardrails.ts` on each `tool_call`. | No YAML dependency is required, and a broken contract falls back to the built-in protections. | The stop gate does not execute every `acceptance_checks` command. |
| 2026-12-27 | `OMP_ALLOW_HARNESS_EDIT=1` unlocks harness and contract writes, but not `.env` or `data/protected/**`. | Maintainers need a way to update the harness. Protected fixtures and secrets stay blocked. | The override is not an approval log. |
| 2026-12-27 | `.omp/state/` is no longer ignored as a directory. Only `events.jsonl`, `weekly-flaky-scan.txt`, and `contract-draft.yaml` are ignored. | `task-state.json` and its template need to be tracked. | Runtime event logs stay untracked. |
| 2026-12-27 | If `interview-first` cannot write `.omp/contracts/current.yaml`, it writes `.omp/state/contract-draft.yaml` and asks a human to install the contract. | The contract is part of the verification authority and is read-only for the executor. | The draft is not installed automatically. |
| 2026-12-28 | The stop gate runs every contract `acceptance_checks` entry through `scripts/verify-contract.mjs`; `stop-verify.sh` no longer hard-codes `demo-app`. | The copied template failed its own gate in any repository without `demo-app`, and the contract's checks were not executed. | `when: manual` checks are skipped. Invariants without a command are not checked. |
| 2026-12-28 | The live `/health` check (`curl` against a manually started server on 8787) became `demo-app/smoke/http-smoke.mjs`, which starts the server on a free port. | A gate cannot depend on a process someone forgot to start. | Browser-level checks are not included. |
| 2026-12-28 | Contract parsing moved to `.omp/lib/contract.mjs`, shared by the extension and the scripts. | One parser for the guard, the gate, and CI. | The YAML subset is unchanged. |
| 2026-12-28 | `session_stop` has a timeout (`OMP_STOP_VERIFY_TIMEOUT_SEC`, default 900) and stores the continuation count per session in `.omp/state/stop-gate.json`. | A hanging test froze the session, and a restart reset the limit. | |
| 2026-12-28 | Bug tasks without a recorded failing reproduction cannot write `source_paths`. The human override does not lift this. | "Reproduce before Implement" was only a written rule. | Other stage transitions are not enforced. |
| 2026-12-28 | `git push`, `gh pr create`, and `gh pr merge` are allowed only with an approval for the current HEAD in `.omp/state/approvals.jsonl`, written by `scripts/approve.sh`. | Approval was procedural and left no record tied to what shipped. Replaces the blanket `git push` block. | The ledger is a local, gitignored file; it is not signed. |
| 2026-12-28 | Changes under `risk_paths` need a verifier report whose fingerprint matches the workspace. | The verifier was optional and could have checked an earlier state. | The verifier is still launched by the agent; the gate only checks its evidence. |
| 2026-12-28 | Added CI (`ci.yml`), a harness-change label gate, CODEOWNERS, a PR template, `pr-status.sh` and the `pr-feedback` skill. | Work ended at local checks; nothing re-ran them on the PR or read review feedback. | Branch protection must be configured on GitHub by a maintainer. |
| 2026-12-28 | The cron, systemd, and `weekly-chore.yml.example` templates were replaced by one active `weekly-flaky-scan.yml`, which opens or updates one issue instead of pushing a branch. | Three disabled templates were never run; a scheduled job should not push. | No local scheduler template is kept. |
| 2026-12-28 | Added root `package.json` and `bun.lock` pinning `@oh-my-pi/pi-coding-agent` 19.8.14, plus `scripts/bootstrap.sh`. | Tests depended on a global install and a manual symlink. | |
