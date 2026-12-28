## Outcome

<!-- What this PR does, in one or two sentences. Link the task contract (task_id). -->

task_id:

## Review brief

1. **Hardest to roll back:**
2. **Verification that actually ran** (command and result; `.omp/state/verify-report.json` result and fingerprint):
3. **Not tested:**
4. **Decisions that departed from the plan:**

## Checklist

- [ ] `scripts/stop-verify.sh` passes on the pushed commit
- [ ] Bug fix: the failing reproduction is recorded in task state and now passes
- [ ] Changes under `risk_paths` have a fresh adversarial-verifier report
- [ ] Harness or verification files changed? A maintainer added `harness-change-approved`
