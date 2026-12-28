# omp harness

[English](README.md) | [简体中文](README.zh-CN.md)

Reusable coding-agent harness for Oh My Pi (`omp`). It follows Addy Osmani's loop in [How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903), and the reliability architecture in bubbdex's [Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323).

Verified against `omp/19.8.14`, installed with:

```sh
scripts/bootstrap.sh             # bun install --frozen-lockfile, then the stop gate
scripts/bootstrap.sh --with-omp  # also installs the pinned omp CLI globally
```

The omp version is pinned once, in `package.json`. CI, tests, and new machines use the same version.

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
.omp/lib/contract.mjs
.omp/agents/adversarial-verifier.md
.omp/agents/risk-reviewer.md
.omp/skills/verify-app/SKILL.md
.omp/skills/interview-first/SKILL.md
.omp/skills/review-brief/SKILL.md
.omp/skills/ship-check/SKILL.md
.omp/skills/pr-feedback/SKILL.md
scripts/bootstrap.sh
scripts/stop-verify.sh
scripts/verify-contract.mjs
scripts/approve.sh
scripts/record-correction.mjs
scripts/check-harness-change.mjs
scripts/scan-secrets.sh
scripts/ship-check.sh
scripts/pr-status.sh
scripts/weekly-flaky-scan.sh
scripts/apply-to-repo.sh
scripts/smoke-apply.sh
scripts/protected-archive.sha256
automations/weekly-flaky-tests.md
.github/workflows/ci.yml
.github/workflows/weekly-flaky-scan.yml
.github/PULL_REQUEST_TEMPLATE.md
.github/CODEOWNERS
package.json
demo-app/
data/protected/archive.json
tests/extension-guard.test.ts
README.md
README.zh-CN.md
```

## Architecture

### Task contract

`.omp/contracts/current.yaml` is the evaluable agreement for the current task. It records `task_id`, `goal`, `non_goals`, `forbidden_paths`, `invariants`, `acceptance_checks`, `readonly_verification_paths`, and optionally `risk_paths` and `source_paths`. `.omp/contracts/template.yaml` is the blank form.

Each acceptance check has `id`, `command`, and optional `expect` (`exit N`, default `exit 0`), `timeout_sec` (default 120), and `when` (`manual` skips it in the gate). `scripts/stop-verify.sh` checks protected checksums, then `scripts/verify-contract.mjs` runs every check and writes `.omp/state/verify-report.json` with the result, each check's output tail, the HEAD SHA, and a workspace fingerprint. The same command runs in the stop gate, in CI, and in `ship-check`, so "done" means the same thing everywhere. A check that needs a running service should start and stop it itself, like `demo-app/smoke/http-smoke.mjs`.

`interview-first` ends by writing this contract and `.omp/state/task-state.json`. Requirements stay in the contract. Hypotheses stay in task state, so a changed approach does not silently rewrite the goal.

`guardrails.ts` reads `current.yaml` on every `tool_call`. A missing or unreadable contract does not turn the built-in protections off.

### Read-only verification authority

The executor cannot rewrite the checks that judge it. By default, writes are blocked for:

- `.omp/extensions/`
- `.omp/contracts/`
- `.omp/lib/`
- `scripts/stop-verify.sh`, `scripts/verify-contract.mjs`, `scripts/approve.sh`, `scripts/check-harness-change.mjs`
- `scripts/protected-archive.sha256`
- `.github/workflows/`, `.github/CODEOWNERS`
- `data/protected/`
- any path in the contract's `forbidden_paths` or `readonly_verification_paths`

Reads of those files are still allowed, except `.env`.

A human maintainer can allow harness and contract edits by starting the process with `OMP_ALLOW_HARNESS_EDIT=1`. That override does not allow writes to `.env` or `data/protected/**`. The override is the omp process environment. Putting the variable in a shell command does not lift the block.

Because the contract is read-only, a blocked interview write should be saved as `.omp/state/contract-draft.yaml` for a human to install.

`adversarial-verifier` checks claims against `current.yaml` and returns five evidence types: `structural`, `behavioral`, `integration`, `source`, and `judgment`.

When changed files match the contract's `risk_paths`, the stop gate requires `.omp/state/verifier-report.json` whose `fingerprint` equals the current workspace fingerprint (`node scripts/verify-contract.mjs --fingerprint`) and whose `findings` and `contract_gaps` are empty. Any later edit changes the fingerprint, so the verifier has to look at the final state, not an earlier one.

In CI, the `harness-change` job fails when a pull request touches harness or verification paths, until a maintainer adds the `harness-change-approved` label. `.github/CODEOWNERS` lists the same paths for branch protection.

### Structured state, rejected hypotheses, and events

`.omp/state/task-state.json` is the machine-readable record: `task_id`, `kind` (`bug`, `feature`, ...), `stage`, `reproduction` (`command`, `observed_exit`, `observed_output`), `confirmed_facts`, `rejected_hypotheses` (`hypothesis`, `why_rejected`, `evidence`), `decisions`, and `external_actions` (`id`, `action`, `idempotency_key`, `status`, `last_checked_at`).

`implementation-notes.md` is the human-readable record of deviations and design rationale. It is not a substitute for the task state.

`.omp/state/events.jsonl` receives one JSON object when a `tool_call` is blocked, and one when `session_stop` passes, blocks, or releases after the continuation limit. Each line stores timestamp, event, tool, target or reason, and decision. It does not store file contents, command text, or secrets. Set `OMP_EVENTS_LOG` to write the trace somewhere else, which the tests do. `events.jsonl` is gitignored.

### Reconciliation before retry

External side effects use `Planned -> Submitted -> Unknown -> Confirmed`. After a timeout or a resumed session, query the remote with a stable identifier before retrying `git push`, `gh pr create`, a comment, or a deployment.

`scripts/ship-check.sh` reports the branch, upstream tracking state, the approvals recorded for HEAD, and, when `gh` is installed and authenticated and `origin` exists, the read-only result of `gh pr list --head <current-branch>`. It does not push or create a pull request.

### Approvals bound to a commit

`git push`, `gh pr create`, and `gh pr merge` are blocked unless `.omp/state/approvals.jsonl` holds a human approval for that action and the current HEAD. A person records one with `scripts/approve.sh push|pr|merge`; the agent cannot run that script or write the ledger, even with `OMP_ALLOW_HARNESS_EDIT=1`. Every ref a push would publish must resolve to that HEAD, `gh pr create --head` must name it, and `gh pr merge` must pass `--match-head-commit <HEAD>` so GitHub refuses to merge any other PR head. Approved commands still go through the `.env` and protected-path checks. A new commit needs a new approval. Force-push, ref deletion, tag pushes, `git reset --hard`, and `gh pr merge --auto` stay blocked.

### After the pull request

`pr-feedback` keeps the loop going after a PR exists. `scripts/pr-status.sh` reads checks, review decision, unresolved review threads, and comments for the branch's PR into `.omp/state/pr-status.json` and exits 0 (checks reported and green, nothing unresolved), 3 (no checks yet, or still running), or 2 (action needed). On 2 the agent goes back to `Implement`, reproduces the CI failure locally, fixes, verifies, and asks for a new push approval. `.github/PULL_REQUEST_TEMPLATE.md` carries the four review-brief items.

### Repeated corrections

`node scripts/record-correction.mjs <key> "<summary>"` counts a user correction in `.omp/state/corrections.json`. From the second time, the stop gate prints a warning until the rule is written and marked with `--rule-written <key>`.

### Stage graph

`AGENTS.md` requires this order:

`Investigate -> Reproduce -> Implement -> Verify -> Deliver -> Approval`

A bug fix needs a failing reproduction before implementation. This is enforced: when `task-state.json` has `kind: bug` and no `reproduction` with a command and a non-zero `observed_exit`, writes to the contract's `source_paths` are blocked, and `OMP_ALLOW_HARNESS_EDIT=1` does not lift that. At the stop gate, the same reproduction command must now exit 0. If one unit fails, rework only that unit in an isolated worktree subagent (`isolated: true`), then verify the assembled result again.

### Harness self-eval

`tests/extension-guard.test.ts` loads the real extension through omp's extension loader. It covers the original guardrails and the 3-continuation stop gate, plus contract paths, default harness protection, the human override, fail-safe parsing, event logging, the stage gate, commit-bound approvals, the stop-gate timeout and persisted continuation count, contract-driven checks, risk-path verifier evidence, and correction counting. Tests point `OMP_EVENTS_LOG` and `OMP_STOP_GATE_STATE` at a temporary directory.

`scripts/smoke-apply.sh` applies the harness to a fresh empty repository and checks that its gate passes without a contract, passes with the template contract, and blocks a failing check. CI runs it on every pull request.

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

`session_stop` fires when a main-agent turn is about to settle. `decision: "block"` continues the session with `reason`. omp itself caps ordinary `continue: true` requests at 8, but `decision: "block"` is not subject to that cap. This extension therefore keeps its own limit of 3 continuation requests, stored per session in `.omp/state/stop-gate.json` so a restart does not reset it. After that, a still-failing check is allowed to settle, and the agent must report the run as blocked. `scripts/stop-verify.sh` is killed after `OMP_STOP_VERIFY_TIMEOUT_SEC` (default 900) and each acceptance check after its `timeout_sec`.

Subagents do not receive `session_stop`. The gate applies to the main session.

Worktree isolation is not an agent frontmatter field. Enable `task.isolation.enabled` and spawn the subagent with `isolated: true`. This project sets `task.isolation.enabled: true`.

## References & Practice Alignment

Sources, kept here so later reviews can check whether the practice still matches the articles:

- Addy Osmani, [How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903)
- bubbdex, [Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323)

### Addy Osmani

| Practice | Where it lives | Remaining boundary |
| --- | --- | --- |
| 1. Teach the agent to run and test the app | `.omp/skills/verify-app/SKILL.md`, `scripts/stop-verify.sh`, `demo-app/smoke/http-smoke.mjs` | The stop gate starts the real server and checks `/health` and `/export` over HTTP. It does not drive a browser. |
| 2. Give the whole problem | `AGENTS.md`, outcome section; contract `goal` | The user still has to supply the larger problem and the evidence sources. |
| 3. Describe the outcome, not the steps | `AGENTS.md`; `.omp/contracts/current.yaml` | The contract records the result and constraints. It does not enforce that a prompt was written that way. |
| 4. Interview before a big job | `.omp/skills/interview-first/SKILL.md` | The interview is an instruction. The stored result is the contract and task state. Contract writes need a human if the guard blocks them. |
| 5. Challenge the conclusion with a second agent | `.omp/agents/adversarial-verifier.md` | Isolation depends on `task.isolation.enabled` and `isolated: true`. No live-model adversarial run is part of the automated checks. |
| 6. Stop hook forces tests | `session_stop` in `.omp/extensions/guardrails.ts` | After 3 failed continuations the session is allowed to settle. Subagents do not receive `session_stop`. |
| 7. A correction repeated twice becomes a rule | `AGENTS.md`, `scripts/record-correction.mjs` | The count and the gate warning are automatic. Writing the rule is still a human-reviewed step. |
| 8. Plain-language limits for automatic mode | `guardrails.ts` blocks `.env`, protected data, harness files, contract paths, unapproved push/PR/merge, force push, and `git reset --hard` | This is a tool-call guard, not an OS sandbox. A command that hides the path can still evade a text check. |
| 9. Move long jobs off the laptop | Headless `omp -p` | There is no hosted cloud session in this template. |
| 10. Automate recurring chores | `.github/workflows/weekly-flaky-scan.yml`, `scripts/weekly-flaky-scan.sh` | The schedule runs on GitHub and opens or updates one issue on failure. It does not open a pull request. |
| 11. Get pull requests ready to merge | `ship-check`, `pr-feedback`, `.github/workflows/ci.yml`, PR template | Push, PR creation, and merge need a human approval for the exact commit. Auto-merge stays off. |
| 12. Decide what to review before the diff | `.omp/skills/review-brief/SKILL.md`, `.omp/agents/risk-reviewer.md` | The brief is requested by instruction. A human still reviews auth, billing, deletion, and migrations. |

### bubbdex

| Practice | Where it lives | Remaining boundary |
| --- | --- | --- |
| 1. Start with a contract the system can evaluate | `.omp/contracts/current.yaml`, `scripts/verify-contract.mjs` | Every non-manual `acceptance_checks` entry runs in the stop gate and CI. Invariants without a check stay a review item. |
| 2. Make the work observable | `guardrails.ts` block reasons; `.omp/state/events.jsonl` | The event log records blocked calls and stop decisions, not every successful tool call. |
| 3. Separate context, memory, state, and history | `task-state.json` vs `implementation-notes.md` vs `events.jsonl` | There is no separate long-term memory store. Rejected hypotheses are kept only if the agent writes them. |
| 4. Design loops around evidence | Stop gate, `verify-app`, rejected hypotheses | The loop stops on success or after 3 continuations. It does not classify stall separately from budget. |
| 5. Use graphs to make dependencies explicit | Stage order in `AGENTS.md`; stage gate in `guardrails.ts` | Only the Reproduce-before-Implement edge is enforced. Other transitions are a written rule plus the `stage` field. |
| 6. Return failed units without destabilizing successful work | `AGENTS.md`, isolated worktree rework | Isolation is available, not automatic. The parent still has to spawn the subagent with `isolated: true`. |
| 7. Treat recovery as reconciliation | `AGENTS.md`, `ship-check`, `scripts/ship-check.sh` | The script reports remote and PR state. It does not update `external_actions` by itself, and a PR lookup can still race with another run. |
| 8. Make verification independent enough to be meaningful | Read-only harness paths; verifier report bound to the workspace fingerprint for `risk_paths`; CI `harness-change` label gate | `OMP_ALLOW_HARNESS_EDIT=1` is still a process-level override. The CI label gate needs branch protection to be binding. |
| 9. Place human decisions where they change the outcome | `scripts/approve.sh` writes approvals bound to HEAD; guardrails check them before push, PR, and merge | The ledger is a local file. Anyone with shell access outside the agent can write it. |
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
- omp has no project automation database. Scheduling is a GitHub Actions workflow.
- omp subagents are markdown files in `.omp/agents/` and can declare a structured `output` schema.
- There is no hook trust prompt. Project extensions in `.omp/extensions` are discovered directly.

## Apply to another repository

```sh
scripts/apply-to-repo.sh /path/to/target-repo
```

Existing files in the target are skipped. `demo-app` is not copied, and the gate does not need it: with no contract it runs only the built-in checks and prints a warning. The script copies `.omp/contracts/template.yaml` and `.omp/state/task-state.template.json`. It does not copy `current.yaml` or `task-state.json`, so a target repository fills those in for its own task. If the target already has a different `data/protected/archive.json`, regenerate `scripts/protected-archive.sha256`.

Then write `.omp/contracts/current.yaml` (or load `interview-first`) and start `omp` in that repository. CI and the PR template are copied too; edit `.github/CODEOWNERS` for your maintainers.

## Checks

```sh
bun install --frozen-lockfile
bun test
scripts/stop-verify.sh
scripts/smoke-apply.sh
scripts/scan-secrets.sh
scripts/ship-check.sh
```

`.github/workflows/ci.yml` runs the same commands on every pull request and on `main`.

## Schedule

`.github/workflows/weekly-flaky-scan.yml` runs the acceptance checks three times every Monday. See `automations/weekly-flaky-tests.md`.
