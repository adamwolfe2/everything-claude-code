#!/bin/bash
# Daily Mac health ping -> Adam's own Slack DM (Modern Amenities workspace, U0919EQ142Y).
# Local state only; never prints secrets. launchd: com.adamwolfe.health-ping (08:00).
#   health.sh          build the report and DM it
#   health.sh --print  build the report only
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
issues=()
failed=$(launchctl list | awk -F'\t' '$3 ~ /^com\.(adamwolfe|amcollective)\./ && $2 != "0" && $2 != "-" {sub(/^com\.[a-z]+\./,"",$3); printf "%s(%s) ", $3, $2}')
[ -n "$failed" ] && issues+=("Failing jobs: $failed")
"$HOME/ClaudeAutomation/chrome.sh" status >/dev/null 2>&1 || issues+=("Claude Chrome (9444) is DOWN")
launchctl print "gui/$(id -u)/com.adamwolfe.chrome-allow" >/dev/null 2>&1 || issues+=("Popup clicker (chrome-allow) not loaded")
free=$(df -g /System/Volumes/Data | awk 'END{print $4}'); [ "${free:-0}" -lt 15 ] && issues+=("Disk low: ${free} GiB free")
grep -l "Not logged in" "$HOME"/.claude/logs/*"$(date +%Y%m%d)"*.log 2>/dev/null | grep -q . && issues+=("claude -p logged out in today's job logs")
/Applications/Tailscale.app/Contents/MacOS/Tailscale status >/dev/null 2>&1 || issues+=("Tailscale not connected")
pmset -g batt | grep -q "Battery Power" && issues+=("Mac is on BATTERY")
if [ ${#issues[@]} -eq 0 ]; then
  msg="Mac health $(date '+%a %b %d'): all green. Disk ${free} GiB free."
else
  msg="Mac health $(date '+%a %b %d'): ${#issues[@]} issue(s)"; for i in "${issues[@]}"; do msg+=$'\n'"- $i"; done
  msg+=$'\n'"Fix: open Paseo and say \"fix failing jobs\" (logins: Screen Share, ~/ClaudeAutomation/chrome.sh visible)."
fi
[ "${1:-}" = "--print" ] && { echo "$msg"; exit 0; }
cd /tmp && claude -p --model claude-haiku-5-5 --allowedTools mcp__claude_ai_Slack__slack_send_message -- \
  "Send exactly the text between the markers as a Slack DM using slack_send_message with channel_id U0919EQ142Y. Do nothing else. Reply SENT when done.
<<<
$msg
>>>"
