#!/usr/bin/env node
// Runs the active contract's acceptance checks and the evidence gates, then writes
// .omp/state/verify-report.json. Exit 0 = pass, 2 = fail.
//
//   node scripts/verify-contract.mjs                 full gate (used by scripts/stop-verify.sh)
//   node scripts/verify-contract.mjs --checks-only   acceptance checks only (weekly flaky scan)
//   node scripts/verify-contract.mjs --fingerprint   print the workspace fingerprint and exit
//   --report <path>                                  write the report somewhere else
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CORRECTIONS_REL, VERIFIER_REPORT_REL, acceptanceChecks, changedFiles, fileMatches, hasFailingReproduction,
  headSha, readContract, readJson, readTaskState, stringList, workspaceFingerprint,
} from "../.omp/lib/contract.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.OMP_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || path.resolve(here, "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

if (flag("--fingerprint")) {
  console.log(workspaceFingerprint(ROOT));
  process.exit(0);
}

const tail = (text, lines = 40) => text.split(/\r?\n/).slice(-lines).join("\n").trim();

function expectedExit(expect) {
  const match = /\bexit\s+(-?\d+)\b/i.exec(expect);
  return match ? Number(match[1]) : 0;
}

/** Runs one shell command in its own process group so a timeout also stops servers it started. */
function run(command, timeoutSec) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn("bash", ["-c", command], {
      cwd: ROOT,
      detached: true,
      env: { ...process.env, STOP_VERIFY_ACTIVE: "1", OMP_PROJECT_DIR: ROOT },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const collect = (chunk) => {
      output += chunk.toString();
      if (output.length > 200_000) output = output.slice(-100_000);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), 2000).unref();
    }, timeoutSec * 1000);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      killGroup("SIGKILL");
      resolve({ code: code ?? (signal ? 128 : 1), timedOut, output, duration_ms: Date.now() - started });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 127, timedOut: false, output: String(error), duration_ms: Date.now() - started });
    });
  });
}

const contract = readContract(ROOT);
const state = readTaskState(ROOT);
const report = {
  ts: new Date().toISOString(),
  head_sha: headSha(ROOT),
  fingerprint: workspaceFingerprint(ROOT),
  contract_task_id: contract?.task_id ?? null,
  result: "pass",
  checks: [],
  warnings: [],
};
const fail = (entry) => {
  report.checks.push({ ...entry, status: entry.status ?? "fail" });
  report.result = "fail";
};

if (!contract) {
  report.result = "no_contract";
  report.warnings.push(`No readable .omp/contracts/current.yaml. Only built-in checks ran. Write a contract with interview-first.`);
} else {
  if (state?.task_id && contract.task_id && state.task_id !== contract.task_id) {
    report.warnings.push(`task-state task_id ${state.task_id} does not match contract task_id ${contract.task_id}.`);
  }
  const checks = acceptanceChecks(contract);
  if (checks.length === 0) report.warnings.push("The contract has no acceptance_checks with a command.");
  for (const check of checks) {
    if (check.command === null) {
      fail({ id: check.id, detail: "acceptance check has no command. Fix the contract entry." });
      continue;
    }
    if (check.when === "manual") {
      report.checks.push({ id: check.id, command: check.command, status: "skipped", detail: "when: manual" });
      continue;
    }
    const ran = await run(check.command, check.timeout_sec);
    const want = expectedExit(check.expect);
    const entry = { id: check.id, command: check.command, exit_code: ran.code, expected_exit: want, duration_ms: ran.duration_ms };
    if (ran.timedOut) fail({ ...entry, status: "timeout", detail: `timed out after ${check.timeout_sec}s`, output: tail(ran.output) });
    else if (ran.code !== want) fail({ ...entry, output: tail(ran.output) });
    else report.checks.push({ ...entry, status: "pass" });
  }
}

if (!flag("--checks-only")) {
  // Bug tasks: the recorded failing reproduction must pass now.
  if (state?.kind === "bug") {
    if (!hasFailingReproduction(state)) {
      fail({ id: "reproduction", detail: "kind is bug, but task-state has no reproduction with a command and a non-zero observed_exit." });
    } else {
      const ran = await run(state.reproduction.command, Number(state.reproduction.timeout_sec) > 0 ? Number(state.reproduction.timeout_sec) : 120);
      const entry = { id: "reproduction", command: state.reproduction.command, exit_code: ran.code, expected_exit: 0, duration_ms: ran.duration_ms };
      if (ran.timedOut || ran.code !== 0) fail({ ...entry, status: ran.timedOut ? "timeout" : "fail", detail: "The recorded reproduction still fails.", output: tail(ran.output) });
      else report.checks.push({ ...entry, status: "pass" });
    }
  }

  // Risky paths need a verifier report for exactly this workspace state.
  const riskPaths = stringList(contract?.risk_paths);
  if (riskPaths.length) {
    const risky = changedFiles(ROOT, process.env.OMP_BASE_REF).filter((file) => riskPaths.some((pattern) => fileMatches(file, pattern)));
    if (risky.length) {
      const verifier = readJson(path.join(ROOT, VERIFIER_REPORT_REL), null);
      const entry = { id: "risk-review", risky_files: risky };
      const findings = Array.isArray(verifier?.findings) ? verifier.findings : [];
      const gaps = Array.isArray(verifier?.contract_gaps) ? verifier.contract_gaps : [];
      if (!verifier) fail({ ...entry, detail: `Changed files match risk_paths. Run adversarial-verifier and save its output with fingerprint ${report.fingerprint} to ${VERIFIER_REPORT_REL}.` });
      else if (verifier.fingerprint !== report.fingerprint) fail({ ...entry, detail: `${VERIFIER_REPORT_REL} is stale: fingerprint ${verifier.fingerprint ?? "missing"}, workspace ${report.fingerprint}. Verify again.` });
      else if (findings.length || gaps.length) fail({ ...entry, detail: `The verifier reported ${findings.length} finding(s) and ${gaps.length} contract gap(s).` });
      else report.checks.push({ ...entry, status: "pass" });
    }
  }

  // A correction repeated twice should have become a rule.
  const corrections = readJson(path.join(ROOT, CORRECTIONS_REL), { corrections: [] }).corrections ?? [];
  for (const item of corrections) {
    if (Number(item.count) >= 2 && !item.rule_written) {
      report.warnings.push(`Correction "${item.key}" was given ${item.count} times. Write the rule into AGENTS.md or a skill, add a regression test if the harness enforces it, then run scripts/record-correction.mjs --rule-written ${item.key}.`);
    }
  }
}

const reportPath = path.resolve(ROOT, option("--report") ?? ".omp/state/verify-report.json");
try {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
} catch (error) {
  report.warnings.push(`could not write report: ${error}`);
}

for (const check of report.checks) {
  const label = check.status.toUpperCase().padEnd(7);
  console.log(`${label} ${check.id}${check.exit_code !== undefined ? ` (exit ${check.exit_code}, ${check.duration_ms} ms)` : ""}${check.detail ? `: ${check.detail}` : ""}`);
  if (check.status !== "pass" && check.status !== "skipped" && check.output) console.log(check.output.replace(/^/gm, "    "));
}
for (const warning of report.warnings) console.log(`WARN    ${warning}`);
console.log(`verify-contract: ${report.result} (report: ${path.relative(ROOT, reportPath) || reportPath})`);
process.exit(report.result === "fail" ? 2 : 0);
