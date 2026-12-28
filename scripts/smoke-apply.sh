#!/usr/bin/env bash
# Applies the harness to a fresh empty git repository and checks that its gate works there.
# This is the case a template must not break: a repository without demo-app.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$(mktemp -d "${TMPDIR:-/tmp}/omp-apply-smoke-XXXXXX")"
trap 'rm -rf "$DEST"' EXIT

git -C "$DEST" init -q
"$SRC/scripts/apply-to-repo.sh" "$DEST" >/dev/null
cd "$DEST"
git -c user.name=smoke -c user.email=smoke@example.com add -A
git -c user.name=smoke -c user.email=smoke@example.com commit -qm "apply omp harness"

echo "== gate with no contract =="
scripts/stop-verify.sh </dev/null

echo "== gate with the template contract =="
cp .omp/contracts/template.yaml .omp/contracts/current.yaml
scripts/stop-verify.sh </dev/null

echo "== gate blocks a failing acceptance check =="
printf 'task_id: smoke\nacceptance_checks:\n  - id: must-fail\n    command: exit 1\n' > .omp/contracts/current.yaml
if scripts/stop-verify.sh </dev/null; then
  echo "smoke-apply: a failing acceptance check did not block the gate" >&2
  exit 1
fi

echo "== re-apply keeps existing files =="
reapply="$("$SRC/scripts/apply-to-repo.sh" "$DEST")"
grep -q "skip existing: AGENTS.md" <<<"$reapply"

echo "smoke-apply passed"
