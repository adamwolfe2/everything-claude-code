---
description: Run this repo's own checks (from AGENTS.md) and report each exit code with real output. Required before every commit.
---
# /verify

1. Find the checks: the "Checks" lines in this repo's `AGENTS.md` (or `CLAUDE.md`). None listed -> use package.json scripts that exist, in this order: typecheck, lint, test, build. Say which you picked and add the line to AGENTS.md.
2. Run each check as its own Bash call with no pipes (`| tail`, `| grep` hide failures). Checks are excluded from rtk; for anything else use `rtk proxy <cmd>`.
3. Read the exit code of every call. Non-zero = FAIL, whatever the text says.
4. Report one line per check: `<cmd>  exit <n>` plus the last ~15 lines of real output for any failure. Then `VERIFY: PASS` only if every exit code is 0.
5. FAIL -> stop; fix the root cause (`systematic-debugging`), never weaken a test, then re-run /verify.

`$ARGUMENTS`: `quick` = typecheck only; a script name = just that check.
