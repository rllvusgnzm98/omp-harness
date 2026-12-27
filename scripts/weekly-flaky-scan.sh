#!/usr/bin/env bash
# Weekly chore entrypoint for cron, systemd, or GitHub Actions.
# Runs demo-app tests three times. Optionally asks omp in print mode to summarize.
# Does not commit, push, or open a pull request.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1

pass=0
fail=0
report="$(mktemp)"
{
  echo "weekly flaky scan"
  echo "root: $ROOT"
  date -u +"utc: %Y-%m-%dT%H:%M:%SZ"
} >"$report"

for i in 1 2 3; do
  if (cd demo-app && node --test) >"/tmp/omp-flaky-scan-$i.log" 2>&1; then
    echo "run $i: pass" | tee -a "$report"
    pass=$((pass + 1))
  else
    echo "run $i: fail" | tee -a "$report"
    sed -n '1,40p' "/tmp/omp-flaky-scan-$i.log" | tee -a "$report"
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

mkdir -p "$ROOT/.omp/state"
cp "$report" "$ROOT/.omp/state/weekly-flaky-scan.txt"

if [ "${WEEKLY_USE_OMP:-0}" = "1" ]; then
  if ! command -v omp >/dev/null 2>&1; then
    echo "WEEKLY_USE_OMP=1 but omp is not on PATH" >&2
    rm -f "$report"
    exit 1
  fi
  omp -p --no-session --cwd "$ROOT" "Summarize $ROOT/.omp/state/weekly-flaky-scan.txt. Say whether the demo-app tests look flaky. Do not edit files, do not commit, do not push, and do not open a pull request." || status=1
fi

rm -f "$report"
exit "$status"
