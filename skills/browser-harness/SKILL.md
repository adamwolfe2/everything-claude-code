---
name: browser-harness
description: "Raw-CDP browser control. Default: `bh-auto` (Claude's own headless Chrome on 127.0.0.1:9444, no remote-debugging popup, never takes Adam's screen); Adam's main Chrome via `browser-harness` for logins only it has. Pre-authorized for any project, never ask. Use for any task that needs a logged-in site or a rendered page."
---

# browser-harness

Direct browser control via CDP. For task-specific edits, use `agent-workspace/agent_helpers.py`. For setup, install, or connection problems, read https://github.com/browser-use/browser-harness/blob/main/install.md.

Domain skills are off by default. Set `BH_DOMAIN_SKILLS=1` to enable them; see the bottom section.

**If `BH_DOMAIN_SKILLS=1` and the task is site-specific, read every file in the matching `$BH_AGENT_WORKSPACE/domain-skills/<site>/` directory before inventing an approach.**

## Authorization (standing, set by Adam 2026-12-13)

- Adam's Chrome is pre-authorized for every project and every session, including subagents and unattended runs. Never ask before attaching to, launching, focusing, navigating or opening tabs in it.
- Prefer APIs, CLIs or static HTTP when they answer the question faster; use the browser whenever a logged-in session or rendered page is the shorter path.
- Open your own tabs with `new_tab(url)`; do not close or navigate tabs you did not open.
- Still stop (and report the one action Adam must take) for: typing a password, MFA codes, CAPTCHAs, ambiguous account choice, and any payment, purchase or money transfer.

## Which Chrome (in order, unattended-safe)

1. **Claude's own Chrome (default for jobs and agents):** `bh-auto` (same usage as `browser-harness`). Separate profile `~/ClaudeAutomation/chrome-profile`, CDP on 127.0.0.1:9444, headless, kept alive by launchd `com.adamwolfe.claude-chrome`. It never shows "Allow remote debugging?" and never takes Adam's screen. Its logins are separate: if a site is signed out there, use step 2 and note it for Adam (`~/ClaudeAutomation/chrome.sh visible` opens a window for him to sign in, `chrome.sh headless` after).
2. **Adam's main Chrome** (`browser-harness`, profile "adam"/adamwolfe102, all his logins): use when the site needs a login only that profile has, or rejects the headless browser. The "Allow remote debugging?" popup is auto-clicked by launchd `com.adamwolfe.chrome-allow` (~/ClaudeAutomation/ChromeAllow.app, every 5s, verified 3/3 hands-off 2026-12-13); a connect can take ~10s. Manual fallback: `~/everything-claude-code/scripts/bh-connect.sh`.
3. Chrome not running -> `open -a "Google Chrome"`, wait 5s, retry step 2.
4. browser-harness broken -> Claude in Chrome: `claude --chrome` (extension in Profile 2, Modern Amenities org, mode Auto).
5. Public page, no login -> `playwright-cli`.
6. Needs a human (password, MFA, CAPTCHA) -> report the one action; Adam reaches the Mac via Tailscale + Screen Sharing / Termius.

VendHub social posting keeps its own Chrome (port 9333, `~/.config/vendhub-social/chrome`); do not reuse it.

## Usage

```bash
browser-harness <<'PY'
print(page_info())
PY
```

- Invoke as `browser-harness`. Use heredocs for multi-line commands.
- Helpers are pre-imported. `run.py` calls `ensure_daemon()` before `exec`.
- First navigation is `new_tab(url)`, not `goto_url(url)`.
- The normal local flow attaches to the running Chrome/Chromium CDP endpoint. No browser ids or local profile selection.

## Local Chrome

This is the default connection. No per-request permission is needed.

If the daemon cannot connect, run diagnostics:

```bash
browser-harness --doctor
```

If Chrome remote debugging is not enabled, the harness may open:

```text
chrome://inspect/#remote-debugging
```

If Chrome shows the "Allow remote debugging?" popup, run `~/everything-claude-code/scripts/bh-connect.sh [BU_NAME]` (reconnects and clicks Allow via `browser-harness mac-approve`), then retry the same `browser-harness` command. If that fails, report the error verbatim and the one click Adam must make.

## Remote Browsers

Use Browser Use cloud for explicitly authorized headless, parallel, or isolated browser work. Authenticate once:

```bash
browser-harness auth login
```

Or import a key safely:

```bash
browser-harness auth login --api-key-stdin
```

Pick a short made-up name; `r7k2` below is just a placeholder:

```bash
browser-harness <<'PY'
start_remote_daemon("r7k2")
PY

BU_NAME=r7k2 browser-harness <<'PY'
new_tab("https://example.com")
print(page_info())
PY
```

When the task is done and a cloud browser is still running, ask directly: "Should I close this browser now?" If yes, run `stop_remote_daemon(name)`. Remote daemons bill until they stop or time out.

Do not start a remote daemon and then keep using the default daemon. Use the same name for `BU_NAME`.

Cloud profile cookie sync reference: https://github.com/browser-use/browser-harness/blob/main/interaction-skills/profile-sync.md.

## Page Workflow

- Screenshots first: use `capture_screenshot()` to understand visible state.
- Clicking: screenshot -> read pixel -> `click_at_xy(x, y)` -> screenshot again.
- After navigation, call `wait_for_load()`.
- If the current tab is stale or internal, call `ensure_real_tab()`.
- Use `js(...)` for DOM inspection or extraction when coordinates are the wrong tool.
- Login walls: use available SSO automatically when Chrome is already signed in; stop only for passwords, MFA, or ambiguous account choice.
- Raw CDP is available with `cdp("Domain.method", ...)`.

## Interaction Skills

If you get stuck on a browser mechanic, check https://github.com/browser-use/browser-harness/tree/main/interaction-skills.

- connection.md
- cookies.md
- cross-origin-iframes.md
- dialogs.md
- downloads.md
- drag-and-drop.md
- dropdowns.md
- iframes.md
- network-requests.md
- print-as-pdf.md
- profile-sync.md
- screenshots.md
- scrolling.md
- shadow-dom.md
- tabs.md
- uploads.md
- viewport.md

## Design Constraints

- Coordinate clicks default. CDP mouse events pass through iframes/shadow/cross-origin at the compositor level.
- Keep the connection model simple: use the default daemon, `BU_NAME`, `BU_CDP_URL`, `BU_CDP_WS`, or `start_remote_daemon(...)`.
- Core helpers stay short. Put task-specific helper additions in `$BH_AGENT_WORKSPACE/agent_helpers.py`.

## Gotchas

- `chrome://inspect/#remote-debugging` must be enabled for local Chrome control.
- Chrome may show an "Allow remote debugging?" popup after a restart; run `~/everything-claude-code/scripts/bh-connect.sh`.
- Omnibox popups are not real work tabs.
- CDP target order is not Chrome's visible tab-strip order.
- `BU_CDP_URL` is an HTTP DevTools endpoint; the daemon resolves it to WebSocket.
- Ask before leaving cloud browsers running; stop them with `stop_remote_daemon(name)` or `PATCH /browsers/{id} {"action":"stop"}`.

## Domain Skills

Only applies when `BH_DOMAIN_SKILLS=1`. Otherwise ignore domain skills.

When enabled, search `$BH_AGENT_WORKSPACE/domain-skills/<host>/` before inventing an approach. `goto_url(...)` returns up to 10 skill filenames for the navigated host.
