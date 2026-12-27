#!/usr/bin/env bash
# Scan file contents for likely secrets. Filename-only checks are not enough.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1

status=0
# Tracked and untracked files, excluding git internals and dependency trees.
mapfile -t files < <(git ls-files -co --exclude-standard)

if [ "${#files[@]}" -eq 0 ]; then
  echo "scan-secrets: no files to scan"
  exit 0
fi

pattern='(BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|DEEPSEEK_API_KEY[[:space:]]*=[[:space:]]*[^[:space:]#]+)'

for file in "${files[@]}"; do
  [ -f "$file" ] || continue
  case "$file" in
    *.png|*.jpg|*.jpeg|*.gif|*.webp|*.pdf|*.zip) continue ;;
  esac
  if grep -nE "$pattern" -- "$file" >/tmp/scan-secrets.hit 2>/dev/null; then
    echo "scan-secrets: possible secret in $file" >&2
    sed -n '1,5p' /tmp/scan-secrets.hit >&2
    status=1
  fi
done
rm -f /tmp/scan-secrets.hit

if [ "$status" -ne 0 ]; then
  exit 1
fi
echo "scan-secrets: no likely secrets found in file contents"
exit 0
