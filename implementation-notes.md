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
