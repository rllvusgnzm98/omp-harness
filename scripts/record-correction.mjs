#!/usr/bin/env node
// Counts repeated user corrections so the second one turns into a rule.
//
//   node scripts/record-correction.mjs <key> "<what the user corrected>"
//   node scripts/record-correction.mjs --rule-written <key>
//   node scripts/record-correction.mjs --list
//
// Use a short stable key such as "no-mock-in-integration-tests".
// stop-verify warns while a key has count >= 2 and no rule written.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CORRECTIONS_REL, readJson } from "../.omp/lib/contract.mjs";

const ROOT = process.env.OMP_PROJECT_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(ROOT, CORRECTIONS_REL);
const data = readJson(file, { corrections: [] });
data.corrections ??= [];
const [first, second] = process.argv.slice(2);
const find = (key) => data.corrections.find((item) => item.key === key);
const save = () => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
};

if (!first || first === "--help") {
  console.error('usage: record-correction.mjs <key> "<summary>" | --rule-written <key> | --list');
  process.exit(1);
} else if (first === "--list") {
  for (const item of data.corrections) console.log(`${item.count}x ${item.key}${item.rule_written ? " (rule written)" : ""}: ${item.summary}`);
} else if (first === "--rule-written") {
  const item = find(second);
  if (!item) {
    console.error(`no correction with key ${second}`);
    process.exit(1);
  }
  item.rule_written = true;
  save();
  console.log(`marked ${second} as written into a rule`);
} else {
  const now = new Date().toISOString();
  const item = find(first) ?? (data.corrections.push({ key: first, summary: second ?? "", count: 0, rule_written: false, seen: [] }), find(first));
  item.count += 1;
  item.seen.push(now);
  if (second) item.summary = second;
  save();
  console.log(`${first}: ${item.count} correction(s)`);
  if (item.count >= 2 && !item.rule_written) {
    console.log("Second correction: write the rule into AGENTS.md or a skill, add a regression case if the harness enforces it, then run --rule-written.");
  }
}
