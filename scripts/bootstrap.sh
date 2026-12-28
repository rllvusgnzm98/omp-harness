#!/usr/bin/env bash
# One command to get a working checkout, for people, CI, and agent VMs alike.
#   scripts/bootstrap.sh            install dev dependencies and run the gate
#   scripts/bootstrap.sh --with-omp also install the pinned omp CLI globally
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

OMP_VERSION="$(node -p 'require("./package.json").devDependencies["@oh-my-pi/pi-coding-agent"]')"

node_major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$node_major" -lt 20 ]; then
  echo "bootstrap: Node 20 or newer is required (found $(node --version))" >&2
  exit 1
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "bootstrap: installing bun"
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi

bun install --frozen-lockfile

if [ "${1:-}" = "--with-omp" ]; then
  bun install -g "@oh-my-pi/pi-coding-agent@$OMP_VERSION"
  echo "bootstrap: omp $(omp --version 2>/dev/null || echo unknown) on PATH"
fi

chmod +x scripts/*.sh scripts/*.mjs
scripts/stop-verify.sh </dev/null
echo "bootstrap: ready (omp package $OMP_VERSION). Run: bun test"
