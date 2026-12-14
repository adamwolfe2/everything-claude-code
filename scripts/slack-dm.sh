#!/bin/bash
# One Slack DM to Adam, same headless path as
# ~/ClaudeAutomation/scripts/health.sh. Secrets are redacted before the text leaves the Mac.
#   slack-dm.sh "<text>"          send it
#   slack-dm.sh --print "<text>"  print the redacted text only
set -o pipefail
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
dry=0; [ "${1:-}" = "--print" ] && { dry=1; shift; }
[ "${1:-}" = "--" ] && shift  # text after -- is never read as a flag
[ -z "${1:-}" ] && { echo "usage: slack-dm.sh [--print] \"<text>\"" >&2; exit 2; }
# Key shapes from the global commit gate, plus Slack tokens, bearer headers and key=value pairs.
# Whole PEM blocks first (the body spans lines), then single-line key shapes.
msg=$(printf '%s' "$1" | perl -0pe 's/-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(-----END [A-Z ]*PRIVATE KEY-----|\z)/[redacted]/gs' | sed -E \
  -e 's/AKIA[0-9A-Z]{16}/[redacted]/g' \
  -e 's/sk_(live|test)_[0-9a-zA-Z]{20,}/[redacted]/g' \
  -e 's/sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}/[redacted]/g' \
  -e 's/gh[pousr]_[0-9A-Za-z]{30,}/[redacted]/g' \
  -e 's/AIza[0-9A-Za-z_-]{35}/[redacted]/g' \
  -e 's/xox[abposr]-[0-9A-Za-z-]{10,}/[redacted]/g' \
  -e 's/-----BEGIN [A-Z ]*PRIVATE KEY-----/[redacted]/g' \
  -e 's/([Bb]earer )[A-Za-z0-9._~+\/=-]{16,}/\1[redacted]/g' \
  -e 's/((api[_-]?key|secret|token|password|passwd)["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"']?)[^"'"'"'[:space:]]{8,}/\1[redacted]/gI' \
  | head -c 3000)
# The markers fence the text for the sender model; text must not close the fence early.
msg=${msg//>>>/> > >}
msg=${msg//<<</< < <}
[ -n "$msg" ] || { echo "slack-dm: empty message after redaction" >&2; exit 1; }
[ "$dry" = 1 ] && { printf '%s\n' "$msg"; exit 0; }
# The recipient's Slack member ID lives outside this public repo.
to=$(tr -d '[:space:]' 2>/dev/null < "$HOME/.claude/state/slack-dm-user")
[[ "$to" =~ ^[UW][A-Z0-9]{6,}$ ]] || { echo "slack-dm: put Adam's Slack member ID in ~/.claude/state/slack-dm-user" >&2; exit 1; }
# The sender session loads no mods: no autopilot hooks, no telemetry rows for a non-human prompt.
cd /tmp && claude -p --model claude-haiku-5-5 --settings '{"env":{"CLAUDE_CODE_PLUGIN_DIRS":""}}' --allowedTools mcp__claude_ai_Slack__slack_send_message -- \
  "Send exactly the text between the markers as a Slack DM using slack_send_message with channel_id $to. Do nothing else. Reply SENT when done.
<<<
$msg
>>>"
