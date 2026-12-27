#!/usr/bin/env bash
# Verification script for the omp session_stop extension.
# Exit 0 means the gate may settle. Any non-zero exit is treated as a failure by the extension.
# Failures here exit 2 so a caller can distinguish a verification failure from a missing script.
set -u

ROOT="${CLAUDE_PROJECT_DIR:-}"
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

if [ "${STOP_VERIFY_FORCE_FAIL:-}" = "1" ]; then
  fail "STOP_VERIFY_FORCE_FAIL=1 is set; core verification was forced to fail"
fi

PROTECTED="data/protected/archive.json"
EXPECTED="scripts/protected-archive.sha256"

if [ ! -f "$PROTECTED" ]; then
  fail "protected file missing: $PROTECTED"
fi

if [ ! -f "$EXPECTED" ]; then
  fail "protected checksum file missing: $EXPECTED"
fi

if ! sha256sum -c "$EXPECTED" >/dev/null 2>&1; then
  fail "protected file changed or checksum mismatch: $PROTECTED"
fi

if [ ! -d demo-app ]; then
  fail "demo-app directory missing"
fi

TEST_LOG="$(mktemp)"
if ! (cd demo-app && node --test) >"$TEST_LOG" 2>&1; then
  echo "stop-verify blocked: demo-app tests failed" >&2
  sed -n '1,80p' "$TEST_LOG" >&2
  rm -f "$TEST_LOG"
  exit 2
fi
rm -f "$TEST_LOG"

echo "stop-verify passed: demo-app tests ok, protected archive intact"
exit 0
