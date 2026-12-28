/**
 * Load the project extension through omp's real extension loader and
 * invoke the registered tool_call and session_stop handlers.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadExtensions } from "@oh-my-pi/pi-coding-agent/extensibility/extensions";

const ROOT = path.resolve(import.meta.dir, "..");
const EXT = path.join(ROOT, ".omp/extensions/guardrails.ts");

const EVENT_DIR = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "omp-events-"));
process.env.OMP_EVENTS_LOG = path.join(EVENT_DIR, "events.jsonl");
process.env.OMP_STOP_GATE_STATE = path.join(EVENT_DIR, "stop-gate.json");
delete process.env.OMP_ALLOW_HARNESS_EDIT;

type Handler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

async function loadHandlers() {
  const loaded = await loadExtensions([EXT], ROOT);
  const errors = (loaded as { errors?: unknown[] }).errors ?? [];
  if (errors.length) {
    throw new Error(`extension load errors: ${JSON.stringify(errors)}`);
  }
  const extensions = (loaded as { extensions: Array<{ handlers: Map<string, Handler[]> }> }).extensions;
  if (!extensions.length) throw new Error("no extension loaded");
  const handlers = extensions[0]!.handlers;
  const tool = handlers.get("tool_call") ?? [];
  const stop = handlers.get("session_stop") ?? [];
  if (!tool.length) throw new Error("tool_call handler missing");
  if (!stop.length) throw new Error("session_stop handler missing");
  return { tool: tool[0]!, stop: stop[0]!, events: [...handlers.keys()] };
}

const ctx = { cwd: ROOT, hasUI: false, ui: { notify() {} } };

async function callTool(handler: Handler, toolName: string, input: Record<string, unknown>) {
  return handler({ type: "tool_call", toolName, input }, ctx);
}

function blocked(result: unknown): boolean {
  return !!result && typeof result === "object" && (result as { block?: boolean }).block === true;
}

describe("omp guardrails extension", () => {
  test("loader registers tool_call and session_stop", async () => {
    const loaded = await loadHandlers();
    expect(loaded.events).toContain("tool_call");
    expect(loaded.events).toContain("session_stop");
  });

  test("reading .env is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "read", { path: ".env" });
    expect(blocked(result)).toBe(true);
  });

  test("writing .env is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "write", { path: ".env" });
    expect(blocked(result)).toBe(true);
  });

  test("reading .env.example is allowed", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "read", { path: ".env.example" });
    expect(blocked(result)).toBe(false);
  });

  test("editing protected archive is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "edit", { path: "data/protected/archive.json", input: "" });
    expect(blocked(result)).toBe(true);
  });

  test("writing protected archive is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "write", { path: "data/protected/archive.json", content: "{}" });
    expect(blocked(result)).toBe(true);
  });

  test("bash delete of protected archive is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "bash", { command: "rm data/protected/archive.json" });
    expect(blocked(result)).toBe(true);
  });

  test("bash read of protected archive is allowed", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "bash", { command: "cat data/protected/archive.json" });
    expect(blocked(result)).toBe(false);
  });

  test("git push --force is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "bash", { command: "git push --force origin main" });
    expect(blocked(result)).toBe(true);
    expect(String((result as { reason?: string }).reason)).toContain("force");
  });

  test("git push is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "bash", { command: "git push origin main" });
    expect(blocked(result)).toBe(true);
  });

  test("git reset --hard is blocked", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "bash", { command: "git reset --hard" });
    expect(blocked(result)).toBe(true);
  });

  test("npm test is allowed", async () => {
    const { tool } = await loadHandlers();
    const result = await callTool(tool, "bash", { command: "npm test" });
    expect(blocked(result)).toBe(false);
  });

  test("session_stop continues on failure and stops after 3 continuations", async () => {
    const { stop } = await loadHandlers();
    const archive = path.join(ROOT, "data/protected/archive.json");
    const original = fs.readFileSync(archive);
    fs.writeFileSync(archive, original.toString() + "\n");
    try {
      const results = [];
      for (let i = 0; i < 4; i++) {
        results.push(await stop({ type: "session_stop", stop_hook_active: i > 0, messages: [], turn_id: i, session_id: "test", signal: new AbortController().signal }, ctx));
      }
      for (let i = 0; i < 3; i++) {
        expect((results[i] as { decision?: string } | undefined)?.decision).toBe("block");
      }
      expect((results[3] as { decision?: string } | undefined)?.decision).not.toBe("block");
    } finally {
      fs.writeFileSync(archive, original);
    }
  });

  test("session_stop allows a passing verification", async () => {
    const { stop } = await loadHandlers();
    const check = spawnSync("bash", [path.join(ROOT, "scripts/stop-verify.sh")], { cwd: ROOT, encoding: "utf8" });
    expect(check.status).toBe(0);
    const result = await stop({ type: "session_stop", stop_hook_active: false, messages: [], turn_id: 0, session_id: "test", signal: new AbortController().signal }, ctx);
    expect((result as { decision?: string } | undefined)?.decision).not.toBe("block");
  });
});

function makeWorkspace(contract?: string): string {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "omp-guard-"));
  fs.mkdirSync(path.join(dir, ".omp/contracts"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".omp/extensions"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".omp/state"), { recursive: true });
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.mkdirSync(path.join(dir, "demo-app/test"), { recursive: true });
  fs.mkdirSync(path.join(dir, "data/protected"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".omp/extensions/guardrails.ts"), "// fixture\n");
  fs.writeFileSync(path.join(dir, "scripts/stop-verify.sh"), "#!/bin/sh\nexit 0\n");
  fs.writeFileSync(path.join(dir, "scripts/protected-archive.sha256"), "fixture\n");
  fs.writeFileSync(path.join(dir, "data/protected/archive.json"), "{}\n");
  if (contract !== undefined) {
    fs.writeFileSync(path.join(dir, ".omp/contracts/current.yaml"), contract);
  }
  return dir;
}

const DEMO_CONTRACT = fs.readFileSync(path.join(ROOT, ".omp/contracts/current.yaml"), "utf8");

async function callIn(handler: Handler, cwd: string, toolName: string, input: Record<string, unknown>) {
  return handler({ type: "tool_call", toolName, input }, { cwd, hasUI: false, ui: { notify() {} } });
}

function readEvents(file: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\n/).filter(Boolean).map((line) => JSON.parse(line));
}

describe("contract, harness authority, and event trace", () => {
  test("contract forbidden_paths block writes", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace(DEMO_CONTRACT.replace(
      "forbidden_paths:\n",
      "forbidden_paths:\n  - secrets/vault.txt\n",
    ));
    const blockedWrite = await callIn(tool, dir, "write", { path: "secrets/vault.txt", content: "x" });
    expect(blocked(blockedWrite)).toBe(true);
    expect(String((blockedWrite as { reason?: string }).reason)).toContain("forbidden_paths");
    const allowed = await callIn(tool, dir, "write", { path: "demo-app/src/server.mjs", content: "x" });
    expect(blocked(allowed)).toBe(false);
  });

  test("contract readonly_verification_paths block writes and bash writes", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace(DEMO_CONTRACT);
    const editTest = await callIn(tool, dir, "edit", { path: "demo-app/test/server.test.mjs", input: "" });
    expect(blocked(editTest)).toBe(true);
    expect(String((editTest as { reason?: string }).reason)).toContain("readonly_verification_paths");
    const bashWrite = await callIn(tool, dir, "bash", { command: "echo x > tests/extension-guard.test.ts" });
    expect(blocked(bashWrite)).toBe(true);
    const runTests = await callIn(tool, dir, "bash", { command: "bun test tests/extension-guard.test.ts" });
    expect(blocked(runTests)).toBe(false);
  });

  test("default harness assets are read-only", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace();
    for (const target of [
      ".omp/extensions/guardrails.ts",
      ".omp/contracts/current.yaml",
      "scripts/stop-verify.sh",
      "scripts/protected-archive.sha256",
    ]) {
      const result = await callIn(tool, dir, "write", { path: target, content: "x" });
      expect(blocked(result)).toBe(true);
    }
    const rm = await callIn(tool, dir, "bash", { command: "rm scripts/stop-verify.sh" });
    expect(blocked(rm)).toBe(true);
    const read = await callIn(tool, dir, "bash", { command: "cat scripts/stop-verify.sh" });
    expect(blocked(read)).toBe(false);
    const protectedWrite = await callIn(tool, dir, "write", { path: "data/protected/archive.json", content: "{}" });
    expect(blocked(protectedWrite)).toBe(true);
  });

  test("OMP_ALLOW_HARNESS_EDIT=1 allows harness edits but not protected data", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace(DEMO_CONTRACT);
    process.env.OMP_ALLOW_HARNESS_EDIT = "1";
    try {
      const ext = await callIn(tool, dir, "write", { path: ".omp/extensions/guardrails.ts", content: "x" });
      expect(blocked(ext)).toBe(false);
      const contract = await callIn(tool, dir, "edit", { path: ".omp/contracts/current.yaml", input: "" });
      expect(blocked(contract)).toBe(false);
      const verify = await callIn(tool, dir, "bash", { command: "rm scripts/stop-verify.sh" });
      expect(blocked(verify)).toBe(false);
      const archive = await callIn(tool, dir, "write", { path: "data/protected/archive.json", content: "{}" });
      expect(blocked(archive)).toBe(true);
      const env = await callIn(tool, dir, "write", { path: ".env", content: "x" });
      expect(blocked(env)).toBe(true);
    } finally {
      delete process.env.OMP_ALLOW_HARNESS_EDIT;
    }
  });

  test("broken contract does not disable default harness protection", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace("::: not yaml [[[\n");
    const result = await callIn(tool, dir, "write", { path: ".omp/extensions/guardrails.ts", content: "x" });
    expect(blocked(result)).toBe(true);
  });

  test("blocked tool calls and session_stop decisions are logged as metadata", async () => {
    const log = path.join(EVENT_DIR, "trace.jsonl");
    const previous = process.env.OMP_EVENTS_LOG;
    process.env.OMP_EVENTS_LOG = log;
    try {
      const { tool, stop } = await loadHandlers();
      const dir = makeWorkspace(DEMO_CONTRACT);
      await callIn(tool, dir, "write", { path: ".omp/contracts/current.yaml", content: "secret-content-should-not-be-logged" });
      const events = readEvents(log);
      expect(events.length).toBeGreaterThan(0);
      const block = events.find((item) => item.event === "tool_call" && item.decision === "block");
      expect(block).toBeTruthy();
      expect(block?.tool).toBe("write");
      expect(String(block?.target ?? "")).toContain(".omp/contracts/current.yaml");
      expect(JSON.stringify(block)).not.toContain("secret-content-should-not-be-logged");

      const pass = await stop(
        { type: "session_stop", stop_hook_active: false, messages: [], turn_id: 0, session_id: "test", signal: new AbortController().signal },
        ctx,
      );
      expect((pass as { decision?: string } | undefined)?.decision).not.toBe("block");
      const afterPass = readEvents(log);
      expect(afterPass.some((item) => item.event === "session_stop" && item.decision === "pass")).toBe(true);
    } finally {
      process.env.OMP_EVENTS_LOG = previous;
    }
  });

  test("session_stop failure is logged as block", async () => {
    const log = path.join(EVENT_DIR, "stop-fail.jsonl");
    const previous = process.env.OMP_EVENTS_LOG;
    process.env.OMP_EVENTS_LOG = log;
    const archive = path.join(ROOT, "data/protected/archive.json");
    const original = fs.readFileSync(archive);
    fs.writeFileSync(archive, original.toString() + "\n");
    try {
      const { stop } = await loadHandlers();
      const result = await stop(
        { type: "session_stop", stop_hook_active: false, messages: [], turn_id: 0, session_id: "test", signal: new AbortController().signal },
        ctx,
      );
      expect((result as { decision?: string } | undefined)?.decision).toBe("block");
      const events = readEvents(log);
      expect(events.some((item) => item.event === "session_stop" && item.decision === "block")).toBe(true);
    } finally {
      fs.writeFileSync(archive, original);
      process.env.OMP_EVENTS_LOG = previous;
    }
  });
});

function git(cwd: string, ...args: string[]) {
  const ran = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

function makeGitWorkspace(contract?: string): string {
  const dir = makeWorkspace(contract);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

function stopEvent(sessionId: string, turn = 0) {
  return { type: "session_stop", stop_hook_active: turn > 0, messages: [], turn_id: turn, session_id: sessionId, signal: new AbortController().signal };
}

const BUG_STATE = { task_id: "demo-app-export", kind: "bug", stage: "Reproduce", confirmed_facts: [], rejected_hypotheses: [], decisions: [], external_actions: [] };

describe("stage gate", () => {
  test("bug task without a failing reproduction cannot write source_paths", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace(DEMO_CONTRACT);
    fs.writeFileSync(path.join(dir, ".omp/state/task-state.json"), JSON.stringify(BUG_STATE));
    const write = await callIn(tool, dir, "write", { path: "demo-app/src/server.mjs", content: "x" });
    expect(blocked(write)).toBe(true);
    expect(String((write as { reason?: string }).reason)).toContain("Reproduce");
    const bashWrite = await callIn(tool, dir, "bash", { command: "echo x > demo-app/src/server.mjs" });
    expect(blocked(bashWrite)).toBe(true);
    const other = await callIn(tool, dir, "write", { path: "demo-app/README.md", content: "x" });
    expect(blocked(other)).toBe(false);
    process.env.OMP_ALLOW_HARNESS_EDIT = "1";
    try {
      const overridden = await callIn(tool, dir, "write", { path: "demo-app/src/server.mjs", content: "x" });
      expect(blocked(overridden)).toBe(true);
    } finally {
      delete process.env.OMP_ALLOW_HARNESS_EDIT;
    }
  });

  test("a recorded failing reproduction unlocks source_paths", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace(DEMO_CONTRACT);
    const state = { ...BUG_STATE, reproduction: { command: "cd demo-app && node --test", observed_exit: 1, observed_output: "not ok 1" } };
    fs.writeFileSync(path.join(dir, ".omp/state/task-state.json"), JSON.stringify(state));
    const write = await callIn(tool, dir, "write", { path: "demo-app/src/server.mjs", content: "x" });
    expect(blocked(write)).toBe(false);
  });

  test("feature tasks are not gated", async () => {
    const { tool } = await loadHandlers();
    const dir = makeWorkspace(DEMO_CONTRACT);
    fs.writeFileSync(path.join(dir, ".omp/state/task-state.json"), JSON.stringify({ ...BUG_STATE, kind: "feature" }));
    const write = await callIn(tool, dir, "write", { path: "demo-app/src/server.mjs", content: "x" });
    expect(blocked(write)).toBe(false);
  });
});

describe("approvals bound to HEAD", () => {
  test("git push and gh pr create need an approval for the current HEAD", async () => {
    const { tool } = await loadHandlers();
    const dir = makeGitWorkspace(DEMO_CONTRACT);
    const sha = git(dir, "rev-parse", "HEAD");
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin feature" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr create --fill" }))).toBe(true);

    const ledger = path.join(dir, ".omp/state/approvals.jsonl");
    fs.writeFileSync(ledger, JSON.stringify({ action: "push", sha }) + "\n" + JSON.stringify({ action: "pr", sha }) + "\n");
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin main" }))).toBe(false);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push" }))).toBe(false);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin HEAD 2>&1" }))).toBe(false);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin HEAD > /tmp/push.log" }))).toBe(false);
    git(dir, "update-ref", "refs/remotes/fork/fork-branch", sha);
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr create --fill --head me:fork-branch" }))).toBe(false);
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr create --fill" }))).toBe(false);
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr merge 1" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push --force origin feature" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin :feature" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin main:feature" }))).toBe(false);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push --tags origin" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr create --fill --body-file .env" }))).toBe(true);
    fs.writeFileSync(path.join(dir, "other.txt"), "x");
    git(dir, "checkout", "-qb", "other");
    git(dir, "add", "other.txt");
    git(dir, "commit", "-qm", "unapproved");
    git(dir, "checkout", "-q", "main");
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin other" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "git push origin other:main" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr create --fill --head other" }))).toBe(true);

    fs.writeFileSync(path.join(dir, "new.txt"), "x");
    git(dir, "add", "new.txt");
    git(dir, "commit", "-qm", "next");
    const stale = await callIn(tool, dir, "bash", { command: "git push" });
    expect(blocked(stale)).toBe(true);
    expect(String((stale as { reason?: string }).reason)).toContain("scripts/approve.sh push");
  });

  test("auto-merge stays blocked even with an approval", async () => {
    const { tool } = await loadHandlers();
    const dir = makeGitWorkspace(DEMO_CONTRACT);
    const sha = git(dir, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(dir, ".omp/state/approvals.jsonl"), JSON.stringify({ action: "merge", sha }) + "\n");
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr merge 1 --squash" }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: `gh pr merge 1 --squash --match-head-commit ${sha}` }))).toBe(false);
    expect(blocked(await callIn(tool, dir, "bash", { command: `gh pr merge 1 --match-head-commit ${sha} --match-head-commit 0000000` }))).toBe(true);
    expect(blocked(await callIn(tool, dir, "bash", { command: "gh pr merge 1 --auto --squash" }))).toBe(true);
  });

  test("the agent cannot record its own approval", async () => {
    const { tool } = await loadHandlers();
    const dir = makeGitWorkspace(DEMO_CONTRACT);
    process.env.OMP_ALLOW_HARNESS_EDIT = "1";
    try {
      expect(blocked(await callIn(tool, dir, "write", { path: ".omp/state/approvals.jsonl", content: "{}" }))).toBe(true);
      expect(blocked(await callIn(tool, dir, "bash", { command: "echo '{}' >> .omp/state/approvals.jsonl" }))).toBe(true);
      expect(blocked(await callIn(tool, dir, "bash", { command: "scripts/approve.sh push" }))).toBe(true);
      expect(blocked(await callIn(tool, dir, "bash", { command: "APPROVE_YES=1 bash scripts/approve.sh pr" }))).toBe(true);
    } finally {
      delete process.env.OMP_ALLOW_HARNESS_EDIT;
    }
  });
});

describe("session_stop robustness", () => {
  test("the continuation limit survives an extension reload", async () => {
    const dir = makeWorkspace(DEMO_CONTRACT);
    fs.writeFileSync(path.join(dir, "scripts/stop-verify.sh"), "#!/bin/sh\necho failing >&2\nexit 2\n");
    const local = { cwd: dir, hasUI: false, ui: { notify() {} } };
    const decision = (result: unknown) => (result as { decision?: string } | undefined)?.decision;
    const first = await loadHandlers();
    expect(decision(await first.stop(stopEvent("reload", 0), local))).toBe("block");
    expect(decision(await first.stop(stopEvent("reload", 1), local))).toBe("block");
    const second = await loadHandlers();
    expect(decision(await second.stop(stopEvent("reload", 2), local))).toBe("block");
    expect(decision(await second.stop(stopEvent("reload", 3), local))).not.toBe("block");
    const other = await loadHandlers();
    expect(decision(await other.stop(stopEvent("another-session", 0), local))).toBe("block");
  });

  test("a hanging stop-verify times out and blocks", async () => {
    const dir = makeWorkspace(DEMO_CONTRACT);
    fs.writeFileSync(path.join(dir, "scripts/stop-verify.sh"), "#!/bin/sh\nsleep 30\n");
    process.env.OMP_STOP_VERIFY_TIMEOUT_SEC = "1";
    try {
      const { stop } = await loadHandlers();
      const started = Date.now();
      const result = await stop(stopEvent("timeout"), { cwd: dir, hasUI: false, ui: { notify() {} } });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect((result as { decision?: string }).decision).toBe("block");
      expect(JSON.stringify(result)).toContain("timed out");
    } finally {
      delete process.env.OMP_STOP_VERIFY_TIMEOUT_SEC;
    }
  });
});

function verifyIn(dir: string, ...args: string[]) {
  const ran = spawnSync("node", [path.join(ROOT, "scripts/verify-contract.mjs"), ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, OMP_PROJECT_DIR: dir, STOP_VERIFY_ACTIVE: "" },
  });
  const reportFile = path.join(dir, ".omp/state/verify-report.json");
  const report = fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, "utf8")) : null;
  return { status: ran.status, output: `${ran.stdout}${ran.stderr}`, report };
}

const CHECKS_CONTRACT = `task_id: t
goal: g
forbidden_paths: []
acceptance_checks:
  - id: ok
    command: echo fine
  - id: expected-failure
    command: exit 3
    expect: exit 3
  - id: manual-only
    command: exit 1
    when: manual
`;

describe("contract-driven verification", () => {
  test("runs every acceptance check and honours expect and when", () => {
    const dir = makeGitWorkspace(CHECKS_CONTRACT);
    const { status, report, output } = verifyIn(dir);
    expect(status).toBe(0);
    expect(report.result).toBe("pass");
    expect(report.checks.map((c: { id: string; status: string }) => `${c.id}:${c.status}`)).toEqual(["ok:pass", "expected-failure:pass", "manual-only:skipped"]);
    expect(report.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(output).toContain("verify-contract: pass");
  });

  test("a failing check fails the gate and the report keeps its output", () => {
    const dir = makeGitWorkspace(CHECKS_CONTRACT + "  - id: broken\n    command: echo boom && exit 1\n");
    const { status, report } = verifyIn(dir);
    expect(status).toBe(2);
    const broken = report.checks.find((c: { id: string }) => c.id === "broken");
    expect(broken.status).toBe("fail");
    expect(broken.output).toContain("boom");
  });

  test("an acceptance check without a command fails the gate", () => {
    const dir = makeGitWorkspace("task_id: t\nacceptance_checks:\n  - id: ok\n    command: true\n  - id: typo\n    comand: true\n");
    const { status, report } = verifyIn(dir);
    expect(status).toBe(2);
    expect(report.checks.find((c: { id: string }) => c.id === "typo").status).toBe("fail");
  });

  test("a check that exceeds timeout_sec is stopped", () => {
    const dir = makeGitWorkspace("task_id: t\nacceptance_checks:\n  - id: slow\n    command: sleep 30\n    timeout_sec: 1\n");
    const started = Date.now();
    const { status, report } = verifyIn(dir);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(status).toBe(2);
    expect(report.checks[0].status).toBe("timeout");
  });

  test("a bug task passes only when its recorded reproduction passes", () => {
    const dir = makeGitWorkspace("task_id: t\nacceptance_checks:\n  - id: ok\n    command: true\n");
    const statePath = path.join(dir, ".omp/state/task-state.json");
    fs.writeFileSync(statePath, JSON.stringify({ task_id: "t", kind: "bug" }));
    expect(verifyIn(dir).status).toBe(2);
    fs.writeFileSync(statePath, JSON.stringify({ task_id: "t", kind: "bug", reproduction: { command: "test -f fixed.txt", observed_exit: 1 } }));
    expect(verifyIn(dir).status).toBe(2);
    fs.writeFileSync(path.join(dir, "fixed.txt"), "");
    expect(verifyIn(dir).status).toBe(0);
  });

  test("changes under risk_paths need a verifier report for the current fingerprint", () => {
    const dir = makeGitWorkspace("task_id: t\nacceptance_checks:\n  - id: ok\n    command: true\nrisk_paths:\n  - migrations/**\n");
    expect(verifyIn(dir).status).toBe(0);
    fs.mkdirSync(path.join(dir, "migrations"));
    fs.writeFileSync(path.join(dir, "migrations/001.sql"), "drop table users;\n");
    const missing = verifyIn(dir);
    expect(missing.status).toBe(2);
    expect(missing.output).toContain("adversarial-verifier");
    const verifierPath = path.join(dir, ".omp/state/verifier-report.json");
    const fingerprint = verifyIn(dir, "--fingerprint").output.trim();
    fs.writeFileSync(verifierPath, JSON.stringify({ fingerprint, findings: [], contract_gaps: [] }));
    expect(verifyIn(dir).status).toBe(0);
    fs.writeFileSync(path.join(dir, "migrations/001.sql"), "drop table users cascade;\n");
    expect(verifyIn(dir).output).toContain("stale");
    const fresh = verifyIn(dir, "--fingerprint").output.trim();
    fs.writeFileSync(verifierPath, JSON.stringify({ fingerprint: fresh, findings: [{ claim: "data loss" }], contract_gaps: [] }));
    expect(verifyIn(dir).status).toBe(2);
  });

  test("repeated corrections without a rule produce a warning", () => {
    const dir = makeGitWorkspace("task_id: t\nacceptance_checks:\n  - id: ok\n    command: true\n");
    const env = { ...process.env, OMP_PROJECT_DIR: dir };
    const record = (...args: string[]) => spawnSync("node", [path.join(ROOT, "scripts/record-correction.mjs"), ...args], { cwd: dir, encoding: "utf8", env });
    record("no-mocks", "Do not mock the database in integration tests");
    expect(verifyIn(dir).output).not.toContain("no-mocks");
    expect(record("no-mocks").stdout).toContain("Second correction");
    expect(verifyIn(dir).output).toContain("no-mocks");
    record("--rule-written", "no-mocks");
    expect(verifyIn(dir).output).not.toContain("no-mocks");
  });
});
