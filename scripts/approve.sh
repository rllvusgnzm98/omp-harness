#!/usr/bin/env bash
# Records a human approval for one outbound action, bound to the current HEAD commit.
# The guardrails extension blocks the agent from running this script or writing the ledger,
# so an entry here means a person approved this exact commit.
#
#   scripts/approve.sh push|pr|merge [note]
#
# guardrails.ts allows `git push` (push), `gh pr create` (pr), and `gh pr merge` (merge)
# only when .omp/state/approvals.jsonl has an entry for that action and the current HEAD.
# A new commit needs a new approval. Force-push, ref deletion, and auto-merge stay blocked.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

action="${1:-}"
note="${2:-}"
case "$action" in
  push|pr|merge) ;;
  *)
    echo "usage: scripts/approve.sh push|pr|merge [note]" >&2
    exit 1
    ;;
esac

sha="$(git rev-parse HEAD)"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "approve: tracked files have uncommitted changes. Commit first so the approval covers what ships." >&2
  exit 1
fi

if [ -t 0 ] && [ "${APPROVE_YES:-}" != "1" ]; then
  git log -1 --format='%h %s' "$sha"
  printf 'Approve "%s" for %s? [y/N] ' "$action" "$sha"
  read -r reply
  case "$reply" in y|Y|yes) ;; *) echo "not approved"; exit 1 ;; esac
fi

approver="$(git config user.name || echo unknown)"
mkdir -p .omp/state
node -e '
const [action, sha, approver, note] = process.argv.slice(1);
process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), action, sha, approver, note }) + "\n");
' "$action" "$sha" "$approver" "$note" >> .omp/state/approvals.jsonl
echo "approved $action for $sha"
