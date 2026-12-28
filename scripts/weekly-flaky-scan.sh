#!/usr/bin/env bash
# Scheduled flaky-check entrypoint (GitHub Actions weekly-flaky-scan.yml, or a local cron line).
# Runs the contract's acceptance checks WEEKLY_RUNS times (default 3) and writes
# .omp/state/weekly-flaky-scan.txt. Does not commit, push, or open a pull request.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1
runs="${WEEKLY_RUNS:-3}"

pass=0
fail=0
mkdir -p .omp/state
report=".omp/state/weekly-flaky-scan.txt"
{
  echo "weekly flaky scan"
  echo "root: $ROOT"
  echo "commit: $(git rev-parse HEAD 2>/dev/null || echo unknown)"
  date -u +"utc: %Y-%m-%dT%H:%M:%SZ"
} >"$report"

for i in $(seq 1 "$runs"); do
  log=".omp/state/weekly-flaky-run-$i.log"
  if node scripts/verify-contract.mjs --checks-only --report ".omp/state/weekly-flaky-run-$i.json" >"$log" 2>&1; then
    echo "run $i: pass" | tee -a "$report"
    pass=$((pass + 1))
  else
    echo "run $i: fail" | tee -a "$report"
    grep -v '^PASS ' "$log" | sed -n '1,40p' | tee -a "$report"
    fail=$((fail + 1))
  fi
done

echo "summary: pass=$pass fail=$fail" | tee -a "$report"
status=0
if [ "$fail" -eq 0 ]; then
  echo "no failure observed" | tee -a "$report"
elif [ "$pass" -gt 0 ]; then
  echo "unstable: failed in some runs and passed in others" | tee -a "$report"
  status=1
else
  echo "consistent failure" | tee -a "$report"
  status=1
fi

if [ "${WEEKLY_USE_OMP:-0}" = "1" ]; then
  if ! command -v omp >/dev/null 2>&1; then
    echo "WEEKLY_USE_OMP=1 but omp is not on PATH" >&2
    exit 1
  fi
  omp -p --no-session --cwd "$ROOT" "Summarize $ROOT/$report. Say whether the acceptance checks look flaky. Do not edit files, do not commit, do not push, and do not open a pull request." || status=1
fi

exit "$status"
