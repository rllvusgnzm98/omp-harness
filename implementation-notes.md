# Implementation notes

Record decisions that depart from the agreed plan.

| Date | Decision | Why | Not done |
| --- | --- | --- | --- |
| 2026-12-27 | The verification gate is an ExtensionAPI module in `.omp/extensions/guardrails.ts`, not a file under `.omp/hooks/pre`. | In omp 19.8.14, `HookAPI` has no `session_stop` overload. `ExtensionAPI` does, and `session_stop` can return `{ decision: "block", reason }` to continue the turn. | Legacy hook files are not used. |
| 2026-12-27 | Worktree isolation is a task-tool argument, `isolated: true`, plus `task.isolation.enabled: true`. | Agent frontmatter has no `isolated` field. Isolation is requested when the parent spawns the subagent. | No isolated run was launched through a live model in this setup. |
| 2026-12-27 | Advisor stays disabled in `.omp/config.yml`. | `advisor.enabled` defaults to false, and a second model costs extra tokens. | Advisor was not turned on. |
