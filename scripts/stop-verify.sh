#!/usr/bin/env bash
# Verification script for the omp session_stop extension, CI, and ship-check.
# Exit 0 means the gate may settle. Failures exit 2.
# The work it runs comes from the active contract: see scripts/verify-contract.mjs.
set -u

ROOT="${OMP_PROJECT_DIR:-${CLAUDE_PROJECT_DIR:-}}"
if [ -z "$ROOT" ]; then
  ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fi
cd "$ROOT" || {
  echo "stop-verify: cannot enter project root" >&2
  exit 2
}

# Drain hook JSON from stdin when present. Do not fail if stdin is a terminal or empty.
if [ ! -t 0 ]; then
  cat >/dev/null || true
fi

fail() {
  echo "stop-verify blocked: $*" >&2
  exit 2
}

# An acceptance check that calls this script again must not recurse.
if [ "${STOP_VERIFY_ACTIVE:-}" = "1" ]; then
  echo "stop-verify: nested call inside an acceptance check, skipped"
  exit 0
fi

if [ "${STOP_VERIFY_FORCE_FAIL:-}" = "1" ]; then
  fail "STOP_VERIFY_FORCE_FAIL=1 is set; core verification was forced to fail"
fi

EXPECTED="scripts/protected-archive.sha256"
if [ -f "$EXPECTED" ]; then
  if ! sha256sum -c "$EXPECTED" >/dev/null 2>&1; then
    fail "protected file changed, missing, or checksum mismatch (see $EXPECTED)"
  fi
  echo "stop-verify: protected checksums ok"
elif [ -d data/protected ]; then
  fail "data/protected exists but $EXPECTED is missing"
else
  echo "stop-verify: no protected checksum file, skipped"
fi

command -v node >/dev/null 2>&1 || fail "node is not on PATH"
STOP_VERIFY_ACTIVE=1 node scripts/verify-contract.mjs || fail "contract verification failed (see .omp/state/verify-report.json)"
echo "stop-verify passed"
exit 0
