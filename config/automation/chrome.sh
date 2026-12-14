#!/bin/bash
# Claude's own Chrome: separate profile, CDP on 127.0.0.1:9444 only. A Chrome started with
# --remote-debugging-port on a non-default profile never shows "Allow remote debugging?".
# launchd (com.adamwolfe.claude-chrome) keeps `run` alive: restarts after crash, reboot or login.
#   chrome.sh start    headless (default mode), via launchd
#   chrome.sh visible  normal window for signing in (same profile, so logins persist)
#   chrome.sh headless back to headless
#   chrome.sh stop     stop and keep it stopped
#   chrome.sh status
set -u
DIR="$HOME/ClaudeAutomation"; PORT=9444; LABEL=com.adamwolfe.claude-chrome
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"; FLAG="$DIR/.visible"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
up() { curl -s -m 2 "http://127.0.0.1:$PORT/json/version" >/dev/null; }
kill_ours() { pkill -f -- "--user-data-dir=$DIR/chrome-profile" ; for _ in $(seq 1 20); do pgrep -f -- "--user-data-dir=$DIR/chrome-profile" >/dev/null || return 0; sleep 0.5; done; }
wait_up() { for _ in $(seq 1 30); do up && return 0; sleep 1; done; echo "chrome did not come up on $PORT" >&2; return 1; }
loaded() { launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; }
case "${1:-status}" in
  run)  # launchd entrypoint: foreground, mode from the flag file
    mode=(--headless=new); [ -f "$FLAG" ] && mode=()
    exec "$CHROME" --user-data-dir="$DIR/chrome-profile" --remote-debugging-port=$PORT \
      --remote-debugging-address=127.0.0.1 --no-first-run --no-default-browser-check \
      --disable-background-timer-throttling --window-size=1440,900 ${mode[@]+"${mode[@]}"} about:blank ;;
  start)    rm -f "$FLAG"; loaded || launchctl bootstrap "gui/$(id -u)" "$PLIST"; wait_up && echo "headless on 127.0.0.1:$PORT" ;;
  visible)  touch "$FLAG"; loaded || launchctl bootstrap "gui/$(id -u)" "$PLIST"; kill_ours; wait_up && echo "visible window open: sign in, then run: $0 headless" ;;
  headless) rm -f "$FLAG"; kill_ours; loaded || launchctl bootstrap "gui/$(id -u)" "$PLIST"; wait_up && echo "headless on 127.0.0.1:$PORT" ;;
  stop)     launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null; kill_ours; echo stopped ;;
  status)   up && echo "up ($([ -f "$FLAG" ] && echo visible || echo headless)) on 127.0.0.1:$PORT" || { echo down; exit 1; } ;;
  *) echo "usage: $0 start|visible|headless|stop|status" >&2; exit 2 ;;
esac
