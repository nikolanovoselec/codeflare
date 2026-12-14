#!/usr/bin/env bash
# Commit a Claude Markdown note without touching graph storage.
set -euo pipefail
VARS_FILE="${1:-}"
[[ -n "$VARS_FILE" && -f "$VARS_FILE" ]] || exit 2
# The runner already owns the carrier lock. Serialize monotonic commits for
# the same session separately; a graph writer must never block capture.
exec 8>"${VARS_FILE}.commit.lock"
flock -w 300 8
if ! CAPTURE_FILE=$(jq -er '.capture_file | select(type == "string" and length > 0)' "$VARS_FILE"); then
  echo 'publish-memory-capture: carrier unreadable or missing capture path' >&2
  exit 3
fi
if [[ ! -s "$CAPTURE_FILE" || ! -f "$CAPTURE_FILE" || -L "$CAPTURE_FILE" ]]; then
  echo 'publish-memory-capture: capture file absent or unsafe' >&2
  exit 3
fi
COUNTER_FILE=$(jq -er '.counter_file | select(type == "string" and length > 0)' "$VARS_FILE")
CURRENT_COUNT=$(jq -er '.current_count' "$VARS_FILE")
TOTAL_LINES=$(jq -er '.total_lines' "$VARS_FILE")
[[ "$CURRENT_COUNT" =~ ^[0-9]+$ && "$TOTAL_LINES" =~ ^[0-9]+$ ]] || exit 3
sessions="${HOME:-/home/user}/Vault/Raw/Sessions"
[[ "$(dirname -- "$CAPTURE_FILE")" == "$sessions" && "$CAPTURE_FILE" == *.md && "$CAPTURE_FILE" != "$sessions/Archive.md" ]] || exit 3
[[ "$(realpath -e -- "$CAPTURE_FILE")" == "$CAPTURE_FILE" ]] || exit 3
prev=$(head -1 "$COUNTER_FILE" 2>/dev/null || echo 0)
[[ "$prev" =~ ^[0-9]+$ ]] || prev=0
if [[ "$CURRENT_COUNT" -gt "$prev" ]]; then
  work=$(mktemp "${COUNTER_FILE}.XXXXXX")
  trap 'rm -f -- "$work"' EXIT
  printf '%s\n%s\n' "$CURRENT_COUNT" "$TOTAL_LINES" > "$work"
  mv -fT -- "$work" "$COUNTER_FILE"
fi
rm -f -- "$VARS_FILE" "${VARS_FILE%.vars}.latched"
