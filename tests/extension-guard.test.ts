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
