# Weekly flaky-test automation

omp has no project automation database, so the schedule lives in GitHub Actions: `.github/workflows/weekly-flaky-scan.yml`.

Every Monday at 01:00 UTC (and on manual dispatch) it runs `scripts/weekly-flaky-scan.sh`, which runs the contract's acceptance checks `WEEKLY_RUNS` times (default 3) through `scripts/verify-contract.mjs --checks-only` and writes `.omp/state/weekly-flaky-scan.txt`.

- The run uploads the scan text and per-run logs as an artifact.
- When a run fails, the workflow opens one issue titled "Weekly flaky scan failed", or comments on the open one. It reconciles first, so reruns do not create duplicates.
- It never commits, pushes, or opens a pull request.

Run it locally with `scripts/weekly-flaky-scan.sh`. Set `WEEKLY_USE_OMP=1` to add a headless `omp -p --no-session` summary when a model is configured; it still does not push.

For a machine without GitHub Actions, a cron line is enough:

```cron
0 9 * * 1 cd /path/to/repo && scripts/weekly-flaky-scan.sh >> /tmp/omp-weekly-flaky.log 2>&1
```
