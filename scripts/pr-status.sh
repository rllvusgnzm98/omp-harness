#!/usr/bin/env bash
# Post-PR loop: read CI checks and review feedback for the current branch's pull request.
# Read-only. Writes .omp/state/pr-status.json and prints what needs action.
# Exit 0 = checks green and no changes requested, 3 = checks still running, 2 = action needed, 1 = cannot query.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1
command -v gh >/dev/null 2>&1 || { echo "pr-status: gh is not installed" >&2; exit 1; }
branch="${1:-$(git branch --show-current)}"
mkdir -p .omp/state

if ! pr="$(gh pr view "$branch" --json number,url,state,isDraft,headRefOid,reviewDecision,statusCheckRollup,reviews,comments 2>&1)"; then
  echo "pr-status: no pull request found for $branch, or the query failed:" >&2
  printf '%s\n' "$pr" >&2
  exit 1
fi
number="$(printf '%s' "$pr" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).number))')"
repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
inline="[]"
if [ -n "$repo" ]; then
  inline="$(gh api "repos/$repo/pulls/$number/comments" --paginate 2>/dev/null || echo "[]")"
fi

PR_JSON="$pr" INLINE_JSON="$inline" LOCAL_SHA="$(git rev-parse HEAD)" node <<'NODE'
const fs = require("node:fs");
const pr = JSON.parse(process.env.PR_JSON);
let inline = [];
try { inline = JSON.parse(process.env.INLINE_JSON); } catch {}
const checks = (pr.statusCheckRollup || []).map((c) => ({
  name: c.name || c.context,
  status: c.status || c.state,
  conclusion: c.conclusion || (c.state && c.state !== "PENDING" ? c.state : null),
  url: c.detailsUrl || c.targetUrl,
}));
const bad = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const failing = checks.filter((c) => bad.has(String(c.conclusion).toUpperCase()));
const pending = checks.filter((c) => !c.conclusion || ["IN_PROGRESS", "QUEUED", "PENDING", "WAITING"].includes(String(c.status).toUpperCase()));
const changesRequested = pr.reviewDecision === "CHANGES_REQUESTED";
const report = {
  ts: new Date().toISOString(),
  number: pr.number, url: pr.url, state: pr.state, draft: pr.isDraft,
  pr_head: pr.headRefOid, local_head: process.env.LOCAL_SHA,
  review_decision: pr.reviewDecision || null,
  failing, pending: pending.map((c) => c.name),
  inline_comments: inline.map((c) => ({ id: c.id, user: c.user?.login, path: c.path, line: c.line, body: c.body, in_reply_to: c.in_reply_to_id ?? null })),
  comments: (pr.comments || []).map((c) => ({ user: c.author?.login, body: c.body })),
  reviews: (pr.reviews || []).filter((r) => r.body || r.state === "CHANGES_REQUESTED").map((r) => ({ user: r.author?.login, state: r.state, body: r.body })),
};
fs.writeFileSync(".omp/state/pr-status.json", JSON.stringify(report, null, 2) + "\n");
console.log(`PR #${report.number} ${report.state}${report.draft ? " (draft)" : ""}: ${report.url}`);
if (report.pr_head !== report.local_head) console.log(`note: PR head ${report.pr_head} differs from local HEAD ${report.local_head}`);
console.log(`checks: ${checks.length} total, ${failing.length} failing, ${pending.length} pending`);
for (const c of failing) console.log(`  FAIL ${c.name} ${c.url || ""}`);
console.log(`review decision: ${report.review_decision || "none"}; ${report.inline_comments.length} inline comment(s), ${report.comments.length} conversation comment(s)`);
let code = 0;
if (pending.length) code = 3;
if (failing.length || changesRequested) code = 2;
console.log(code === 0 ? "pr-status: green" : code === 3 ? "pr-status: waiting on checks" : "pr-status: action needed (details in .omp/state/pr-status.json)");
process.exit(code);
NODE
