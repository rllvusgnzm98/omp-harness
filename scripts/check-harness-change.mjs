#!/usr/bin/env node
// CI gate: a pull request that changes harness or verification assets needs a human-applied label.
// The agent cannot loosen its own rules in the same PR that benefits from the change.
//
//   node scripts/check-harness-change.mjs <base-ref>
//   HARNESS_CHANGE_APPROVED=true lets the check pass (CI sets it from the PR label).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HARNESS_PATHS, changedFiles, fileMatches, readContract, stringList } from "../.omp/lib/contract.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = process.argv[2] || process.env.OMP_BASE_REF;
if (!base) {
  console.error("usage: check-harness-change.mjs <base-ref>");
  process.exit(1);
}
const patterns = [...HARNESS_PATHS, ...stringList(readContract(ROOT)?.readonly_verification_paths)];
const touched = changedFiles(ROOT, base).filter((file) => patterns.some((pattern) => fileMatches(file, pattern)));
if (touched.length === 0) {
  console.log("harness-change: no harness or verification files changed");
  process.exit(0);
}
console.log("harness-change: this change touches harness or verification files:");
for (const file of touched) console.log(`  ${file}`);
if (process.env.HARNESS_CHANGE_APPROVED === "true") {
  console.log("harness-change: approved by the harness-change-approved label");
  process.exit(0);
}
console.log("harness-change: a maintainer must review these files and add the harness-change-approved label.");
process.exit(2);
