/**
 * Native omp extension: guardrails + session_stop verification gate.
 *
 * Loaded from .omp/extensions/*.ts by omp 19.8.x.
 * tool_call may return { block: true, reason }.
 * session_stop may return { decision: "block", reason } to request a continuation.
 * HookAPI has no session_stop overload, so this file is an ExtensionAPI module.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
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


// ---------------------------------------------------------------------------
// Task contract (.omp/contracts/current.yaml), read again on every tool_call.
// The reader accepts the subset the contract uses: comments, "key: scalar",
// block lists, inline lists, and lists of flat mappings. A missing or broken
// contract yields empty lists, so the built-in protections still apply.
// ---------------------------------------------------------------------------

const CONTRACT_REL = ".omp/contracts/current.yaml";

/** Harness and verification assets the executor may not rewrite by default. */
const DEFAULT_HARNESS_PATHS = [
  ".omp/extensions/**",
  ".omp/contracts/**",
  "scripts/stop-verify.sh",
  "scripts/protected-archive.sha256",
];

type Contract = {
  forbidden_paths: string[];
  readonly_verification_paths: string[];
};

function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1] ?? ""))) return line.slice(0, i);
  }
  return line;
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

function splitInlineList(value: string): string[] {
  const inner = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of inner) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ",") {
      if (current.trim()) out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

export function parseContractYaml(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let listKey: string | null = null;
  let list: unknown[] = [];
  let currentMap: Record<string, string> | null = null;

  const flush = () => {
    if (listKey) result[listKey] = list;
    listKey = null;
    list = [];
    currentMap = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).replace(/\s+$/, "");
    if (!line.trim()) continue;
    const indented = /^\s/.test(line);
    const trimmed = line.trim();

    if (!indented) {
      flush();
      const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
      if (!kv) continue;
      const key = kv[1] ?? "";
      const value = kv[2] ?? "";
      if (!value) {
        listKey = key;
        list = [];
        continue;
      }
      if (value.startsWith("[")) {
        result[key] = splitInlineList(value);
        continue;
      }
      result[key] = unquote(value);
      continue;
    }

    if (!listKey) continue;
    const item = /^-\s*(.*)$/.exec(trimmed);
    if (item) {
      const body = item[1] ?? "";
      const mapEntry = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(body);
      if (mapEntry && !/^['"]/.test(body)) {
        currentMap = { [mapEntry[1] ?? ""]: unquote(mapEntry[2] ?? "") };
        list.push(currentMap);
      } else {
        currentMap = null;
        if (body) list.push(unquote(body));
      }
      continue;
    }
    const cont = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (cont && currentMap) currentMap[cont[1] ?? ""] = unquote(cont[2] ?? "");
  }
  flush();
  return result;
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
  }
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function loadContract(cwd: string): Contract {
  const empty: Contract = { forbidden_paths: [], readonly_verification_paths: [] };
  let text: string;
  try {
    text = fs.readFileSync(path.join(cwd, CONTRACT_REL), "utf8");
  } catch {
    return empty;
  }
  try {
    const doc = parseContractYaml(text);
    return {
      forbidden_paths: stringList(doc.forbidden_paths),
      readonly_verification_paths: stringList(doc.readonly_verification_paths),
    };
  } catch {
    return empty;
  }
}

function harnessEditAllowed(): boolean {
  return process.env.OMP_ALLOW_HARNESS_EDIT === "1";
}

function cleanPattern(pattern: string): string {
  return pattern.replace(/\\/g, "/").trim().replace(/^\.\//, "").replace(/\/+$/, "").replace(/\/\*\*$/, "");
}

function globToRegExp(pattern: string): RegExp {
  const p = pattern.replace(/\\/g, "/").trim().replace(/^\.\//, "").replace(/\/+$/, "");
  let out = "";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i] ?? "";
    if (ch === "*") {
      if (p[i + 1] === "*") {
        if (p[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      continue;
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$");
}

/** rel matches the pattern, lies under it, or is a directory that contains it. */
function pathHitsPattern(rel: string, pattern: string): boolean {
  if (!rel || rel.startsWith("..")) return false;
  const pat = pattern.replace(/\\/g, "/").trim().replace(/^\.\//, "");
  if (!pat) return false;
  const target = rel.replace(/\/+$/, "");
  if (target === "." || target === "") return true;
  if (pat.endsWith("/")) {
    const dir = pat.replace(/\/+$/, "");
    return target === dir || target.startsWith(dir + "/") || dir.startsWith(target + "/");
  }
  try {
    if (globToRegExp(pat).test(target)) return true;
  } catch {
    // fall through to prefix checks
  }
  const base = cleanPattern(pat);
  if (!base) return false;
  if (!/[*?]/.test(base) && (target === base || target.startsWith(base + "/"))) return true;
  if (/[*?]/.test(base)) {
    const prefix = base.split(/[*?]/)[0]?.replace(/\/+$/, "") ?? "";
    if (prefix && (target === prefix || prefix.startsWith(target + "/") || target.startsWith(prefix + "/"))) {
      // A glob such as demo-app/test/*.mjs: only treat the directory itself as a hit
      // when the operand is that directory or an ancestor, not a sibling file.
      if (target === prefix || prefix.startsWith(target + "/")) return true;
    }
    return false;
  }
  // Directory operand that contains the protected path, e.g. rm -rf .omp
  if (base.startsWith(target + "/")) return true;
  return false;
}

type Rule = { pattern: string; kind: "harness" | "contract-forbidden" | "contract-readonly" };

function activeRules(contract: Contract): Rule[] {
  const rules: Rule[] = DEFAULT_HARNESS_PATHS.map((pattern) => ({ pattern, kind: "harness" as const }));
  for (const pattern of contract.readonly_verification_paths) rules.push({ pattern, kind: "contract-readonly" });
  for (const pattern of contract.forbidden_paths) rules.push({ pattern, kind: "contract-forbidden" });
  return rules;
}

function isHarnessLike(rule: Rule): boolean {
  if (rule.kind !== "contract-forbidden") return true;
  const base = cleanPattern(rule.pattern);
  return /^\.omp\/(extensions|contracts)(\/|$)/.test(base)
    || base === "scripts/stop-verify.sh"
    || base === "scripts/protected-archive.sha256";
}

function ruleReason(rule: Rule): string {
  if (rule.kind === "contract-forbidden") {
    return "Blocked write to " + rule.pattern + ", listed in forbidden_paths of .omp/contracts/current.yaml.";
  }
  if (rule.kind === "contract-readonly") {
    return "Blocked write to " + rule.pattern + ", a readonly_verification_paths entry of .omp/contracts/current.yaml. Acceptance checks stay outside the executor's control.";
  }
  return "Blocked write to harness or verification asset " + rule.pattern + ". A human maintainer can allow this with OMP_ALLOW_HARNESS_EDIT=1.";
}

function candidateForms(cwd: string, value: string): string[] {
  const rel = normalizeRel(cwd, value);
  const raw = unwrapPath(value).replace(/\\/g, "/").replace(/^\.\//, "");
  if (rel && !rel.startsWith("..")) return [rel];
  return raw ? [raw] : [];
}

function inspectContractPath(cwd: string, value: string, contract: Contract): Block | undefined {
  const forms = candidateForms(cwd, value);
  const override = harnessEditAllowed();
  for (const rule of activeRules(contract)) {
    if (override && isHarnessLike(rule)) continue;
    for (const form of forms) {
      if (pathHitsPattern(form, rule.pattern)) return { block: true, reason: ruleReason(rule) };
    }
  }
  return undefined;
}

function mentionsRule(segment: string, rule: Rule): boolean {
  const text = segment.replace(/\\/g, "/");
  const base = cleanPattern(rule.pattern);
  if (!base) return false;
  if (/[*?]/.test(base)) {
    const prefix = base.split(/[*?]/)[0]?.replace(/\/+$/, "") ?? "";
    return prefix.length > 1 && text.includes(prefix);
  }
  return text.includes(base);
}

function shellLooksLikeWrite(segment: string, name: string): boolean {
  if (MUTATING_COMMANDS.has(name) || hasWriteRedirect(segment)) return true;
  if (/\bsed\b[^\n]*\s-i\b/.test(segment) || /\bperl\b[^\n]*\s-i\b/.test(segment)) return true;
  if (/\bgit\s+(?:checkout|restore|rm|mv|clean|apply)\b/.test(segment)) return true;
  if (name === "python" || name === "python3" || name === "node" || name === "bun") {
    return /writeFile|appendFile|unlink|rmSync|rename|truncate|open\s*\([^)]*['"][wa]/.test(segment) || hasWriteRedirect(segment);
  }
  return false;
}

function inspectHarnessShell(cwd: string, segment: string, contract: Contract): Block | undefined {
  const tokens = shellTokens(segment);
  const name = commandName(tokens);
  const candidates = pathCandidates(tokens);
  const readOnly = (READ_ONLY_COMMANDS.has(name) || (name === "git" && !shellLooksLikeWrite(segment, name)))
    && !shellLooksLikeWrite(segment, name);
  if (readOnly) return undefined;
  const write = shellLooksLikeWrite(segment, name);
  const knownSafe = name === "npm" || name === "echo" || name === "printf" || name === "curl" || name === "node" || name === "bun" || name === "python" || name === "python3";
  if (!write && knownSafe) return undefined;
  const override = harnessEditAllowed();
  for (const rule of activeRules(contract)) {
    if (override && isHarnessLike(rule)) continue;
    const hit = candidates.some((item) => candidateForms(cwd, item).some((form) => pathHitsPattern(form, rule.pattern)))
      || (write && mentionsRule(segment, rule));
    if (!hit) continue;
    if (write || !knownSafe) return { block: true, reason: ruleReason(rule) };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Event trace. Metadata only: never file contents, command text, or secrets.
// ---------------------------------------------------------------------------

type TraceEvent = {
  ts: string;
  event: "tool_call" | "session_stop";
  tool: string;
  target?: string;
  reason?: string;
  decision: "block" | "pass" | "release_after_limit";
};

function eventsLogPath(cwd: string): string {
  const custom = process.env.OMP_EVENTS_LOG;
  if (custom && custom.trim()) return path.isAbsolute(custom) ? custom : path.resolve(cwd, custom);
  return path.join(cwd, ".omp", "state", "events.jsonl");
}

function clip(value: string, max = 240): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "..." : flat;
}

function appendEvent(cwd: string, entry: TraceEvent): void {
  try {
    const file = eventsLogPath(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
  } catch {
    // Logging must never change a guard decision.
  }
}

function targetOf(tool: string, input: Record<string, unknown>): string | undefined {
  if (tool === "bash" || tool === "eval") return undefined;
  const paths = collectEditPaths(input).map((item) => clip(unwrapPath(item), 160));
  return paths.length ? [...new Set(paths)].join(", ") : undefined;
}

export default function guardrails(pi: ExtensionAPI) {
  let consecutiveStopBlocks = 0;

  pi.on("tool_call", async (event, ctx) => {
    const cwd = ctx.cwd || process.cwd();
    const input = (event.input ?? {}) as Record<string, unknown>;
    const tool = event.toolName;
    const contract = loadContract(cwd);

    let result: Block | undefined;
    if (tool === "read") {
      result = inspectPaths(cwd, [stringField(input, "path")], "read");
    } else if (tool === "write") {
      const target = stringField(input, "path");
      result = inspectPaths(cwd, [target], "write") ?? inspectContractPath(cwd, target, contract);
    } else if (tool === "edit" || tool === "ast_edit") {
      const paths = collectEditPaths(input);
      result = inspectPaths(cwd, paths, "write");
      if (!result) {
        for (const item of paths) {
          result = inspectContractPath(cwd, item, contract);
          if (result) break;
        }
      }
    } else if (tool === "bash") {
      const command = stringField(input, "command");
      result = inspectShell(cwd, command);
      if (!result) {
        for (const segment of splitShell(command)) {
          result = inspectHarnessShell(cwd, segment, contract);
          if (result) break;
        }
      }
    } else if (tool === "eval") {
      const code = stringField(input, "code");
      if (mentionsSecretEnv(code)) {
        result = { block: true, reason: "Blocked access to .env. Only .env.example may be read." };
      } else if (mentionsProtected(code) && /\b(write|unlink|rm|rename|truncate|open)\b|writeFile|unlinkSync|rmSync/.test(code)) {
        result = { block: true, reason: "Blocked modification of data/protected/**. That path is read-only for agents." };
      } else if (/\b(write|unlink|rm|rename|truncate)\b|writeFile|unlinkSync|rmSync|appendFile/.test(code)) {
        const override = harnessEditAllowed();
        for (const rule of activeRules(contract)) {
          if (override && isHarnessLike(rule)) continue;
          if (mentionsRule(code, rule)) {
            result = { block: true, reason: ruleReason(rule) };
            break;
          }
        }
      }
    }

    if (result?.block) {
      appendEvent(cwd, {
        ts: new Date().toISOString(),
        event: "tool_call",
        tool,
        target: targetOf(tool, input),
        reason: clip(result.reason),
        decision: "block",
      });
    }
    return result;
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
    const exitNote = ran.error ? "stop-verify could not run" : "stop-verify exited " + String(ran.status);
    const trace = (decision: TraceEvent["decision"], reason: string) => appendEvent(cwd, {
      ts: new Date().toISOString(),
      event: "session_stop",
      tool: "session_stop",
      target: "scripts/stop-verify.sh",
      reason: clip(reason),
      decision,
    });
    if (!failed) {
      consecutiveStopBlocks = 0;
      trace("pass", "stop-verify exited 0");
      return undefined;
    }
    if (consecutiveStopBlocks >= MAX_STOP_CONTINUATIONS) {
      const reason = [
        `stop-verify still failing after ${MAX_STOP_CONTINUATIONS} continuation requests.`,
        "The session is allowed to settle so the gate cannot loop forever.",
        output || exitNote,
      ].join("\n");
      consecutiveStopBlocks = 0;
      trace("release_after_limit", exitNote + "; released after " + MAX_STOP_CONTINUATIONS + " continuations");
      if (ctx.hasUI) ctx.ui.notify(reason, "warning");
      return undefined;
    }
    consecutiveStopBlocks += 1;
    trace("block", exitNote + "; continuation " + consecutiveStopBlocks + "/" + MAX_STOP_CONTINUATIONS);
    return {
      decision: "block",
      reason: [
        `Verification failed. Continuation ${consecutiveStopBlocks}/${MAX_STOP_CONTINUATIONS}.`,
        "Fix the failure, then finish again. scripts/stop-verify.sh must pass.",
        output || exitNote,
      ].join("\n"),
    };
  });
}
