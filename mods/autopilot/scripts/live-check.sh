#!/usr/bin/env bash
# One real headless session against a chosen copy of the mod (default: this checkout), not the live one.
# Prints which autopilot copy loaded, every autopilot notice, and the final answer.
#   scripts/live-check.sh "<prompt>" [allowedTools] [plugin dir]
# Runs in /tmp/ap-live (a throwaway git repo). Costs one short Haiku session.
set -uo pipefail
prompt=${1:?prompt required}
tools=${2:-Write Read Bash}
dir=${3:-$(cd "$(dirname "$0")/.." && pwd)}
work=/tmp/ap-live
mkdir -p "$work" && git -C "$work" rev-parse --git-dir >/dev/null 2>&1 || git -C "$work" init -q
out=$(mktemp)
(cd "$work" && claude -p --model haiku --settings "{\"env\":{\"CLAUDE_CODE_PLUGIN_DIRS\":\"$dir\"}}" \
  --allowedTools $tools --output-format stream-json --verbose -- "$prompt" < /dev/null > "$out" 2>&1)
rc=$?
python3 - "$out" <<'EOF'
import json, sys
for line in open(sys.argv[1]):
    try: j = json.loads(line)
    except ValueError: continue
    if j.get('type') == 'system' and j.get('subtype') == 'init':
        print('loaded:', [p['path'] for p in j.get('plugins', []) if p.get('name') == 'autopilot'])
    elif j.get('type') == 'system' and 'autopilot' in str(j.get('content', '')):
        print('notice:', j['content'][:300])
    elif j.get('type') == 'result':
        print('answer:', str(j.get('result'))[:300])
EOF
echo "claude exit: $rc (raw: $out)"
exit $rc
