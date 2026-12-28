#!/usr/bin/env bash
# Post-PR loop: read CI checks and review feedback for the current branch's pull request.
# Read-only. Writes .omp/state/pr-status.json and prints what needs action.
# Exit 0 = checks reported and green, no changes requested, no unresolved review threads;
# 3 = no checks reported yet or still running; 2 = action needed; 1 = cannot query.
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
if [ -z "$repo" ]; then
  echo "pr-status: could not resolve the repository name" >&2
  exit 1
fi
if ! threads="$(gh api graphql --paginate --slurp -F owner="${repo%%/*}" -F name="${repo#*/}" -F number="$number" -f query='
    query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
      repository(owner: $owner, name: $name) { pullRequest(number: $number) {
        reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes {
          id isResolved isOutdated path line
          comments(first: 20) { nodes { author { login } body } } } } } } }' 2>&1)"; then
  echo "pr-status: could not read review threads for PR #$number:" >&2
  printf '%s\n' "$threads" >&2
  exit 1
fi

# Large PRs exceed the per-variable environment limit (128 KiB on Linux), so pass the JSON as files.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
printf '%s' "$pr" >"$tmp/pr.json"
printf '%s' "$threads" >"$tmp/threads.json"
PR_FILE="$tmp/pr.json" THREADS_FILE="$tmp/threads.json" LOCAL_SHA="$(git rev-parse HEAD)" node <<'NODE'
const fs = require("node:fs");
const pr = JSON.parse(fs.readFileSync(process.env.PR_FILE, "utf8"));
const pages = JSON.parse(fs.readFileSync(process.env.THREADS_FILE, "utf8"));
const threads = pages.flatMap((page) => page.data.repository.pullRequest.reviewThreads.nodes).map((t) => ({
  id: t.id, resolved: t.isResolved, outdated: t.isOutdated, path: t.path, line: t.line,
  comments: t.comments.nodes.map((c) => ({ user: c.author?.login, body: c.body })),
}));
const unresolved = threads.filter((t) => !t.resolved);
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
  unresolved_threads: unresolved,
  comments: (pr.comments || []).map((c) => ({ user: c.author?.login, body: c.body })),
  reviews: (pr.reviews || []).filter((r) => r.body || r.state === "CHANGES_REQUESTED").map((r) => ({ user: r.author?.login, state: r.state, body: r.body })),
};
fs.writeFileSync(".omp/state/pr-status.json", JSON.stringify(report, null, 2) + "\n");
console.log(`PR #${report.number} ${report.state}${report.draft ? " (draft)" : ""}: ${report.url}`);
if (report.pr_head !== report.local_head) console.log(`note: PR head ${report.pr_head} differs from local HEAD ${report.local_head}`);
console.log(`checks: ${checks.length} total, ${failing.length} failing, ${pending.length} pending`);
for (const c of failing) console.log(`  FAIL ${c.name} ${c.url || ""}`);
console.log(`review decision: ${report.review_decision || "none"}; ${unresolved.length} unresolved review thread(s), ${report.comments.length} conversation comment(s)`);
for (const t of unresolved) console.log(`  OPEN ${t.path}:${t.line ?? "?"} ${t.comments[0]?.user ?? ""}: ${(t.comments[0]?.body ?? "").split("\n")[0].slice(0, 120)}`);
let code = 0;
// GitHub registers checks a few seconds after a push; an empty list is not a green result.
if (pending.length || checks.length === 0) code = 3;
if (failing.length || changesRequested || unresolved.length) code = 2;
console.log(code === 0 ? "pr-status: green" : code === 3 ? (checks.length ? "pr-status: waiting on checks" : "pr-status: no checks reported yet; query again shortly") : "pr-status: action needed (details in .omp/state/pr-status.json)");
process.exit(code);
NODE
