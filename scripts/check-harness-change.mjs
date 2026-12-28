#!/usr/bin/env node
// CI gate: a pull request that changes harness or verification assets needs a human-applied label.
// The agent cannot loosen its own rules in the same PR that benefits from the change.
//
//   node scripts/check-harness-change.mjs <base-ref>
//   HARNESS_CHANGE_APPROVED=true lets the check pass (CI sets it from the PR label).
//   OMP_TARGET_DIR=<checkout> checks that checkout with this copy's rules. CI runs the base
//   branch's copy against the PR checkout so a PR cannot edit the checker that judges it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HARNESS_PATHS, changedFiles, fileMatches, readContract, stringList } from "../.omp/lib/contract.mjs";

const ROOT = path.resolve(process.env.OMP_TARGET_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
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
