# omp harness

[English](README.md) | [简体中文](README.zh-CN.md)

这是给 Oh My Pi（`omp`）用的可复用 coding-agent harness。它沿用 Addy Osmani 在 [How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903) 里的循环，也对照 bubbdex 的 [Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323)。

已对照 `omp/19.8.14` 验证，安装方式：

```sh
bun install -g @oh-my-pi/pi-coding-agent
```

二进制路径：`/home/box/.bun/bin/omp`。

## 目录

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

## 架构

### 任务契约

`.omp/contracts/current.yaml` 是当前任务里可以被核对的约定，包含 `task_id`、`goal`、`non_goals`、`forbidden_paths`、`invariants`、`acceptance_checks` 和 `readonly_verification_paths`。`.omp/contracts/template.yaml` 是空白模板。

`interview-first` 结束时要写下这份契约，以及 `.omp/state/task-state.json`。需求留在契约里，假设留在任务状态里，避免换做法时把目标悄悄改掉。

`guardrails.ts` 在每次 `tool_call` 时重新读取 `current.yaml`。契约缺失或读坏时，内置保护仍然有效。

### 验收权只读

执行者不能改写用来判断自己的检查。默认禁止写入：

- `.omp/extensions/`
- `.omp/contracts/`
- `scripts/stop-verify.sh`
- `scripts/protected-archive.sha256`
- `data/protected/`
- 契约里 `forbidden_paths` 或 `readonly_verification_paths` 列出的路径

这些文件仍可读，`.env` 除外。

人工维护时，可以用 `OMP_ALLOW_HARNESS_EDIT=1` 启动进程，从而允许修改 harness 和契约。这个开关不会放开 `.env` 或 `data/protected/**`。它看的是 omp 进程自己的环境变量，在某条 shell 命令前面加上这个变量，不会解除拦截。

契约对执行者只读，所以采访阶段如果写契约被拦住，应先把草稿存到 `.omp/state/contract-draft.yaml`，再交给人安装。

`adversarial-verifier` 对照 `current.yaml` 检查结论，并返回五类证据：`structural`、`behavioral`、`integration`、`source`、`judgment`。

### 结构化状态、被否决的假设和事件记录

`.omp/state/task-state.json` 是给机器读的进度：`task_id`、`stage`、`confirmed_facts`、`rejected_hypotheses`（含 `hypothesis`、`why_rejected`、`evidence`）、`decisions`，以及 `external_actions`（含 `id`、`action`、`idempotency_key`、`status`、`last_checked_at`）。

`implementation-notes.md` 是给人读的偏离说明和设计理由，不能代替任务状态。

`.omp/state/events.jsonl` 在 `tool_call` 被拦截时写一行，在 `session_stop` 通过、拦截或达到续跑上限后放行时也写一行。每行只记时间、事件、工具、目标或原因、决定，不记文件内容、命令原文或密钥。测试通过 `OMP_EVENTS_LOG` 把记录写到临时目录。`events.jsonl` 已被 gitignore。

### 重试前先对账

外部副作用按 `Planned -> Submitted -> Unknown -> Confirmed` 记录。超时或会话恢复后，先用稳定标识查询远端，再决定要不要重试 `git push`、`gh pr create`、评论或部署。

`scripts/ship-check.sh` 会报告分支、上游跟踪状态；在已安装并登录 `gh`、且存在 `origin` 时，只读执行 `gh pr list --head <当前分支>`。它不会推送，也不会创建 pull request。

### 阶段图

`AGENTS.md` 要求按这个顺序推进：

`Investigate -> Reproduce -> Implement -> Verify -> Deliver -> Approval`

修 bug 之前必须先有失败复现。某个单元验收失败时，只把这个单元交给隔离 worktree 子 Agent（`isolated: true`）返工，然后重新验收组装后的结果。

### harness 自身回归

`tests/extension-guard.test.ts` 通过 omp 自己的扩展加载器加载真实扩展。它覆盖原有护栏和最多 3 次续跑的停止门禁，也覆盖契约路径、默认 harness 保护、人工开关、契约解析失败时的兜底，以及事件记录。测试把 `OMP_EVENTS_LOG` 指到临时目录。

## omp 的真实路径和接口

| 部分 | 位置或接口 |
| --- | --- |
| 项目设置 | `.omp/config.yml` 或 `.omp/settings.json` |
| 扩展 | `.omp/extensions/*.ts`，默认导出 `(pi: ExtensionAPI) => void` |
| 旧式 hooks | `.omp/hooks/pre/` 和 `.omp/hooks/post/`。19.8.14 的 `HookAPI` 没有 `session_stop` |
| 子 Agent | `.omp/agents/*.md`，带 YAML frontmatter |
| Skills | `.omp/skills/<name>/SKILL.md`，必须有 `description` |
| 工具护栏 | `pi.on("tool_call", ...)` 返回 `{ block: true, reason }` |
| 结束门禁 | `pi.on("session_stop", ...)` 返回 `{ decision: "block", reason }` 以要求继续 |

`session_stop` 在主 Agent 这一轮即将结束时触发。`decision: "block"` 会带着 `reason` 让会话继续。omp 对普通 `continue: true` 最多 8 次，但 `decision: "block"` 不受这个上限限制，所以扩展自己限制为最多 3 次续跑。之后如果检查仍然失败，就允许这一轮结束。

子 Agent 收不到 `session_stop`。这个门禁只作用于主会话。

worktree 隔离不是 agent frontmatter 字段。需要打开 `task.isolation.enabled`，并在派发子 Agent 时传 `isolated: true`。本项目已设置 `task.isolation.enabled: true`。

## 参考文章与实践对照

下面两篇原文留在这里，方便以后检查实践有没有偏离：

- Addy Osmani，[How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903)
- bubbdex，[Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323)

### Addy Osmani

| 实践 | 仓库里的位置 | 仍有的边界 |
| --- | --- | --- |
| 1. 教会它启动并实测应用 | `.omp/skills/verify-app/SKILL.md`、`scripts/stop-verify.sh` | HTTP 实测靠 skill，需要 agent 自己去跑。停止门禁跑的是单测和受保护文件校验和，不会打开浏览器点页面。 |
| 2. 直接给完整问题 | `AGENTS.md` 的结果导向部分；契约里的 `goal` | 更大的问题和证据来源仍要由人提供。 |
| 3. 只描述结果，不规定步骤 | `AGENTS.md`；`.omp/contracts/current.yaml` | 契约记录结果和约束，但不会检查提示词是不是这样写的。 |
| 4. 大活开工前先采访 | `.omp/skills/interview-first/SKILL.md` | 采访是一条指令。落下来的结果是契约和任务状态。如果护栏拦住契约写入，需要人来安装。 |
| 5. 用第二个 Agent 挑战结论 | `.omp/agents/adversarial-verifier.md` | 隔离取决于 `task.isolation.enabled` 和 `isolated: true`。自动检查里没有真实模型的对抗运行。 |
| 6. 用 Stop hook 强制跑测试 | `.omp/extensions/guardrails.ts` 的 `session_stop` | 连续失败并续跑 3 次后，会话会被允许结束。子 Agent 收不到 `session_stop`。 |
| 7. 同一个错误纠正两次就写成规则 | `AGENTS.md` | 写规则仍需人看过。改 harness 时应给 `tests/extension-guard.test.ts` 补用例。 |
| 8. 用自然语言限定自动模式 | `guardrails.ts` 拦截 `.env`、受保护数据、harness 文件、契约路径、`git push`、强制推送和 `git reset --hard` | 这是工具调用护栏，不是操作系统沙箱。把路径藏起来的命令仍可能绕过文本检查。 |
| 9. 长任务离开本机继续跑 | 无头 `omp -p` | 这个模板没有托管云端会话。 |
| 10. 周期性杂活自动化 | `scripts/weekly-flaky-scan.sh`、`automations/`、`.github/workflows/weekly-chore.yml.example` | 仓库不会安装 cron、启用 timer，也不会自动开 pull request。 |
| 11. 把 pull request 推到可合并 | `.omp/skills/ship-check/SKILL.md`、`scripts/ship-check.sh` | 推送、创建 PR 和合并仍要人明确要求。不开启 auto-merge。 |
| 12. 看 diff 前先确定审查重点 | `.omp/skills/review-brief/SKILL.md`、`.omp/agents/risk-reviewer.md` | 审查摘要靠指令要求。认证、计费、删除和迁移仍由人审。 |

### bubbdex

| 实践 | 仓库里的位置 | 仍有的边界 |
| --- | --- | --- |
| 1. 先写一份系统能核对的契约 | `.omp/contracts/current.yaml`、`template.yaml` | 契约由 verifier 和人来核对。`session_stop` 仍只跑 `scripts/stop-verify.sh`，不会自动执行 `acceptance_checks` 里的每一项。 |
| 2. 让工作过程可观察 | `guardrails.ts` 的拦截原因；`.omp/state/events.jsonl` | 事件日志只记录被拦截的调用和停止决定，不记录每一次成功的工具调用。 |
| 3. 分开上下文、记忆、状态和历史 | `task-state.json`、`implementation-notes.md`、`events.jsonl` | 没有单独的长期记忆库。被否决的假设只有在 agent 写进去时才会保留。 |
| 4. 围绕证据设计循环 | 停止门禁、`verify-app`、被否决的假设 | 循环在成功时停止，或在 3 次续跑后停止。它不会把停滞和预算用尽分成两种结果。 |
| 5. 用图把依赖写清楚 | `AGENTS.md` 里的阶段顺序 | 阶段图是书面规则加一个 `stage` 字段，没有工作流引擎强制跳转。 |
| 6. 只退回失败单元，不扰动已成功的部分 | `AGENTS.md`，隔离 worktree 返工 | 隔离能力是有的，但不会自动发生。父 Agent 仍要带 `isolated: true` 派发。 |
| 7. 恢复就是对账 | `AGENTS.md`、`ship-check`、`scripts/ship-check.sh` | 脚本只报告远端和 PR 状态，不会自己改 `external_actions`。查询 PR 时仍可能和另一次运行撞车。 |
| 8. 让验收足够独立 | harness 和契约路径只读；`adversarial-verifier` 的五类证据 | `OMP_ALLOW_HARNESS_EDIT=1` 是进程级的人工开关，不是单独的审批服务。 |
| 9. 把人的决定放在会改变结果的地方 | 推送、PR 和合并需要明确要求；安装契约可能需要人 | 审批靠流程约定。harness 不会把批准记录绑定到某个 commit。 |
| 10. 把运行证据变成经过测试的改进 | `tests/extension-guard.test.ts` | 从 `events.jsonl` 归纳新回归用例仍是手工步骤。 |
| 11. 先做最小但完整的系统 | 文件、一个扩展、脚本和测试 | 没有持久编排器、并行 worker 池或托管云端运行器。执行留在本地。 |

## Advisor 模型

Advisor 默认关闭：

```yaml
advisor.enabled: false
```

要打开时，在 `.omp/config.yml` 里设置 `advisor.enabled: true`，并指定 `advisor` 模型角色，例如：

```yaml
advisor.enabled: true
modelRoles:
  advisor: commandcode/deepseek/deepseek-v4-flash
```

不要把 API key 写进仓库。omp 从环境变量或已保存的登录读取提供商凭据。

子 Agent 也可以在 frontmatter 里设置 `advisor: true`。本项目的 agent 没有打开它。

## 和 OpenCode 模板的差别

- OpenCode 用 `opencode.json` 权限，以及读取 `.claude/settings.json` 的社区 Stop hook。
- omp 用 TypeScript 扩展。护栏是 `tool_call`，验收门禁是 `session_stop`。
- `.omp/hooks/pre` 下的项目 hook 会经扩展运行器加载，但 `HookAPI` 没有 `session_stop`，所以门禁做成了扩展。
- omp 没有项目级自动化数据库。定时任务用 cron、systemd timer 或 GitHub Actions。
- omp 子 Agent 是 `.omp/agents/` 里的 markdown，可以声明结构化 `output` schema。
- 没有 hook 信任弹窗。`.omp/extensions` 里的项目扩展会被直接发现。

## 套用到其他仓库

```sh
scripts/apply-to-repo.sh /path/to/target-repo
```

目标里已有的文件会跳过。脚本会复制 `.omp/contracts/template.yaml` 和 `.omp/state/task-state.template.json`，不会复制 `current.yaml` 或 `task-state.json`，这样目标仓库按自己的任务填写。如果目标已有不同的 `data/protected/archive.json`，需要重新生成 `scripts/protected-archive.sha256`。

然后在那个仓库里启动 `omp`。

## 检查

```sh
omp --version
omp render-system -p
bun test
scripts/stop-verify.sh
scripts/ship-check.sh
scripts/scan-secrets.sh
```

`bun test` 会导入 `@oh-my-pi/pi-coding-agent`。如果这个包是全局安装、不在本仓库里，可以这样链接：

```sh
mkdir -p node_modules/@oh-my-pi
ln -sfn "$(dirname "$(dirname "$(readlink -f "$(command -v omp)")")")/install/global/node_modules/@oh-my-pi/pi-coding-agent" node_modules/@oh-my-pi/pi-coding-agent
```

这个链接会被 git 忽略。

## 定时任务

见 `automations/weekly-flaky-tests.md`。本仓库不会安装 cron，也不会启用 systemd timer。
