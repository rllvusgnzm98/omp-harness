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
import {
  APPROVALS_REL, HARNESS_PATHS, findApproval, hasFailingReproduction, headSha, parseContractYaml, readTaskState, stringList,
} from "../lib/contract.mjs";

export { parseContractYaml };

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

function revParse(cwd: string, ref: string): string | null {
  const ran = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref + "^{commit}"], { cwd, encoding: "utf8" });
  return ran.status === 0 ? ran.stdout.trim() : null;
}

function withoutRedirects(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const redirect = /^[0-9]*(?:>>?|<|&>)(&?[0-9-]*)$/.exec(arg);
    if (redirect) {
      if (!redirect[1]) i++; // bare operator: the next token is its target
      continue;
    }
    if (/^[0-9]*(?:>>?|<|&>)/.test(arg)) continue; // operator with its target attached, e.g. 2>&1 or >log
    out.push(arg);
  }
  return out;
}

// A fork PR names a branch that may exist only as a remote-tracking ref.
function resolvesToSha(cwd: string, ref: string, sha: string | null): boolean {
  if (revParse(cwd, ref) === sha) return true;
  const ran = spawnSync("git", ["for-each-ref", "--format=%(objectname)", "refs/remotes/*/" + ref], { cwd, encoding: "utf8" });
  return ran.status === 0 && ran.stdout.split("\n").some((line) => line.trim() !== "" && line.trim() === sha);
}

function outboundDecision(cwd: string, action: string, label: string, published: string[] = []): Block | "approved" {
  const sha = headSha(cwd);
  const stray = published.find((ref) => !resolvesToSha(cwd, ref, sha));
  if (stray !== undefined) {
    return { block: true, reason: "Blocked " + label + ". It would publish " + stray + ", which is not the approved HEAD " + (sha ?? "(unknown)") + ". Check out the commit you want to ship and get it approved." };
  }
  if (sha && findApproval(cwd, action, sha)) return "approved";
  return {
    block: true,
    reason: "Blocked " + label + ". It needs a human approval bound to HEAD " + (sha ?? "(unknown)")
      + ": the user runs `scripts/approve.sh " + action + "` outside the agent, then you retry.",
  };
}

function inspectGit(cwd: string, tokens: string[]): Block | "approved" | undefined {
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
    if (rest.some((arg) => arg === "--delete" || arg === "-d" || arg === "--mirror" || arg === "--all" || arg.startsWith(":"))) {
      return { block: true, reason: "Blocked git push that deletes or mirrors remote refs." };
    }
    if (rest.some((arg) => arg === "--tags" || arg === "--follow-tags")) {
      return { block: true, reason: "Blocked git push of tags. Approvals cover one commit, not tags." };
    }
    // Every refspec source after the remote must resolve to the approved HEAD.
    const positional = withoutRedirects(rest).filter((arg) => !arg.startsWith("-"));
    const sources = positional.slice(1).map((spec) => spec.split(":")[0] || "HEAD");
    return outboundDecision(cwd, "push", "git push", sources);
  }
  if (sub === "reset" && rest.includes("--hard")) {
    return { block: true, reason: "Blocked git reset --hard. This discards local changes and is not allowed." };
  }
  return undefined;
}

function inspectGh(cwd: string, tokens: string[]): Block | "approved" | undefined {
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? "")) i++;
  if (basenameOf(tokens[i] ?? "") !== "gh") return undefined;
  const args = tokens.slice(i + 1).filter((arg) => !arg.startsWith("-"));
  const all = tokens.slice(i + 1);
  if (args[0] !== "pr") return undefined;
  const optionValues = (name: string) => {
    const values: (string | undefined)[] = [];
    all.forEach((arg, at) => {
      if (arg === name) values.push(all[at + 1]);
      else if (arg.startsWith(name + "=")) values.push(arg.slice(name.length + 1));
    });
    return values;
  };
  const optionValue = (name: string) => optionValues(name).at(-1);
  if (args[1] === "merge") {
    if (all.includes("--auto")) return { block: true, reason: "Blocked gh pr merge --auto. Auto-merge stays off." };
    // --match-head-commit makes GitHub refuse the merge if the PR head is not the approved commit.
    // Every occurrence must match, so the guard and gh cannot disagree about which value wins.
    const matches = optionValues("--match-head-commit");
    const sha = headSha(cwd);
    if (matches.length === 0 || !sha || matches.some((value) => value !== sha)) {
      return { block: true, reason: "Blocked gh pr merge. Pass --match-head-commit " + (sha ?? "<HEAD>") + " so only the approved commit can be merged." };
    }
    return outboundDecision(cwd, "merge", "gh pr merge");
  }
  if (args[1] === "create") {
    const head = optionValue("--head") ?? optionValue("-H");
    return outboundDecision(cwd, "pr", "gh pr create", head ? [head.includes(":") ? head.split(":").pop()! : head] : []);
  }
  return undefined;
}

function inspectShellSegment(cwd: string, segment: string): Block | undefined {
  const tokens = shellTokens(segment);
  if (tokens.some((token) => basenameOf(token) === "approve.sh")) {
    return { block: true, reason: "Blocked scripts/approve.sh. Approvals are recorded by a human outside the agent." };
  }
  const outbound = inspectGit(cwd, tokens) ?? inspectGh(cwd, tokens);
  if (outbound && outbound !== "approved") return outbound;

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
const STOP_GATE_STATE_REL = ".omp/state/stop-gate.json";

/** Harness and verification assets the executor may not rewrite by default. */
const DEFAULT_HARNESS_PATHS: string[] = HARNESS_PATHS;

type Contract = {
  forbidden_paths: string[];
  readonly_verification_paths: string[];
  source_paths: string[];
};

function loadContract(cwd: string): Contract {
  const empty: Contract = { forbidden_paths: [], readonly_verification_paths: [], source_paths: [] };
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
      source_paths: stringList(doc.source_paths),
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

type Rule = { pattern: string; kind: "harness" | "contract-forbidden" | "contract-readonly" | "approval" | "stage" };

/** Bug tasks may not touch source_paths until task-state records a failing reproduction. */
function stageGateActive(cwd: string): boolean {
  const state = readTaskState(cwd);
  return state?.kind === "bug" && !hasFailingReproduction(state);
}

function activeRules(contract: Contract, cwd?: string): Rule[] {
  const rules: Rule[] = DEFAULT_HARNESS_PATHS.map((pattern) => ({ pattern, kind: "harness" as const }));
  rules.push({ pattern: APPROVALS_REL, kind: "approval" });
  if (cwd && contract.source_paths.length && stageGateActive(cwd)) {
    for (const pattern of contract.source_paths) rules.push({ pattern, kind: "stage" });
  }
  for (const pattern of contract.readonly_verification_paths) rules.push({ pattern, kind: "contract-readonly" });
  for (const pattern of contract.forbidden_paths) rules.push({ pattern, kind: "contract-forbidden" });
  return rules;
}

function isHarnessLike(rule: Rule): boolean {
  if (rule.kind === "approval" || rule.kind === "stage") return false;
  if (rule.kind !== "contract-forbidden") return true;
  const base = cleanPattern(rule.pattern);
  return /^\.omp\/(extensions|contracts)(\/|$)/.test(base)
    || base === "scripts/stop-verify.sh"
    || base === "scripts/protected-archive.sha256";
}

function ruleReason(rule: Rule): string {
  if (rule.kind === "approval") {
    return "Blocked write to " + rule.pattern + ". Approvals are recorded by a human with scripts/approve.sh, outside the agent.";
  }
  if (rule.kind === "stage") {
    return "Blocked write to " + rule.pattern + " (source_paths). This is a bug task and .omp/state/task-state.json has no reproduction with a command and a non-zero observed_exit. Reproduce the failure first.";
  }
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
  for (const rule of activeRules(contract, cwd)) {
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
  for (const rule of activeRules(contract, cwd)) {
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

type StopGateState = { session_id: string; consecutive_blocks: number };

function stopGatePath(cwd: string): string {
  const custom = process.env.OMP_STOP_GATE_STATE;
  if (custom && custom.trim()) return path.isAbsolute(custom) ? custom : path.resolve(cwd, custom);
  return path.join(cwd, STOP_GATE_STATE_REL);
}

/** The continuation count survives an omp restart or resume of the same session. */
function readStopBlocks(cwd: string, sessionId: string): number {
  try {
    const saved = JSON.parse(fs.readFileSync(stopGatePath(cwd), "utf8")) as StopGateState;
    return saved.session_id === sessionId && Number.isInteger(saved.consecutive_blocks) ? saved.consecutive_blocks : 0;
  } catch {
    return 0;
  }
}

function writeStopBlocks(cwd: string, sessionId: string, count: number): void {
  try {
    const file = stopGatePath(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ session_id: sessionId, consecutive_blocks: count }) + "\n", "utf8");
  } catch {
    // The in-memory count still applies.
  }
}

function stopTimeoutMs(): number {
  const sec = Number(process.env.OMP_STOP_VERIFY_TIMEOUT_SEC);
  return (Number.isFinite(sec) && sec > 0 ? sec : 900) * 1000;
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
        for (const rule of activeRules(contract, cwd)) {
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

  pi.on("session_stop", async (event, ctx) => {
    const cwd = ctx.cwd || process.cwd();
    const sessionId = String((event as { session_id?: unknown })?.session_id ?? "default");
    consecutiveStopBlocks = Math.max(consecutiveStopBlocks, readStopBlocks(cwd, sessionId));
    const script = path.join(cwd, "scripts", "stop-verify.sh");
    const timeout = stopTimeoutMs();
    const ran = spawnSync("bash", [script], {
      cwd,
      encoding: "utf8",
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, OMP_PROJECT_DIR: cwd },
    });
    const output = `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim().split("\n").slice(-60).join("\n");
    const timedOut = (ran.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
    const failed = ran.status !== 0 || ran.error;
    const exitNote = timedOut
      ? "stop-verify timed out after " + timeout / 1000 + "s"
      : ran.error ? "stop-verify could not run" : "stop-verify exited " + String(ran.status);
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
      writeStopBlocks(cwd, sessionId, 0);
      trace("pass", "stop-verify exited 0");
      return undefined;
    }
    if (consecutiveStopBlocks >= MAX_STOP_CONTINUATIONS) {
      const reason = [
        `stop-verify still failing after ${MAX_STOP_CONTINUATIONS} continuation requests.`,
        "The session is allowed to settle so the gate cannot loop forever. Report this run as blocked, not finished.",
        output || exitNote,
      ].join("\n");
      consecutiveStopBlocks = 0;
      writeStopBlocks(cwd, sessionId, 0);
      trace("release_after_limit", exitNote + "; released after " + MAX_STOP_CONTINUATIONS + " continuations");
      if (ctx.hasUI) ctx.ui.notify(reason, "warning");
      return undefined;
    }
    consecutiveStopBlocks += 1;
    writeStopBlocks(cwd, sessionId, consecutiveStopBlocks);
    trace("block", exitNote + "; continuation " + consecutiveStopBlocks + "/" + MAX_STOP_CONTINUATIONS);
    return {
      decision: "block",
      reason: [
        `Verification failed. Continuation ${consecutiveStopBlocks}/${MAX_STOP_CONTINUATIONS}.`,
        "Fix the failure, then finish again. scripts/stop-verify.sh must pass. Details: .omp/state/verify-report.json.",
        "If it still fails after the limit, report the run as blocked, not finished.",
        output || exitNote,
      ].join("\n"),
    };
  });
}
