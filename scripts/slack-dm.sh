#!/bin/bash
# One Slack DM to Adam (Modern Amenities workspace, U0919EQ142Y), same headless path as
# ~/ClaudeAutomation/scripts/health.sh. Secrets are redacted before the text leaves the Mac.
#   slack-dm.sh "<text>"          send it
#   slack-dm.sh --print "<text>"  print the redacted text only
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
dry=0; [ "${1:-}" = "--print" ] && { dry=1; shift; }
[ -z "${1:-}" ] && { echo "usage: slack-dm.sh [--print] \"<text>\"" >&2; exit 2; }
# Key shapes from the global commit gate, plus Slack tokens, bearer headers and key=value pairs.
msg=$(printf '%s' "$1" | sed -E \
  -e 's/AKIA[0-9A-Z]{16}/[redacted]/g' \
  -e 's/sk_(live|test)_[0-9a-zA-Z]{20,}/[redacted]/g' \
  -e 's/sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}/[redacted]/g' \
  -e 's/gh[pousr]_[0-9A-Za-z]{30,}/[redacted]/g' \
  -e 's/AIza[0-9A-Za-z_-]{35}/[redacted]/g' \
  -e 's/xox[abposr]-[0-9A-Za-z-]{10,}/[redacted]/g' \
  -e 's/-----BEGIN [A-Z ]*PRIVATE KEY-----/[redacted]/g' \
  -e 's/([Bb]earer )[A-Za-z0-9._~+\/=-]{16,}/\1[redacted]/g' \
  -e 's/((api[_-]?key|secret|token|password|passwd)["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"']?)[^"'"'"'[:space:]]{8,}/\1[redacted]/gI' \
  | cut -c1-3000)
# The markers fence the text for the sender model; text must not close the fence early.
msg=${msg//>>>/> > >}
msg=${msg//<<</< < <}
[ "$dry" = 1 ] && { printf '%s\n' "$msg"; exit 0; }
cd /tmp && claude -p --model claude-haiku-5-5 --allowedTools mcp__claude_ai_Slack__slack_send_message -- \
  "Send exactly the text between the markers as a Slack DM using slack_send_message with channel_id U0919EQ142Y. Do nothing else. Reply SENT when done.
<<<
$msg
>>>"
