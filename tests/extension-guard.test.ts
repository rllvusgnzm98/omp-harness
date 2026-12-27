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
