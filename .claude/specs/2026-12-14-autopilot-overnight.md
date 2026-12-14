# Autopilot mod: overnight build (2026-12-13 to 12-14)

Status: SHIPPED to `harness/red-tier-autonomy` (pushed). Live in every new session on ~/.claude and ~/.claude-aims.
Opus built each feature on a worktree branch (`mods/overnight-1213`), then Gemini and Opus reviewed it. Every review finding listed below was fixed before the merge.

## Proof
- `claude plugin test .` (mods/autopilot): 72 pass, 0 fail
- `tsc --noEmit` on the mod: exit 0
- `node tests/run-all.js`: 131 pass, 0 fail
- Live headless sessions (real Claude, real hooks):
  - `--no-verify` was blocked.
  - An empty catch was held.
  - The repeat-read guard fired.
  - The "done but unverified" notice appeared.
  - The callers note listed the right files.
  - `seq 1 5000` was trimmed: the full output was saved to ~/.claude/tool-output and the model still answered correctly.
  - live-smoke.sh passed (screenshot plus /audit).
- Pre-commit hook: runs the mod tests plus tsc whenever mods/autopilot is staged. It was shown to block a staged type error.

## The 30 ideas
| # | Idea | Result |
|---|---|---|
| 1 | Bash output trimmer | Done. Output over 12K chars or 250 lines keeps the first 60 lines, up to 40 error lines and the last 60. The full output goes to ~/.claude/tool-output (pruned after 7 days by disk-cleanup). Diffs, cat, jq, gh, curl and JSON are never trimmed. |
| 2 | Session-start card | Done. Shows branch, dirty count, last 3 commits, newest spec status and ahead/behind. Open PRs are not included (/hq shows them). |
| 3 | Lean memory index | Dropped. It would save about 600 tokens a turn but weaken memory recall across projects, which is a bad trade. |
| 4 | Repeat-read guard | Done. Re-reading an unchanged file is denied once. The guard resets after an edit or a compaction. |
| 5 | Smarter compaction | Done. The compaction prompt now says what to keep (task, checks, spec, edited files, exact errors, decisions) and what to drop. |
| 6 | Turn-count nudge | Done. Soft nudge at 200 turns, hard at 400. The read nudges were moved to 100M / 250M. |
| 7 | Idle resume | Done. A chat reopened after more than 1 hour with more than 120K context suggests /next. |
| 8 | Cap large connector results | Done. MCP results over 20K keep the head and tail plus a "re-call with a smaller limit" note. |
| 9 | Cheaper helper model | Done. A general-purpose Agent call with no model now gets Sonnet. Named agents, teammates and resumes are left alone. |
| 10 | Shrink screenshots | Dropped. Saved only ~20% (the API already resizes), bypassed Read permission on the original and was lossy for visual QA. |
| 11 | "Done" check | Done. A notice appears under the answer when "done" is claimed with unverified edits, and the next turn gets a /verify nudge. |
| 12 | Empty catch | Done (held once with a reason). |
| 13 | Weakened tests | Done. Removed asserts and `.skip`/`.only` are held once. |
| 14 | Secrets in tracked files | Done (hard block). Allowed in .env.*, ~/.claude*, git-ignored files and outside any repo. |
| 15 | Risky commits | Done. Blocks `--no-verify`, `commit -n`, staging .env, `add -A` with an untracked .env, and force-push to main. |
| 16 | Hidden exit codes | Done. A pipe hint is shown per pipeline, and skipped when `pipefail` is set. |
| 17 | Background typecheck | Done. tsc runs 20s after TS edits and reports errors in the edited files plus new errors. Main agent only. |
| 18 | Callers first | Done. Editing an exported function lists its callers. Framework names (GET, Page, default) are skipped. |
| 19 | Out-of-scope edits | Done. A warning appears when an edited file is not in the current spec. A finished spec has no scope. |
| 20 | Big diff, no plan | Done. A diff over 400 lines with no fresh spec suggests /plan. |
| 21-22 | Status line | Done. Shows `AIMS 5h X% wk Y%` instead of $. |
| 23 | Spec pane | Done. `/spec` shows the newest spec's checklist and refreshes on change. Boxes are ticked in the file, not automatically. |
| 24 | Routing ignores system text | Done. Task notices and reminders no longer count as Adam typing: they don't stop /away, trigger the "correcting you" note or fire archived-skill hints. |
| 25 | Mod tests on commit | Done (husky pre-commit, plus tsc). |
| 26 | Split the mod file | Partial. Features live in their own files (trim, guards, codeintel, context, notify, spec, prompts). register.tsx is still 764 lines because the engine allows only one module per hook event. |
| 27 | Stop retrying blocks | Done. The second identical permission block within 10 minutes tells Claude to stop and ask Adam. |
| 28 | Slack DM when a wait finishes | Done (in /away only). Capped at 6 an hour; secrets are redacted. The sender session loads no mods. |
| 29 | Slack DM when /away ends | Done. Fixed text with no model-written content, so it can't be prompt-injected. |
| 30 | Weekly mod report | Done. `node ~/everything-claude-code/scripts/mod-report.js` reports fires and saved chars per feature from telemetry. |

## Review findings fixed before merge
- "Done" claims:
  - Unverified-claim reset.
  - False positives on "not done" and on code blocks.
- Away mode is only reset by human prompts.
- Missing `.catch` fail-open on 3 hooks.
- Teammate agents kept their model.
- /clear resets counters.
- Trim:
  - JSON, diffs and single-line output are passed through.
  - MCP results keep the tail.
- Guards:
  - Commit/PR prose is no longer read as commands.
  - Fixed the assert regex, the pipe hint per pipeline, and .envrc/.env.ts handling.
  - Fails open when git can't run.
- Codeintel:
  - /private/tmp paths.
  - Baseline only on a clean tsc exit.
  - Timers cancelled on /clear.
  - Subagent edits skipped.
- Slack DM:
  - Whole private-key blocks are redacted.
  - A `--` separator, so text can't inject `--print`.
  - Byte cap.
  - No raw text in the debug log.

## Risks to watch this week
- Repeat-read deny may annoy you when a file changed outside Claude (another session or a formatter). It denies only once, so a second read goes through.
- Trim saves full output to disk. If Claude needs the middle, it reads the saved path, which costs one extra call.
- The secrets guard is regex-based. A false block shows the reason; a false allow is possible for unusual key formats.
- The Slack DM path has not sent a real DM overnight (dry runs only, to avoid messaging you at night). Test it with `/notify hello`.

## Check the savings
`node ~/everything-claude-code/scripts/mod-report.js` (after a few days of use).
