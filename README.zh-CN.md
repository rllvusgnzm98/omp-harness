# omp harness

[English](README.md) | [简体中文](README.zh-CN.md)

这是给 Oh My Pi（`omp`）用的可复用 coding-agent harness。它沿用 Addy Osmani 在 [How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903) 里的循环，也对照 bubbdex 的 [Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323)。

已对照 `omp/19.8.14` 验证，安装方式：

```sh
scripts/bootstrap.sh             # bun install --frozen-lockfile，然后跑一次停止门禁
scripts/bootstrap.sh --with-omp  # 另外全局安装锁定版本的 omp CLI
```

omp 版本只在 `package.json` 里锁定一次，CI、测试和新机器都用同一个版本。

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

## 架构

### 任务契约

`.omp/contracts/current.yaml` 是当前任务里可以被核对的约定，包含 `task_id`、`goal`、`non_goals`、`forbidden_paths`、`invariants`、`acceptance_checks`、`readonly_verification_paths`，以及可选的 `risk_paths` 和 `source_paths`。`.omp/contracts/template.yaml` 是空白模板。

每条验收检查有 `id`、`command`，可选 `expect`（`exit N`，默认 `exit 0`）、`timeout_sec`（默认 120）和 `when`（`manual` 表示门禁跳过）。`scripts/stop-verify.sh` 先核对受保护文件校验和，再由 `scripts/verify-contract.mjs` 逐条执行检查，并写出 `.omp/state/verify-report.json`：结果、每条检查的输出尾部、HEAD SHA 和工作区指纹。停止门禁、CI 和 `ship-check` 跑的是同一条命令，所以"完成"在哪里都是同一个意思。需要运行中服务的检查应自己启动和关闭服务，例如 `demo-app/smoke/http-smoke.mjs`。

`interview-first` 结束时要写下这份契约，以及 `.omp/state/task-state.json`。需求留在契约里，假设留在任务状态里，避免换做法时把目标悄悄改掉。

`guardrails.ts` 在每次 `tool_call` 时重新读取 `current.yaml`。契约缺失或读坏时，内置保护仍然有效。

### 验收权只读

执行者不能改写用来判断自己的检查。默认禁止写入：

- `.omp/extensions/`
- `.omp/contracts/`
- `.omp/lib/`
- `scripts/stop-verify.sh`、`scripts/verify-contract.mjs`、`scripts/approve.sh`、`scripts/check-harness-change.mjs`
- `scripts/protected-archive.sha256`
- `.github/workflows/`、`.github/CODEOWNERS`
- `data/protected/`
- 契约里 `forbidden_paths` 或 `readonly_verification_paths` 列出的路径

这些文件仍可读，`.env` 除外。

人工维护时，可以用 `OMP_ALLOW_HARNESS_EDIT=1` 启动进程，从而允许修改 harness 和契约。这个开关不会放开 `.env` 或 `data/protected/**`。它看的是 omp 进程自己的环境变量，在某条 shell 命令前面加上这个变量，不会解除拦截。

契约对执行者只读，所以采访阶段如果写契约被拦住，应先把草稿存到 `.omp/state/contract-draft.yaml`，再交给人安装。

`adversarial-verifier` 对照 `current.yaml` 检查结论，并返回五类证据：`structural`、`behavioral`、`integration`、`source`、`judgment`。

当改动文件命中契约的 `risk_paths` 时，停止门禁要求 `.omp/state/verifier-report.json` 存在，其 `fingerprint` 等于当前工作区指纹（`node scripts/verify-contract.mjs --fingerprint`），且 `findings` 和 `contract_gaps` 为空。之后任何修改都会改变指纹，所以 verifier 必须看的是最终状态。

CI 里的 `harness-change` 任务会在 PR 改动 harness 或验收路径时失败，直到维护者加上 `harness-change-approved` 标签。`.github/CODEOWNERS` 列出同样的路径，供分支保护使用。

### 结构化状态、被否决的假设和事件记录

`.omp/state/task-state.json` 是给机器读的进度：`task_id`、`kind`（`bug`、`feature` 等）、`stage`、`reproduction`（`command`、`observed_exit`、`observed_output`）、`confirmed_facts`、`rejected_hypotheses`（含 `hypothesis`、`why_rejected`、`evidence`）、`decisions`，以及 `external_actions`（含 `id`、`action`、`idempotency_key`、`status`、`last_checked_at`）。

`implementation-notes.md` 是给人读的偏离说明和设计理由，不能代替任务状态。

`.omp/state/events.jsonl` 在 `tool_call` 被拦截时写一行，在 `session_stop` 通过、拦截或达到续跑上限后放行时也写一行。每行只记时间、事件、工具、目标或原因、决定，不记文件内容、命令原文或密钥。测试通过 `OMP_EVENTS_LOG` 把记录写到临时目录。`events.jsonl` 已被 gitignore。

### 重试前先对账

外部副作用按 `Planned -> Submitted -> Unknown -> Confirmed` 记录。超时或会话恢复后，先用稳定标识查询远端，再决定要不要重试 `git push`、`gh pr create`、评论或部署。

`scripts/ship-check.sh` 会报告分支、上游跟踪状态；在已安装并登录 `gh`、且存在 `origin` 时，只读执行 `gh pr list --head <当前分支>`，并列出 HEAD 已有的审批。它不会推送，也不会创建 pull request。

### 绑定到 commit 的审批

`git push`、`gh pr create` 和 `gh pr merge` 默认被拦截，除非 `.omp/state/approvals.jsonl` 里有针对该动作和当前 HEAD 的人工审批。审批由人运行 `scripts/approve.sh push|pr|merge` 记录；agent 不能运行这个脚本，也不能写这个文件，即使设置了 `OMP_ALLOW_HARNESS_EDIT=1`。推送的每个 ref 都必须指向这个 HEAD，`gh pr create --head` 必须是它，`gh pr merge` 必须带 `--match-head-commit <HEAD>`，这样 PR 头不是被批准的 commit 时 GitHub 会拒绝合并。审批放行的命令仍要经过 `.env` 和受保护路径检查。新的 commit 需要新的审批。强制推送、删除远端分支、推送 tag、`git reset --hard` 和 `gh pr merge --auto` 始终被拦截。

### PR 之后

`pr-feedback` 让循环在 PR 创建后继续。`scripts/pr-status.sh` 把该分支 PR 的检查结果、审查结论、未解决的审查线程和评论写入 `.omp/state/pr-status.json`，退出码 0 表示检查已上报且全绿、没有未解决的线程，3 表示检查尚未上报或仍在运行，2 表示需要处理。返回 2 时 agent 回到 `Implement`，先在本地复现 CI 失败，再修复、验证，并申请新的推送审批。`.github/PULL_REQUEST_TEMPLATE.md` 带有 review-brief 的四项内容。

### 重复纠正

`node scripts/record-correction.mjs <key> "<摘要>"` 在 `.omp/state/corrections.json` 里给一次用户纠正计数。从第二次起，停止门禁会持续提示，直到规则写好并用 `--rule-written <key>` 标记。

### 阶段图

`AGENTS.md` 要求按这个顺序推进：

`Investigate -> Reproduce -> Implement -> Verify -> Deliver -> Approval`

修 bug 之前必须先有失败复现，而且这一条是强制的：当 `task-state.json` 里 `kind: bug`，且没有带命令和非零 `observed_exit` 的 `reproduction` 时，写入契约 `source_paths` 会被拦截，`OMP_ALLOW_HARNESS_EDIT=1` 也不能解除。到停止门禁时，同一条复现命令必须退出 0。某个单元验收失败时，只把这个单元交给隔离 worktree 子 Agent（`isolated: true`）返工，然后重新验收组装后的结果。

### harness 自身回归

`tests/extension-guard.test.ts` 通过 omp 自己的扩展加载器加载真实扩展。它覆盖原有护栏和最多 3 次续跑的停止门禁，也覆盖契约路径、默认 harness 保护、人工开关、契约解析失败时的兜底、事件记录、阶段门禁、绑定 commit 的审批、停止门禁超时和持久化的续跑计数、契约驱动的检查、`risk_paths` 的 verifier 证据，以及纠正计数。测试把 `OMP_EVENTS_LOG` 和 `OMP_STOP_GATE_STATE` 指到临时目录。

`scripts/smoke-apply.sh` 把 harness 套到一个全新的空仓库，检查门禁在没有契约时通过、用模板契约时通过、遇到失败检查时拦截。CI 在每个 PR 上运行它。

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

`session_stop` 在主 Agent 这一轮即将结束时触发。`decision: "block"` 会带着 `reason` 让会话继续。omp 对普通 `continue: true` 最多 8 次，但 `decision: "block"` 不受这个上限限制，所以扩展自己限制为最多 3 次续跑，并按会话存进 `.omp/state/stop-gate.json`，重启不会清零。之后如果检查仍然失败，就允许这一轮结束，agent 必须报告为受阻而不是完成。`scripts/stop-verify.sh` 超过 `OMP_STOP_VERIFY_TIMEOUT_SEC`（默认 900）会被终止，每条验收检查超过自己的 `timeout_sec` 也会被终止。

子 Agent 收不到 `session_stop`。这个门禁只作用于主会话。

worktree 隔离不是 agent frontmatter 字段。需要打开 `task.isolation.enabled`，并在派发子 Agent 时传 `isolated: true`。本项目已设置 `task.isolation.enabled: true`。

## 参考文章与实践对照

下面两篇原文留在这里，方便以后检查实践有没有偏离：

- Addy Osmani，[How to hand Claude Code bigger work](https://x.com/addyosmani/status/2136723307953262903)
- bubbdex，[Harness, Memory, Loops & Graphs: The Architecture of Reliable AI Agents](https://x.com/bubbubbdex/status/2129596721445454323)

### Addy Osmani

| 实践 | 仓库里的位置 | 仍有的边界 |
| --- | --- | --- |
| 1. 教会它启动并实测应用 | `.omp/skills/verify-app/SKILL.md`、`scripts/stop-verify.sh`、`demo-app/smoke/http-smoke.mjs` | 停止门禁会启动真实服务，通过 HTTP 检查 `/health` 和 `/export`，但不驱动浏览器。 |
| 2. 直接给完整问题 | `AGENTS.md` 的结果导向部分；契约里的 `goal` | 更大的问题和证据来源仍要由人提供。 |
| 3. 只描述结果，不规定步骤 | `AGENTS.md`；`.omp/contracts/current.yaml` | 契约记录结果和约束，但不会检查提示词是不是这样写的。 |
| 4. 大活开工前先采访 | `.omp/skills/interview-first/SKILL.md` | 采访是一条指令。落下来的结果是契约和任务状态。如果护栏拦住契约写入，需要人来安装。 |
| 5. 用第二个 Agent 挑战结论 | `.omp/agents/adversarial-verifier.md` | 隔离取决于 `task.isolation.enabled` 和 `isolated: true`。自动检查里没有真实模型的对抗运行。 |
| 6. 用 Stop hook 强制跑测试 | `.omp/extensions/guardrails.ts` 的 `session_stop` | 连续失败并续跑 3 次后，会话会被允许结束。子 Agent 收不到 `session_stop`。 |
| 7. 同一个错误纠正两次就写成规则 | `AGENTS.md`、`scripts/record-correction.mjs` | 计数和门禁提示是自动的，写规则仍需人看过。 |
| 8. 用自然语言限定自动模式 | `guardrails.ts` 拦截 `.env`、受保护数据、harness 文件、契约路径、未经审批的推送/PR/合并、强制推送和 `git reset --hard` | 这是工具调用护栏，不是操作系统沙箱。把路径藏起来的命令仍可能绕过文本检查。 |
| 9. 长任务离开本机继续跑 | 无头 `omp -p` | 这个模板没有托管云端会话。 |
| 10. 周期性杂活自动化 | `.github/workflows/weekly-flaky-scan.yml`、`scripts/weekly-flaky-scan.sh` | 定时任务在 GitHub 上运行，失败时新建或更新同一个 issue，不会开 PR。 |
| 11. 把 pull request 推到可合并 | `ship-check`、`pr-feedback`、`.github/workflows/ci.yml`、PR 模板 | 推送、创建 PR 和合并需要针对具体 commit 的人工审批。不开启 auto-merge。 |
| 12. 看 diff 前先确定审查重点 | `.omp/skills/review-brief/SKILL.md`、`.omp/agents/risk-reviewer.md` | 审查摘要靠指令要求。认证、计费、删除和迁移仍由人审。 |

### bubbdex

| 实践 | 仓库里的位置 | 仍有的边界 |
| --- | --- | --- |
| 1. 先写一份系统能核对的契约 | `.omp/contracts/current.yaml`、`scripts/verify-contract.mjs` | 每条非 manual 的 `acceptance_checks` 都会在停止门禁和 CI 里执行。没有对应命令的不变量仍靠审查。 |
| 2. 让工作过程可观察 | `guardrails.ts` 的拦截原因；`.omp/state/events.jsonl` | 事件日志只记录被拦截的调用和停止决定，不记录每一次成功的工具调用。 |
| 3. 分开上下文、记忆、状态和历史 | `task-state.json`、`implementation-notes.md`、`events.jsonl` | 没有单独的长期记忆库。被否决的假设只有在 agent 写进去时才会保留。 |
| 4. 围绕证据设计循环 | 停止门禁、`verify-app`、被否决的假设 | 循环在成功时停止，或在 3 次续跑后停止。它不会把停滞和预算用尽分成两种结果。 |
| 5. 用图把依赖写清楚 | `AGENTS.md` 里的阶段顺序；`guardrails.ts` 的阶段门禁 | 只强制了"先复现再实现"这一条边，其余跳转仍是书面规则加 `stage` 字段。 |
| 6. 只退回失败单元，不扰动已成功的部分 | `AGENTS.md`，隔离 worktree 返工 | 隔离能力是有的，但不会自动发生。父 Agent 仍要带 `isolated: true` 派发。 |
| 7. 恢复就是对账 | `AGENTS.md`、`ship-check`、`scripts/ship-check.sh` | 脚本只报告远端和 PR 状态，不会自己改 `external_actions`。查询 PR 时仍可能和另一次运行撞车。 |
| 8. 让验收足够独立 | harness 路径只读；`risk_paths` 的 verifier 报告绑定工作区指纹；CI 的 `harness-change` 标签门禁 | `OMP_ALLOW_HARNESS_EDIT=1` 仍是进程级开关。标签门禁要配合分支保护才有约束力。 |
| 9. 把人的决定放在会改变结果的地方 | `scripts/approve.sh` 记录绑定 HEAD 的审批；护栏在推送、PR、合并前检查 | 审批记录是本地文件，agent 之外有 shell 权限的人都能写。 |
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
- omp 没有项目级自动化数据库。定时任务用 GitHub Actions 工作流。
- omp 子 Agent 是 `.omp/agents/` 里的 markdown，可以声明结构化 `output` schema。
- 没有 hook 信任弹窗。`.omp/extensions` 里的项目扩展会被直接发现。

## 套用到其他仓库

```sh
scripts/apply-to-repo.sh /path/to/target-repo
```

目标里已有的文件会跳过。`demo-app` 不会被复制，门禁也不依赖它：没有契约时只跑内置检查并给出提示。脚本会复制 `.omp/contracts/template.yaml` 和 `.omp/state/task-state.template.json`，不会复制 `current.yaml` 或 `task-state.json`，这样目标仓库按自己的任务填写。如果目标已有不同的 `data/protected/archive.json`，需要重新生成 `scripts/protected-archive.sha256`。

然后写好 `.omp/contracts/current.yaml`（或加载 `interview-first`），再在那个仓库里启动 `omp`。CI 和 PR 模板也会被复制；请按你的维护者修改 `.github/CODEOWNERS`。

## 检查

```sh
bun install --frozen-lockfile
bun test
scripts/stop-verify.sh
scripts/smoke-apply.sh
scripts/scan-secrets.sh
scripts/ship-check.sh
```

`.github/workflows/ci.yml` 在每个 PR 和 `main` 上运行同样的命令。

## 定时任务

`.github/workflows/weekly-flaky-scan.yml` 每周一把验收检查连跑三次。详见 `automations/weekly-flaky-tests.md`。
