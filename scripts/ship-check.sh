#!/usr/bin/env bash
# Pre-PR checks: git status, secret content scan, tests, protected files, branch note.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1

echo "== git status =="
if ! git status --short --branch; then
  echo "ship-check failed: git status" >&2
  exit 1
fi
echo

echo "== secret content scan =="
if ! scripts/scan-secrets.sh; then
  echo "ship-check failed: secret scan" >&2
  exit 1
fi
echo

echo "== stop-verify =="
if ! scripts/stop-verify.sh </dev/null; then
  echo "ship-check failed: stop-verify" >&2
  exit 1
fi
echo

branch="$(git branch --show-current)"
echo "== branch =="
echo "current branch: $branch"
if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
  echo "ship-check warning: you are on $branch. Do not push or merge to the default branch without an explicit yes."
fi
echo "ship-check: local checks finished. Opening a PR still needs a remote and user approval. Do not enable auto-merge."
exit 0
