#!/usr/bin/env bash
# Pre-PR checks: git status, secret content scan, tests, branch note, and reconciliation.
# Reconciliation is read-only. This script never pushes, creates a PR, or merges.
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

echo "== approvals for HEAD =="
head_sha="$(git rev-parse HEAD)"
if [ -f .omp/state/approvals.jsonl ] && grep -F "\"$head_sha\"" .omp/state/approvals.jsonl; then
  :
else
  echo "none for $head_sha. A human runs scripts/approve.sh push|pr before those actions."
fi
echo

branch="$(git branch --show-current)"
echo "== branch =="
echo "current branch: $branch"
if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
  echo "ship-check warning: you are on $branch. Do not push or merge to the default branch without an explicit yes."
fi
echo

echo "== reconciliation =="
echo "External actions use Planned -> Submitted -> Unknown -> Confirmed."
echo "Before retrying git push, gh pr create, a comment, or a deployment, check whether it already happened."

if git remote get-url origin >/dev/null 2>&1; then
  echo "origin: $(git remote get-url origin)"
else
  echo "origin: not configured"
fi

upstream="$(git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || true)"
if [ -n "$upstream" ]; then
  echo "upstream: $upstream"
  counts="$(git rev-list --left-right --count "$upstream"...HEAD 2>/dev/null || true)"
  if [ -n "$counts" ]; then
    behind="${counts%%[[:space:]]*}"
    ahead="${counts##*[[:space:]]}"
    echo "tracking: ahead $ahead, behind $behind"
  fi
  local_sha="$(git rev-parse HEAD)"
  remote_sha="$(git rev-parse "$upstream" 2>/dev/null || true)"
  echo "local HEAD: $local_sha"
  if [ -n "$remote_sha" ]; then
    echo "upstream HEAD: $remote_sha"
    if [ "$local_sha" = "$remote_sha" ]; then
      echo "reconcile: local HEAD matches $upstream"
    else
      echo "reconcile: local HEAD differs from $upstream"
    fi
  fi
else
  echo "upstream: none. This branch has no remote tracking branch."
fi

if ! git remote get-url origin >/dev/null 2>&1; then
  echo "pr check: skipped, no origin remote"
elif ! command -v gh >/dev/null 2>&1; then
  echo "pr check: skipped, gh is not installed"
elif ! gh auth status >/dev/null 2>&1; then
  echo "pr check: skipped, gh is not authenticated"
elif [ -z "$branch" ]; then
  echo "pr check: skipped, detached HEAD"
else
  echo "pr check: gh pr list --head $branch"
  if prs="$(gh pr list --head "$branch" --state all --json number,state,title,url,headRefName 2>&1)"; then
    if [ "$prs" = "[]" ] || [ -z "$prs" ]; then
      echo "pr check: no pull request found for head $branch"
    else
      echo "pr check: existing pull request(s) for head $branch:"
      printf '%s\n' "$prs"
      echo "reconcile: do not create a duplicate pull request"
    fi
  else
    echo "pr check: query failed; leave the external action Unknown"
    printf '%s\n' "$prs"
  fi
fi
echo

echo "ship-check: local checks finished. Opening a PR still needs a remote and user approval. Do not enable auto-merge."
exit 0
