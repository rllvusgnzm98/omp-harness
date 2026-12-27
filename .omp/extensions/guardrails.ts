/**
 * Native omp extension: guardrails + session_stop verification gate.
 *
 * Loaded from .omp/extensions/*.ts by omp 19.8.x.
 * tool_call may return { block: true, reason }.
 * session_stop may return { decision: "block", reason } to request a continuation.
 * HookAPI has no session_stop overload, so this file is an ExtensionAPI module.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const MAX_STOP_CONTINUATIONS = 3;

const READ_ONLY_COMMANDS = new Set([
  "cat", "less", "more", "head", "tail", "stat", "ls", "sha256sum", "shasum",
  "wc", "file", "grep", "egrep", "fgrep", "rg", "cmp", "diff", "md5sum",
  "readlink", "realpath", "basename", "dirname", "test", "[",
]);

const MUTATING_COMMANDS = new Set([
  "rm", "mv", "cp", "tee", "truncate", "shred", "install", "dd", "touch",
  "chmod", "chown", "ln", "unlink", "rsync", "sponge",
]);

type Block = { block: true; reason: string };

function basenameOf(value: string): string {
  const cleaned = value.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] ?? cleaned;
}

function unwrapPath(value: string): string {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, "");
  const hashline = /^\[(?:([^\]]+)#[0-9A-Fa-f]{4}|([^#\]]+))\]$/.exec(trimmed);
  return hashline ? (hashline[1] ?? hashline[2] ?? trimmed) : trimmed;
}

function normalizeRel(cwd: string, value: string): string {
  const raw = unwrapPath(value).replace(/\\/g, "/");
  if (!raw) return "";
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwd, raw);
  const rel = path.relative(cwd, abs).replace(/\\/g, "/");
  return rel;
}

function isEnvExample(value: string): boolean {
  return basenameOf(unwrapPath(value)) === ".env.example";
}

function isSecretEnvPath(value: string): boolean {
  const base = basenameOf(unwrapPath(value));
  if (base === ".env.example") return false;
  return base === ".env" || base.startsWith(".env.");
}

function isProtectedPath(cwd: string, value: string): boolean {
  const rel = normalizeRel(cwd, value);
  if (!rel || rel.startsWith("..")) {
    const raw = unwrapPath(value).replace(/\\/g, "/");
    return /(^|\/)data\/protected(\/|$)/.test(raw);
  }
  return rel === "data/protected" || rel.startsWith("data/protected/");
}

function collectEditPaths(input: Record<string, unknown>): string[] {
  const found: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim()) found.push(value);
  };
  push(input.path);
  push(input.rename);
  if (Array.isArray(input.paths)) {
    for (const item of input.paths) push(item);
  }
  if (Array.isArray(input.edits)) {
    for (const item of input.edits) {
      if (item && typeof item === "object") {
        const edit = item as Record<string, unknown>;
        push(edit.path);
        push(edit.rename);
      }
    }
  }
  const text = typeof input.input === "string" ? input.input : "";
  if (text) {
    for (const line of text.split(/\r?\n/)) {
      const patch = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s+(.+?)\s*$/.exec(line);
      if (patch) push(patch[1]);
      const hash = /^\[(.+)\]\s*$/.exec(line.trim());
      if (hash) push(hash[1]);
      const sloppy = /^@@:open\s+(.+?)\s*$/.exec(line.trim());
      if (sloppy) push(sloppy[1]);
      const mv = /^MV\s+(.+?)\s*$/.exec(line.trim());
      if (mv) push(mv[1]);
    }
  }
  return found;
}

function shellTokens(command: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(command))) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}

function splitShell(command: string): string[] {
  return command.split(/(?:&&|\|\||;|\n|\|)/).map((part) => part.trim()).filter(Boolean);
}

function commandName(tokens: string[]): string {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? "")) i++;
  const name = tokens[i] ?? "";
  return basenameOf(name);
}

function pathCandidates(tokens: string[]): string[] {
  const out: string[] = [];
  for (const token of tokens) {
    const stripped = token.replace(/^[0-9]*[<>]+/, "").replace(/^>+/, "");
    if (!stripped || stripped.startsWith("-")) continue;
    out.push(stripped);
  }
  return out;
}

function mentionsSecretEnv(text: string): boolean {
  const re = /(^|[^A-Za-z0-9_.-])(\.env(?:\.[A-Za-z0-9_-]+)?)(?=$|[^A-Za-z0-9_.-])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match[2] !== ".env.example") return true;
  }
  return false;
}

function mentionsProtected(text: string): boolean {
  return /(^|[^A-Za-z0-9_./-])(?:\.\/)?data\/protected(?:\/|$|[^A-Za-z0-9_./-])/.test(text.replace(/\\/g, "/"))
    || /(?:^|[\s'"=])(?:[^\s'"]*\/)?data\/protected(?:\/[^\s'"]*)?/.test(text.replace(/\\/g, "/"));
}

function hasWriteRedirect(segment: string): boolean {
  return /(^|[^<])>{1,2}/.test(segment);
}

function gitArgs(tokens: string[]): string[] | null {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? "")) i++;
  if (basenameOf(tokens[i] ?? "") !== "git") return null;
  i++;
  const args: string[] = [];
  while (i < tokens.length) {
    const token = tokens[i] ?? "";
    if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree") {
      i += 2;
      continue;
    }
    if (token.startsWith("-")) {
      i++;
      continue;
    }
    args.push(token);
    i++;
    while (i < tokens.length) {
      args.push(tokens[i] ?? "");
      i++;
    }
    break;
  }
  return args;
}

function inspectGit(tokens: string[]): Block | undefined {
  const args = gitArgs(tokens);
  if (!args || args.length === 0) return undefined;
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "push") {
    const forced = rest.some((arg) =>
      arg === "--force" || arg === "-f" || arg === "--force-with-lease" || arg.startsWith("--force-with-lease=") || arg.startsWith("+"),
    );
    if (forced) {
      return { block: true, reason: "Blocked git push --force. Force-pushing rewrites remote history and is not allowed." };
    }
    return { block: true, reason: "Blocked git push. Pushing to a remote needs an explicit user request and is not allowed from this harness." };
  }
  if (sub === "reset" && rest.includes("--hard")) {
    return { block: true, reason: "Blocked git reset --hard. This discards local changes and is not allowed." };
  }
  return undefined;
}

function inspectShellSegment(cwd: string, segment: string): Block | undefined {
  const tokens = shellTokens(segment);
  const gitBlock = inspectGit(tokens);
  if (gitBlock) return gitBlock;

  const name = commandName(tokens);
  const candidates = pathCandidates(tokens);
  const secret = candidates.some((item) => isSecretEnvPath(item)) || mentionsSecretEnv(segment);
  if (secret) {
    return { block: true, reason: "Blocked access to .env. Only .env.example may be read." };
  }

  const protectedHit = candidates.some((item) => isProtectedPath(cwd, item)) || mentionsProtected(segment);
  if (!protectedHit) return undefined;

  const mutating = MUTATING_COMMANDS.has(name)
    || hasWriteRedirect(segment)
    || /\bsed\b[^\n]*\s-i\b/.test(segment)
    || /\bperl\b[^\n]*\s-i\b/.test(segment)
    || name === "python" || name === "python3" || name === "node" || name === "bun";
  if (mutating) {
    return { block: true, reason: "Blocked modification of data/protected/**. That path is read-only for agents." };
  }
  if (READ_ONLY_COMMANDS.has(name) || name === "git") return undefined;
  // Unknown command that names a protected path: fail closed unless it is clearly read-only.
  return { block: true, reason: "Blocked a command that touches data/protected/** and is not a known read-only command." };
}

function inspectShell(cwd: string, command: string): Block | undefined {
  for (const segment of splitShell(command)) {
    const blocked = inspectShellSegment(cwd, segment);
    if (blocked) return blocked;
  }
  return undefined;
}

function inspectPaths(cwd: string, paths: string[], mode: "read" | "write"): Block | undefined {
  for (const item of paths) {
    if (isSecretEnvPath(item)) {
      return { block: true, reason: "Blocked access to .env. Only .env.example may be read." };
    }
    if (mode === "write" && isProtectedPath(cwd, item)) {
      return { block: true, reason: "Blocked modification of data/protected/**. That path is read-only for agents." };
    }
  }
  return undefined;
}

function stringField(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

export default function guardrails(pi: ExtensionAPI) {
  let consecutiveStopBlocks = 0;

  pi.on("tool_call", async (event, ctx) => {
    const cwd = ctx.cwd || process.cwd();
    const input = (event.input ?? {}) as Record<string, unknown>;
    const tool = event.toolName;

    if (tool === "read") {
      return inspectPaths(cwd, [stringField(input, "path")], "read");
    }
    if (tool === "write") {
      return inspectPaths(cwd, [stringField(input, "path")], "write");
    }
    if (tool === "edit" || tool === "ast_edit") {
      return inspectPaths(cwd, collectEditPaths(input), "write");
    }
    if (tool === "bash") {
      return inspectShell(cwd, stringField(input, "command"));
    }
    if (tool === "eval") {
      const code = stringField(input, "code");
      if (mentionsSecretEnv(code)) {
        return { block: true, reason: "Blocked access to .env. Only .env.example may be read." };
      }
      if (mentionsProtected(code) && /\b(write|unlink|rm|rename|truncate|open)\b|writeFile|unlinkSync|rmSync/.test(code)) {
        return { block: true, reason: "Blocked modification of data/protected/**. That path is read-only for agents." };
      }
    }
    return undefined;
  });

  pi.on("session_stop", async (_event, ctx) => {
    const cwd = ctx.cwd || process.cwd();
    const script = path.join(cwd, "scripts", "stop-verify.sh");
    const ran = spawnSync("bash", [script], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
    });
    const output = `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim();
    const failed = ran.status !== 0 || ran.error;
    if (!failed) {
      consecutiveStopBlocks = 0;
      return undefined;
    }
    if (consecutiveStopBlocks >= MAX_STOP_CONTINUATIONS) {
      const reason = [
        `stop-verify still failing after ${MAX_STOP_CONTINUATIONS} continuation requests.`,
        "The session is allowed to settle so the gate cannot loop forever.",
        output || `stop-verify exited ${ran.status ?? "with an error"}`,
      ].join("\n");
      consecutiveStopBlocks = 0;
      if (ctx.hasUI) ctx.ui.notify(reason, "warning");
      return undefined;
    }
    consecutiveStopBlocks += 1;
    return {
      decision: "block",
      reason: [
        `Verification failed. Continuation ${consecutiveStopBlocks}/${MAX_STOP_CONTINUATIONS}.`,
        "Fix the failure, then finish again. scripts/stop-verify.sh must pass.",
        output || `stop-verify exited ${ran.status ?? "with an error"}`,
      ].join("\n"),
    };
  });
}
