# omp harness

[English](README.md) | [简体中文](README.zh-CN.md)

Reusable coding-agent harness for Oh My Pi (`omp`). It follows Addy Osmani's loop in [How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903), and the reliability architecture in bubbdex's [Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323).

Verified against `omp/19.8.14`, installed with:

```sh
bun install -g @oh-my-pi/pi-coding-agent
```

Binary: `/home/box/.bun/bin/omp`.

## Layout

```text
AGENTS.md
implementation-notes.md
.omp/config.yml
.omp/contracts/template.yaml
.omp/contracts/current.yaml
.omp/state/task-state.template.json
.omp/state/task-state.json
.omp/extensions/guardrails.ts
.omp/agents/adversarial-verifier.md
.omp/agents/risk-reviewer.md
.omp/skills/verify-app/SKILL.md
.omp/skills/interview-first/SKILL.md
.omp/skills/review-brief/SKILL.md
.omp/skills/ship-check/SKILL.md
scripts/stop-verify.sh
scripts/scan-secrets.sh
scripts/ship-check.sh
scripts/weekly-flaky-scan.sh
scripts/apply-to-repo.sh
scripts/protected-archive.sha256
automations/
.github/workflows/weekly-chore.yml.example
demo-app/
data/protected/archive.json
tests/extension-guard.test.ts
README.md
README.zh-CN.md
```

## Architecture

### Task contract

`.omp/contracts/current.yaml` is the evaluable agreement for the current task. It records `task_id`, `goal`, `non_goals`, `forbidden_paths`, `invariants`, `acceptance_checks`, and `readonly_verification_paths`. `.omp/contracts/template.yaml` is the blank form.

`interview-first` ends by writing this contract and `.omp/state/task-state.json`. Requirements stay in the contract. Hypotheses stay in task state, so a changed approach does not silently rewrite the goal.

`guardrails.ts` reads `current.yaml` on every `tool_call`. A missing or unreadable contract does not turn the built-in protections off.

### Read-only verification authority

The executor cannot rewrite the checks that judge it. By default, writes are blocked for:

- `.omp/extensions/`
- `.omp/contracts/`
- `scripts/stop-verify.sh`
- `scripts/protected-archive.sha256`
- `data/protected/`
- any path in the contract's `forbidden_paths` or `readonly_verification_paths`

Reads of those files are still allowed, except `.env`.

A human maintainer can allow harness and contract edits by starting the process with `OMP_ALLOW_HARNESS_EDIT=1`. That override does not allow writes to `.env` or `data/protected/**`. The override is the omp process environment. Putting the variable in a shell command does not lift the block.

Because the contract is read-only, a blocked interview write should be saved as `.omp/state/contract-draft.yaml` for a human to install.

`adversarial-verifier` checks claims against `current.yaml` and returns five evidence types: `structural`, `behavioral`, `integration`, `source`, and `judgment`.

### Structured state, rejected hypotheses, and events

`.omp/state/task-state.json` is the machine-readable record: `task_id`, `stage`, `confirmed_facts`, `rejected_hypotheses` (`hypothesis`, `why_rejected`, `evidence`), `decisions`, and `external_actions` (`id`, `action`, `idempotency_key`, `status`, `last_checked_at`).

`implementation-notes.md` is the human-readable record of deviations and design rationale. It is not a substitute for the task state.

`.omp/state/events.jsonl` receives one JSON object when a `tool_call` is blocked, and one when `session_stop` passes, blocks, or releases after the continuation limit. Each line stores timestamp, event, tool, target or reason, and decision. It does not store file contents, command text, or secrets. Set `OMP_EVENTS_LOG` to write the trace somewhere else, which the tests do. `events.jsonl` is gitignored.

### Reconciliation before retry

External side effects use `Planned -> Submitted -> Unknown -> Confirmed`. After a timeout or a resumed session, query the remote with a stable identifier before retrying `git push`, `gh pr create`, a comment, or a deployment.

`scripts/ship-check.sh` reports the branch, upstream tracking state, and, when `gh` is installed and authenticated and `origin` exists, the read-only result of `gh pr list --head <current-branch>`. It does not push or create a pull request.

### Stage graph

`AGENTS.md` requires this order:

`Investigate -> Reproduce -> Implement -> Verify -> Deliver -> Approval`

A bug fix needs a failing reproduction before implementation. If one unit fails, rework only that unit in an isolated worktree subagent (`isolated: true`), then verify the assembled result again.

### Harness self-eval

`tests/extension-guard.test.ts` loads the real extension through omp's extension loader. It covers the original guardrails and the 3-continuation stop gate, plus contract paths, default harness protection, the human override, fail-safe parsing, and event logging. Tests point `OMP_EVENTS_LOG` at a temporary directory.

## Real omp paths and APIs

| Piece | Location or API |
| --- | --- |
| Project settings | `.omp/config.yml` or `.omp/settings.json` |
| Extensions | `.omp/extensions/*.ts`, default export `(pi: ExtensionAPI) => void` |
| Legacy hooks | `.omp/hooks/pre/` and `.omp/hooks/post/`. `HookAPI` in 19.8.14 has no `session_stop` overload |
| Subagents | `.omp/agents/*.md` with YAML frontmatter |
| Skills | `.omp/skills/<name>/SKILL.md`, `description` required |
| Tool guard | `pi.on("tool_call", ...)` returns `{ block: true, reason }` |
| End-of-run gate | `pi.on("session_stop", ...)` returns `{ decision: "block", reason }` to request a continuation |

`session_stop` fires when a main-agent turn is about to settle. `decision: "block"` continues the session with `reason`. omp itself caps ordinary `continue: true` requests at 8, but `decision: "block"` is not subject to that cap. This extension therefore keeps its own limit of 3 continuation requests. After that, a still-failing check is allowed to settle.

Subagents do not receive `session_stop`. The gate applies to the main session.

Worktree isolation is not an agent frontmatter field. Enable `task.isolation.enabled` and spawn the subagent with `isolated: true`. This project sets `task.isolation.enabled: true`.

## References & Practice Alignment

Sources, kept here so later reviews can check whether the practice still matches the articles:

- Addy Osmani, [How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903)
- bubbdex, [Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323)

### Addy Osmani

| Practice | Where it lives | Remaining boundary |
| --- | --- | --- |
| 1. Teach the agent to run and test the app | `.omp/skills/verify-app/SKILL.md`, `scripts/stop-verify.sh` | Runtime HTTP checks are a skill the agent must run. The stop gate runs unit tests and the protected-file checksum, not a live browser session. |
| 2. Give the whole problem | `AGENTS.md`, outcome section; contract `goal` | The user still has to supply the larger problem and the evidence sources. |
| 3. Describe the outcome, not the steps | `AGENTS.md`; `.omp/contracts/current.yaml` | The contract records the result and constraints. It does not enforce that a prompt was written that way. |
| 4. Interview before a big job | `.omp/skills/interview-first/SKILL.md` | The interview is an instruction. The stored result is the contract and task state. Contract writes need a human if the guard blocks them. |
| 5. Challenge the conclusion with a second agent | `.omp/agents/adversarial-verifier.md` | Isolation depends on `task.isolation.enabled` and `isolated: true`. No live-model adversarial run is part of the automated checks. |
| 6. Stop hook forces tests | `session_stop` in `.omp/extensions/guardrails.ts` | After 3 failed continuations the session is allowed to settle. Subagents do not receive `session_stop`. |
| 7. A correction repeated twice becomes a rule | `AGENTS.md` | Writing the rule is still a human-reviewed step. Harness changes should add a case to `tests/extension-guard.test.ts`. |
| 8. Plain-language limits for automatic mode | `guardrails.ts` blocks `.env`, protected data, harness files, contract paths, `git push`, force push, and `git reset --hard` | This is a tool-call guard, not an OS sandbox. A command that hides the path can still evade a text check. |
| 9. Move long jobs off the laptop | Headless `omp -p` | There is no hosted cloud session in this template. |
| 10. Automate recurring chores | `scripts/weekly-flaky-scan.sh`, `automations/`, `.github/workflows/weekly-chore.yml.example` | Nothing here installs cron, enables the timer, or opens a pull request. |
| 11. Get pull requests ready to merge | `.omp/skills/ship-check/SKILL.md`, `scripts/ship-check.sh` | Push, PR creation, and merge stay manual and need an explicit user request. Auto-merge stays off. |
| 12. Decide what to review before the diff | `.omp/skills/review-brief/SKILL.md`, `.omp/agents/risk-reviewer.md` | The brief is requested by instruction. A human still reviews auth, billing, deletion, and migrations. |

### bubbdex

| Practice | Where it lives | Remaining boundary |
| --- | --- | --- |
| 1. Start with a contract the system can evaluate | `.omp/contracts/current.yaml`, `template.yaml` | The contract is checked by the verifier and by humans. `session_stop` still runs `scripts/stop-verify.sh`, not every `acceptance_checks` entry automatically. |
| 2. Make the work observable | `guardrails.ts` block reasons; `.omp/state/events.jsonl` | The event log records blocked calls and stop decisions, not every successful tool call. |
| 3. Separate context, memory, state, and history | `task-state.json` vs `implementation-notes.md` vs `events.jsonl` | There is no separate long-term memory store. Rejected hypotheses are kept only if the agent writes them. |
| 4. Design loops around evidence | Stop gate, `verify-app`, rejected hypotheses | The loop stops on success or after 3 continuations. It does not classify stall separately from budget. |
| 5. Use graphs to make dependencies explicit | Stage order in `AGENTS.md` | The stage graph is a written rule plus a `stage` field. There is no workflow engine enforcing transitions. |
| 6. Return failed units without destabilizing successful work | `AGENTS.md`, isolated worktree rework | Isolation is available, not automatic. The parent still has to spawn the subagent with `isolated: true`. |
| 7. Treat recovery as reconciliation | `AGENTS.md`, `ship-check`, `scripts/ship-check.sh` | The script reports remote and PR state. It does not update `external_actions` by itself, and a PR lookup can still race with another run. |
| 8. Make verification independent enough to be meaningful | Read-only harness and contract paths; five evidence types on `adversarial-verifier` | `OMP_ALLOW_HARNESS_EDIT=1` is a process-level human override. It is not a separate approval service. |
| 9. Place human decisions where they change the outcome | Push, PR, and merge require an explicit request; contract installation may need a human | Approval is procedural. The harness does not record an approval artifact bound to a commit. |
| 10. Turn operational evidence into tested improvements | `tests/extension-guard.test.ts` | Mining `events.jsonl` into new regression cases is manual. |
| 11. Build the smallest complete system first | Files, one extension, scripts, and tests | No durable orchestrator, parallel worker pool, or hosted cloud runner is included. Execution stays local. |

## Advisor model

Advisor is off:

```yaml
advisor.enabled: false
```

To turn it on, set `advisor.enabled: true` in `.omp/config.yml` and assign the `advisor` model role, for example:

```yaml
advisor.enabled: true
modelRoles:
  advisor: commandcode/deepseek/deepseek-v4-flash
```

Do not put an API key in the repository. omp reads provider credentials from the environment or its stored login.

A subagent can also set `advisor: true` in its frontmatter. The project agents do not enable that.

## Difference from the OpenCode template

- OpenCode used `opencode.json` permissions and a community Stop hook that reads `.claude/settings.json`.
- omp uses a TypeScript extension. The guard is `tool_call`. The verification gate is `session_stop`.
- omp project hooks under `.omp/hooks/pre` load through the extension runner, but `HookAPI` does not expose `session_stop`, so the gate is an extension.
- omp has no project automation database. Scheduling is cron, a systemd timer, or GitHub Actions.
- omp subagents are markdown files in `.omp/agents/` and can declare a structured `output` schema.
- There is no hook trust prompt. Project extensions in `.omp/extensions` are discovered directly.

## Apply to another repository

```sh
scripts/apply-to-repo.sh /path/to/target-repo
```

Existing files in the target are skipped. The script copies `.omp/contracts/template.yaml` and `.omp/state/task-state.template.json`. It does not copy `current.yaml` or `task-state.json`, so a target repository fills those in for its own task. If the target already has a different `data/protected/archive.json`, regenerate `scripts/protected-archive.sha256`.

Then start `omp` in that repository.

## Checks

```sh
omp --version
omp render-system -p
bun test
scripts/stop-verify.sh
scripts/ship-check.sh
scripts/scan-secrets.sh
```

`bun test` imports `@oh-my-pi/pi-coding-agent`. If that package is installed globally and not in this repo, link it:

```sh
mkdir -p node_modules/@oh-my-pi
ln -sfn "$(dirname "$(dirname "$(readlink -f "$(command -v omp)")")")/install/global/node_modules/@oh-my-pi/pi-coding-agent" node_modules/@oh-my-pi/pi-coding-agent
```

The link is ignored by git.

## Schedule

See `automations/weekly-flaky-tests.md`. Nothing in this repository installs cron or enables the systemd timer.
