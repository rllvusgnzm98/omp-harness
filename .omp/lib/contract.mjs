// Shared, dependency-free helpers for the task contract, task state, and workspace fingerprint.
// Imported by .omp/extensions/guardrails.ts and by scripts/*.mjs.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const CONTRACT_REL = ".omp/contracts/current.yaml";
export const TASK_STATE_REL = ".omp/state/task-state.json";
export const VERIFIER_REPORT_REL = ".omp/state/verifier-report.json";
export const CORRECTIONS_REL = ".omp/state/corrections.json";
export const APPROVALS_REL = ".omp/state/approvals.jsonl";

/** Harness and verification assets. Read-only for the agent, and a PR that changes them needs a human label in CI. */
export const HARNESS_PATHS = [
  ".omp/extensions/**",
  ".omp/contracts/**",
  ".omp/lib/**",
  "scripts/stop-verify.sh",
  "scripts/verify-contract.mjs",
  "scripts/approve.sh",
  "scripts/check-harness-change.mjs",
  "scripts/protected-archive.sha256",
  ".github/workflows/**",
  ".github/CODEOWNERS",
];

function stripComment(line) {
  let quote = null;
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

function unquote(value) {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

function splitInlineList(value) {
  const inner = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  const out = [];
  let current = "";
  let quote = null;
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

/** Reads the YAML subset the contract uses: comments, scalars, block lists, inline lists, lists of flat mappings. */
export function parseContractYaml(text) {
  const result = {};
  let listKey = null;
  let list = [];
  let currentMap = null;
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
      result[key] = value.startsWith("[") ? splitInlineList(value) : unquote(value);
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

export function stringList(value) {
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
  }
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

/** Returns the parsed contract, or null when it is missing or unreadable. */
export function readContract(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, CONTRACT_REL), "utf8");
  } catch {
    return null;
  }
  try {
    return parseContractYaml(text);
  } catch {
    return null;
  }
}

export function acceptanceChecks(doc) {
  const raw = Array.isArray(doc?.acceptance_checks) ? doc.acceptance_checks : [];
  return raw
    .filter((item) => item !== undefined && item !== null && item !== "")
    .map((item, index) => ({
      id: (item && typeof item === "object" && item.id) || `check-${index + 1}`,
      // null marks a malformed entry; the gate reports it as a failure instead of skipping it.
      command: item && typeof item === "object" && typeof item.command === "string" && item.command.trim() ? item.command : null,
      expect: item.expect || "exit 0",
      when: item.when || "stop",
      timeout_sec: Number(item.timeout_sec) > 0 ? Number(item.timeout_sec) : 120,
    }));
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function readTaskState(root) {
  return readJson(path.join(root, TASK_STATE_REL), null);
}

/** A bug task has a usable reproduction when it recorded a command and a non-zero observed exit code. */
export function hasFailingReproduction(state) {
  const repro = state?.reproduction;
  return !!repro && typeof repro.command === "string" && repro.command.trim() !== ""
    && Number.isInteger(repro.observed_exit) && repro.observed_exit !== 0;
}

export function globToRegExp(pattern) {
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

/** True when a repository-relative file path matches a glob or lies under a plain directory pattern. */
export function fileMatches(file, pattern) {
  const target = file.replace(/\\/g, "/").replace(/^\.\//, "");
  const pat = pattern.replace(/\\/g, "/").trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (!pat) return false;
  if (globToRegExp(pat).test(target)) return true;
  if (!/[*?]/.test(pat)) return target === pat || target.startsWith(pat + "/");
  return false;
}

function git(root, args) {
  const ran = spawnSync("git", args, { cwd: root, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
  return ran.status === 0 ? ran.stdout : null;
}

export function headSha(root) {
  const out = git(root, ["rev-parse", "HEAD"]);
  return out ? out.toString("utf8").trim() : null;
}

const STATE_EXCLUDE = ":(exclude).omp/state";

/**
 * Fingerprint of HEAD plus every tracked and untracked change outside .omp/state.
 * Evidence files written for one fingerprint go stale as soon as the code changes.
 */
export function workspaceFingerprint(root) {
  const hash = createHash("sha256");
  hash.update(headSha(root) ?? "no-head");
  hash.update("\0");
  hash.update(git(root, ["diff", "HEAD", "--binary", "--", ".", STATE_EXCLUDE]) ?? Buffer.alloc(0));
  const untracked = (git(root, ["ls-files", "-o", "--exclude-standard", "-z", "--", ".", STATE_EXCLUDE]) ?? Buffer.alloc(0))
    .toString("utf8").split("\0").filter(Boolean).sort();
  for (const file of untracked) {
    hash.update("\0" + file + "\0");
    try {
      hash.update(fs.readFileSync(path.join(root, file)));
    } catch {
      hash.update("unreadable");
    }
  }
  return hash.digest("hex");
}

/** Files changed against the merge base with the base ref, plus untracked files. */
export function changedFiles(root, baseRef) {
  const files = new Set();
  let base = null;
  for (const ref of [baseRef, "origin/HEAD", "origin/main", "origin/master"].filter(Boolean)) {
    const out = git(root, ["merge-base", "HEAD", ref]);
    if (out) {
      base = out.toString("utf8").trim();
      break;
    }
  }
  const diff = git(root, ["diff", "--name-only", base ?? "HEAD"]);
  for (const line of (diff ?? Buffer.alloc(0)).toString("utf8").split("\n")) if (line.trim()) files.add(line.trim());
  const untracked = git(root, ["ls-files", "-o", "--exclude-standard"]);
  for (const line of (untracked ?? Buffer.alloc(0)).toString("utf8").split("\n")) if (line.trim()) files.add(line.trim());
  return [...files].filter((file) => !file.startsWith(".omp/state/"));
}

/** Approval lines are written by scripts/approve.sh outside the agent. One line binds one action to one commit. */
export function findApproval(root, action, sha) {
  if (!sha) return null;
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, APPROVALS_REL), "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n").reverse()) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.action === action && entry.sha === sha) return entry;
    } catch {
      // ignore malformed lines
    }
  }
  return null;
}
