# omp harness

Reusable coding-agent harness for Oh My Pi (`omp`), built around Addy Osmani's loop in [How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903).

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
```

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

## Addy 12-item mapping

1. Teach it to start and exercise the app: `verify-app`, plus `scripts/stop-verify.sh`.
2. Challenge the conclusion with a separate agent: `.omp/agents/adversarial-verifier.md`, structured `output`, spawn with `isolated: true`.
3. Force tests before stopping: `session_stop` runs `scripts/stop-verify.sh` and blocks continuation on failure, max 3.
4. Give the whole problem: `AGENTS.md` asks for the outcome and constraints, not one symptom.
5. Describe the result, not the steps: `AGENTS.md`, outcome section.
6. Interview before large work: `interview-first`, including a blind-spot scan and `implementation-notes.md`.
7. Write down a correction after it happens twice: `AGENTS.md`.
8. Guardrails: the extension blocks `.env` except `.env.example`, writes to `data/protected/**`, `git push`, `git push --force`, and `git reset --hard`.
9. Leave long work running: headless `omp -p`. There is no hosted cloud session in this template.
10. Periodic chores: `scripts/weekly-flaky-scan.sh` plus cron, systemd timer, and GitHub Actions templates.
11. Ship checks: `ship-check` and `scripts/ship-check.sh`. No auto-merge.
12. Review brief before reading the diff: `review-brief` and `risk-reviewer`.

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

Existing files in the target are skipped. If the target already has a different `data/protected/archive.json`, regenerate `scripts/protected-archive.sha256`.

Then start `omp` in that repository.

## Checks

```sh
omp --version
omp render-system -p
bun test tests/extension-guard.test.ts
scripts/stop-verify.sh
scripts/ship-check.sh
```

`bun test` imports `@oh-my-pi/pi-coding-agent`. If that package is installed globally and not in this repo, link it:

```sh
mkdir -p node_modules/@oh-my-pi
ln -sfn "$(dirname "$(dirname "$(readlink -f "$(command -v omp)")")")/install/global/node_modules/@oh-my-pi/pi-coding-agent" node_modules/@oh-my-pi/pi-coding-agent
```

The link is ignored by git.

## Schedule

See `automations/weekly-flaky-tests.md`. Nothing in this repository installs cron or enables the systemd timer.
