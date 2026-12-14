#!/bin/bash
# Reconnect browser-harness to Adam's Chrome and auto-click Chrome's
# "Allow remote debugging?" sheet (Chrome-only AppleScript; upstream
# `browser-harness mac-approve` times out on this Mac). Needed after a reboot, Chrome restart, or
# browser-harness upgrade. Requires the host app (Paseo, Terminal, ...) to have
# Accessibility permission. Usage: bh-connect.sh [BU_NAME]
set -u
[ -n "${1:-}" ] && export BU_NAME="$1"
out=$(mktemp)
browser-harness >"$out" 2>&1 <<'PY' &
print(page_info())
PY
job=$!
for _ in $(seq 1 30); do
  kill -0 "$job" 2>/dev/null || break
  res=$(osascript "$(dirname "$0")/chrome-allow-debugging.applescript" 2>&1)
  case "$res" in *"not authorized"*|*assistive*) echo "accessibility-required: $res" >&2; break ;; esac
  sleep 1
done
wait "$job"; rc=$?
cat "$out"; rm -f "$out"
exit $rc
