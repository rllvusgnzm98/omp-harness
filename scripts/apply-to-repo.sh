#!/usr/bin/env bash
# Copy the omp harness template into another git repository.
# Existing destination files are left unchanged.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-}"
if [ -z "$DEST" ]; then
  echo "usage: scripts/apply-to-repo.sh /path/to/target-repo" >&2
  exit 1
fi
mkdir -p "$DEST"
copy() {
  local rel="$1"
  mkdir -p "$DEST/$(dirname "$rel")"
  if [ -e "$DEST/$rel" ]; then
    echo "skip existing: $rel"
  else
    cp -a "$SRC/$rel" "$DEST/$rel"
    echo "copied: $rel"
  fi
}

copy AGENTS.md
copy implementation-notes.md
copy .omp/config.yml
copy .omp/contracts/template.yaml
copy .omp/state/task-state.template.json
copy .omp/extensions/guardrails.ts
copy .omp/lib/contract.mjs
copy .omp/agents/adversarial-verifier.md
copy .omp/agents/risk-reviewer.md
copy .omp/skills/verify-app/SKILL.md
copy .omp/skills/interview-first/SKILL.md
copy .omp/skills/review-brief/SKILL.md
copy .omp/skills/ship-check/SKILL.md
copy .omp/skills/pr-feedback/SKILL.md
copy scripts/stop-verify.sh
copy scripts/verify-contract.mjs
copy scripts/approve.sh
copy scripts/record-correction.mjs
copy scripts/check-harness-change.mjs
copy scripts/scan-secrets.sh
copy scripts/ship-check.sh
copy scripts/pr-status.sh
copy scripts/weekly-flaky-scan.sh
copy scripts/protected-archive.sha256
copy automations/weekly-flaky-tests.md
copy .github/workflows/ci.yml
copy .github/workflows/weekly-flaky-scan.yml
copy .github/PULL_REQUEST_TEMPLATE.md
copy data/protected/archive.json

echo "Done. Next: write .omp/contracts/current.yaml from template.yaml (or load interview-first), then run scripts/stop-verify.sh."
echo "Edit .github/CODEOWNERS for your maintainers if you want code-owner review on harness files."
echo "Start omp in the target repository so it discovers .omp/extensions, .omp/agents, and .omp/skills."
echo "The copied checksum matches this template's data/protected/archive.json. If the target already has a different protected file, regenerate scripts/protected-archive.sha256."
