# Harness audit: ranked action plan (2026-12-13)

Source: a verified audit across 4 dimensions (failures, skills, context, ops). 47 findings: 30 confirmed, 17 partial, 0 refuted. Where a finding was only partly right, the corrected version is used below.
Travel deadline: everything in section 2 must be done before **2026-12-23**.

Shared-checkout caution: the main session has uncommitted edits in `config/global/CLAUDE.md` and `rules/code.md` (browser-harness fix). Every edit below to those two files touches only the named line or clause. Commit them separately.

---

## Status (updated 2026-12-13, end of session)

**Done:** browser no-ask + popup auto-approve (cb65b57) · rtk excludes, job/stale alerts, route-log redaction (ff13451) · router fixes (9fea00e) · /verify rewrite, safe-feature-slice caller step, 20 unused tools deleted (154314d) · realos CLAUDE.md -> AGENTS.md (realos #287) · disk 5 -> 32 GiB (175 worktrees) · invoice-sync deps + cleanup protection · rize/evolve/Aside/crontab jobs paused · vendhub.md PROD fix · MEMORY index fixes.
**Skipped (verified unnecessary):** CLAUDE_CONFIG_DIR pinning (jobs auth fine under launchd); rize "or {}" fix (would hide a lapsed-subscription error).
**Adam:** authrestart update + disable auto installs + AC/lid open · Login Items: add Paseo + Tailscale, remove Aside · iPhone Tailscale (offline 14d) · Mercury sign-in · rotate 2 Anthropic + 2 OpenAI keys from routing log · Meta System User token · GitHub report PAT · VendHub posts in review · Rize subscription decision · Claude in Chrome "act without asking".
**Still open:** autopilot mod 2 pre-existing test failures (ui.render tree element) · research-queue archive · memory diary trims · repo AGENTS.md check lines (vending-website, evpdx-demo) · projects.json registrations · README hooks section · evals for actions 1/5/8.

## 1) Top 10 actions (ranked by impact / effort)

### 1. Stop checks from passing when they actually failed (rtk, `| grep`, `diff`)
- **Why:** 13 logged mistakes are this class (mistakes.jsonl rows 33, 38, 48, 53, 89, 114, 145, 184, 195, 207, 236, 246, 303). Two of them (#246, #303) came after the prose rule landed on 09-26. Reproduced today on rtk 0.37.2: `rtk config` shows `exclude_commands = []` and no config file. Plain `diff` on two different files prints `[ok] Files are identical` and exits 0, while `rtk proxy diff` exits 1. rtk also printed the wrong `git log` SHA in ~/vendhub. In register.tsx:596-603 a piped vitest whose grep exits 0 resets `s.edits` as if the run were green.
- **Fix:**
  - Create `~/Library/Application Support/rtk/config.toml` with `[hooks] exclude_commands` for vitest, jest, tsc, next build, npm/pnpm build and test, playwright, git diff, git log, gh pr checks, diff and cmp. Dry-run one excluded command through `rtk hook claude` first, because rtk rejects "trivial" patterns.
  - Add `diff` and `cmp` to the unsafe list in `config/global/RTK.md`.
  - In register.tsx:596-603, skip the green-reset (or deny) when CHECK matches and the command has `|` or `;` without `set -o pipefail`.
  - Close the 9 rtk items in research-queue.md (lines 65, 81, 106, 110, 115, 174, 235, 276, 396) as superseded.
  - Add an eval case for a piped check.
- **Effort:** S · **Dimension:** failures + skills

### 2. Install the staged macOS update now, then block automatic installs until Adam is back
- **Why:** `fdesetup isactive` = true. AutomaticallyInstallMacOSUpdates = 1, CriticalUpdateInstall = 1, and a 15G update is already staged. The Mac is on battery (99%, discharging), and the battery profile sleeps after 1 minute with womp 0. Any reboot, power loss or crash leaves the Mac at the FileVault unlock screen, which no remote tool can get past. The phone (iphone181) was last seen on tailscale 14 days ago.
- **Fix:** While Adam is home, install the staged update with `sudo fdesetup authrestart`. Then turn off automatic macOS updates and Security Responses, keep the Mac on AC with the lid open (or `sudo pmset -a disablesleep 1`), and test the full phone path over cellular.
- **Effort:** S · **Dimension:** ops

### 3. Renew the credentials that expire around the trip
- **Why:** The Meta ad token expires about 12-28 (vending-website.md:724: a 60-day user token, "Permanent fix pending: System User token"). The GitHub report PAT expired 12-11 (vendhub-website.md:229), and its Keychain item was last changed 11-12, so it was never rotated. The Wesley domain item was wrong: it was renewed on 12-07.
- **Fix:**
  - Meta: create a System User token, set it in vending-website prod with `vercel env`, redeploy, and run one spend sync.
  - GitHub: create a new PAT for `GITHUB_REPORT_TOKEN` (90 days, or get the fine-grained token approved), update Keychain and Vercel, and confirm one Studio report contains PR data.
- **Effort:** S · **Dimension:** ops

### 4. Disk is at 99%: remove landed worktrees safely
- **Why:** `df` shows 6.0 GiB free of 460 GiB. There are 344 worktree dirs in `~`, and 144 of them are clean and already landed. The predicted 60 GB gain is too high. pnpm worktrees (~/vendhub, 26 of them) use APFS clones, so deleting them frees little (11 worktrees freed only about 4 GB on 12-11). The npm repos (vendhub-website with 84 worktrees, sendmore, vending-website) free real space: the sample worktree had 993M of node_modules.
- **Fix:** Run the 4-step script with two guards added before step 3:
  1. Skip every worktree that another dir symlinks into: `find ~ -maxdepth 2 -name node_modules -type l -exec readlink {} \;`. This protects coaching-monthly and audit-staging-1122.
  2. Run the removals as one command per repo. The classifier blocks a single combined delete.
  - Then run `pnpm store prune` and check `df` again. Remove the orphan `~/vw-r2-a11y` (30M; its gitdir is gone).
- **Effort:** S · **Dimension:** ops

### 5. Warn about stale checkouts when a session opens, and read AGENTS.md from origin
- **Why:** ~/vendhub's main checkout is 10,164 commits behind origin/main and 10,238 behind origin/staging, and it is dirty. Other main checkouts are far behind too: vendhub-website 1009, vp-webinars 744, campus-gtm 605, campaign-intelligence-dashboard 579 (and it has no AGENTS.md at all), sendmore 564. mistakes.jsonl:294 records "PR #222 on a main that was 43 commits stale". Neither session-start.js nor the autopilot session.start handler runs any git command.
- **Fix:**
  - In `scripts/hooks/session-start.js`, and only inside a git repo, run `git fetch -q --no-tags` with a 5s timeout, then `git rev-list --count HEAD..@{u}`. Print one `[stale] N behind, dirty: yes/no` line.
  - Change `config/global/CLAUDE.md` line 23 (Session open): fetch first; if HEAD is behind origin/<default>, read AGENTS.md and the latest spec through `git show origin/<default>:<path>` and say how far behind it is.
  - Add an eval case.
- **Effort:** S · **Dimension:** failures + context

### 6. Commit the 66 uncommitted harness paths
- **Why:** On branch harness/red-tier-autonomy (HEAD 69ef91e), 26 files are modified (+765/-121) and 40 are untracked. They include skills in active use, the routes that point at them, and the live `post_daily.py` social-posting fix. None of this is backed up, and the edits in actions 7-9 depend on it.
- **Fix:** Add `__pycache__/` to .gitignore. Re-dump projects.json with `ensure_ascii=False` to remove the 9 `—` escapes. Commit in 3 batches: (1) Adam-authored skills, commands and routes; (2) the vendored marketing and impeccable additions; (3) the post_daily.py fix and settings-env.json. Leave CLAUDE.md and rules/code.md to the main session.
- **Effort:** S · **Dimension:** skills

### 7. Fix the router's misroutes
- **Why:** Counted over 1206 routed prompts since 10-14 (top hint / any match):
  - "overnight" 70/103 goes to the harness-only `/overnight`, which has 0 uses.
  - "deep-research" 30/40 points to a `/deep-research` command that doesn't exist.
  - "multi-repo" 13/15 points to a tool that was never built.
  - The bare "launch" and "gtm" patterns send 97/118 prompts to marketing-launch.
  - tier1 (236/245) is the 4th route, and array order decides which route wins.
- **Fix:** In routing.json:
  - Overnight route goes to `mcp__autopilot__run action=away`. Keep `/overnight` only for "harness overnight".
  - Deep-research goes to `anthropic-skills:deep-research`.
  - Delete the multi-repo route.
  - Remove "launch" and "gtm" from marketing-launch.
  - Remove bare "outreach" from marketing-email (routing.json:181).
  - Point the build-broken route at "build-error-resolver agent".
  - In register.tsx:488, sort `matched` by the length of the longest matching pattern before taking `[0]`.
- **Effort:** S · **Dimension:** skills

### 8. safe-feature-slice (256 uses): one spec location, a sibling-caller step, and real fixtures
- **Why:**
  - 11 mistakes are a guard added at one call site while sibling routes were missed (rows 1, 5, 19, 36, 46, 52, 76, 157, 192, 222, 298). safe-feature-slice has no step to list callers, but logic-ripple:175 already has the wording.
  - The skill writes to `plans/<slug>/` while CLAUDE.md and the planner use `.claude/specs/`. sendmore has 237 specs and 1 plans dir.
  - Several skills route to feature-orchestrator, feature-graph-plan, feature-intake-grill and grill-me, none of which are installed.
- **Fix:**
  - In safe-feature-slice/SKILL.md, change lines 71-114 to `.claude/specs/YYYY-MM-DD-<slug>.md`.
  - Add a required step, reusing logic-ripple's step-1 wording: list every caller of the resource or helper (list and [id] routes, server actions, crons, webhooks, external callers), paste the list into the spec, and add a test that fails when an unguarded route appears.
  - Add a checklist line for integration slices: commit a redacted real captured response as the test fixture, and treat hand-written third-party fixtures as a review failure.
  - Delete skills/thin-slice-plan (0 uses).
  - In code-review/SKILL.md (346, 424) and issue-fix-strategy (SKILL.md 93, 100, 175, 194, 209, and its README), repoint the missing-skill routes to safe-feature-slice or /plan.
  - Record the local patch in skills/VENDORED.md.
  - Add an eval case for the sibling-route miss.
- **Effort:** S · **Dimension:** failures + skills

### 9. Rewrite /verify (126 uses) to run the repo's own checks and report exit codes
- **Why:** commands/verify.md is a generic ECC checklist. It never reads AGENTS.md and never mentions exit codes or `rtk proxy`. verification-loop (0 uses) duplicates it with `| tail -20` and `| head -30` pipes, which is exactly the class in action 1. /verify can't be deleted, because the Bash tool's instructions require it before every commit.
- **Fix:**
  - Rewrite commands/verify.md in about 10 lines: read the check commands from the repo's AGENTS.md, run each one with `rtk proxy`, report each exit code and paste the real output tail.
  - Delete skills/verification-loop.
  - In cap/SKILL.md, skip re-running checks when /verify passed on the same HEAD and tree in this session, or make `cap verify` call /verify.
  - Prerequisite: the AGENTS.md check lines in section 4.
- **Effort:** S · **Dimension:** skills

### 10. Fix LeaseStack's context and the VendHub PROD/staging memory contradiction
- **Why:**
  - realos CLAUDE.md is 138 lines of RTK boilerplate with 0 mentions of AGENTS. Claude never sees the DIRECT_DATABASE_URL=PROD, shared DATABASE_URL and ILIKE gotchas in AGENTS.md lines 28-30. AGENTS.md also names a `dual-review` skill that doesn't exist, and line 22 lists no checks.
  - vendhub.md lines 52, 63 and 72 say the vendhub-ro MCP points at STAGING, while line 192, MEMORY.md and vendhub-ro-mcp-is-not-staging.md say PROD (xxndqfrlcuenwuiifmxn). Reading the wrong one could put prod writes or reads in the wrong place.
- **Fix:**
  - realos: replace CLAUDE.md with `@AGENTS.md`. Delete AGENTS.md line 1 (`@~/.codex/AGENTS.md`), since Claude must not import that 286-line Codex file. Change `dual-review` to `parallel-review`. Change line 22 to `Dev: pnpm dev · Checks: pnpm typecheck && pnpm lint && pnpm test · Build: pnpm build · Ship: cap`.
  - vendhub.md: remove "vendhub-ro MCP" from the staging clauses on lines 52, 63 and 72, and append `(vendhub-ro MCP = PROD xxndqfrlcuenwuiifmxn, verified 11-11; see vendhub-ro-mcp-is-not-staging.md)` to line 52.
- **Effort:** S · **Dimension:** context

---

## 2) Before-travel checklist (done by 2026-12-23)

### Claude can do
- [ ] Action 1: create the rtk exclude config and patch the register.tsx green-reset.
- [ ] Action 4: worktree cleanup with both guards, then `pnpm store prune` and a `df` re-check.
- [ ] Action 6: commit the harness in 3 batches.
- [ ] invoice-sync has failed daily since 12-06 (exit 1, missing tsx): run `cd ~/am-collective-os && npm ci`, kickstart the job, and confirm exit 0.
- [ ] disk-cleanup runs on 01-01 at 12:00 and will delete the campaign-os node_modules that wholesail-scorecard runs from. Turn `PROTECT` in ~/bin/disk-cleanup.sh into a list (everything-claude-code, am-collective-os, campaign-os) checked in a loop, or move the plist Day to 10. Run `--dry-run` now.
- [ ] Add `export CLAUDE_CONFIG_DIR=$HOME/.claude-aims` after the PATH line in daily-digest.sh, weekly-evolve.sh, ~/bin/vendhub-blog-drafter and vendscout-feedback/run.sh. Kickstart each one and check for exit 0. The blog drafter has a post scheduled for 12-16.
- [ ] Add one Slack alert line to an existing daily job that fires when vendhub-social-post or invoice-sync last exited non-zero.
- [ ] logRoute (register.tsx:256-265) writes `prompt.slice(0,120)` without redaction. Add a regex mask for sk-, ghp_, xox, AKIA and JWT shapes, and scrub the 5 matching lines in routing-log.jsonl without printing the values.
- [ ] Boot out `claude-harness-evolve` for the trip, since 3 straight weeks shipped 0 of 3 proposals. Make `claude-digest` weekly.
- [ ] Dead jobs: boot out and delete the `at.studio.*` plists and `com.omnara.daemon.plist.bak-2026-09-25`. Fix rize line 468 to `(d.get('data') or {}).get('timeEntries')`. Remove the attention-pipeline `overnight-tick.sh` crontab line (last tick 07-08, all .done markers present).
- [ ] Action 5: add the session-start stale warning.

### Adam must click
- [ ] Action 2: install the staged update with `sudo fdesetup authrestart`, turn off automatic macOS and Security Response installs, run `sudo pmset -a disablesleep 1` (or stay on AC with the lid open), and test the phone path over cellular.
- [ ] Action 3: create the Meta System User token in Business Manager. Claude can set the env and redeploy once it exists, and can drive Business Manager with browser-harness only with Adam's OK, since it takes over his screen.
- [ ] Action 3: create the GitHub PAT (or approve the fine-grained one). Claude updates Keychain and Vercel.
- [ ] Rotate any live key among the 5 routing-log hits, plus the EmailBison super-admin key (no rotation record exists).
- [ ] VendHub social: 22 queued posts are in "review" and won't post. Approve a 16-day batch in Studio, or turn daily posting off with the vendhub-social-post off switch. Agents may not approve posts.
- [ ] Choose which phone stack to keep (Paseo, Omnara, Happier or OpenClaw) before anything is booted out. ~/bin/claude is the Omnara router.
- [ ] When no session is open in a repo, OK switching its stale main checkout back to the default branch and fast-forwarding it (vendhub, vendhub-website, vp-webinars, campus-gtm, campaign-intelligence-dashboard, sendmore, am-collective-os, realos). Claude runs the commands.

---

## 3) Delete / merge list

**Skills** (all 0 uses since 10-14 unless noted)
- verification-loop, thin-slice-plan, continuous-learning, strategic-compact, tdd-workflow (keep /tdd -> tdd-guide)
- Empty dirs: skills/learned (empty since 06-01) and skills/security
- Remove the `continuous-learning` override

**Commands**
- learn, evolve, prune: they call the missing `instinct-cli.py` or write to the empty skills/learned. Also strip the /learn, /prune and /evolve lines from evolve-skills.md (10, 33, 163-164), digest.md:50, stats.md:62 and health.md:91.
- code-review.md: shadowed by skills/code-review
- setup-pm, checkpoint, test-coverage, eval, caveman-stats (caveman isn't installed), build-fix (repoint its route first, see action 7)
- multi-execute: depends on the missing codeagent-wrapper and gemini-3-pro-preview. Remove its mentions in README.md, digest.md and evolve-skills.md.
- e2e.md (10.5K)

**Agents**
- Delete ceo.md, doc-updater.md and e2e-runner.md (0 dispatches in 90 days) and remove their mentions in README.md and examples/user-CLAUDE.md. This replaces the conflicting suggestion to downgrade them.
- Keep planner, tdd-guide, architect and refactor-cleaner, which routing.json references (lines 43, 173).

**Harness files**
- `hooks/hooks.json`: retired legacy file. First repoint tests/hooks/hooks.test.js:241-260 to config/hooks.json and fix harness-audit.md:77, then delete it.
- `AUTOPILOT.md`: referenced nowhere, says 17 projects (there are 74) and 4 eval tasks (there are 9). `git rm` it.
- `scripts/hooks/context-budget.js`: unwired dead code.
- `scripts/hooks/ui-gate.js` (13K), plus the ui-gate pack and its references in projects.json (lines 251, 474, 658-659).
- projects.json: remove the tbgc and portal-intake entries.
- settings.json skillOverrides, in all 3 accounts: remove the stale keys agent-architecture-audit, cap-ecc, cost-aware-llm-pipeline, deployment-patterns, project-guidelines-example and thermo-nuclear-code-quality-review. Keep dataviz.

**Memory dir** (`~/.claude-aims/projects/-Users-adamwolfe/memory/`)
- `.MEMORY.md.bak-2026-09-11`, `MEMORY.md.original.md`, `MEMORY.original.md`, `.impeccable/`, `.playwright-cli/`
- Orphans: index or delete feedback_no_dark_theme.md, feedback_env_vars.md and vendcfo-ai-plan.md. Keep vendhub-dev-only.md, which other notes link to.
- Archive the TBGC, Wholesail template, AudienceLab and MA Framer cutover index lines to references.md `## Archive`.

**Repos**
- vp-webinars: `git rm` the 4 dated handoffs and point the 18 HANDOFF.md references at AGENTS.md or the latest spec.
- ~/vendhub: delete the untracked AGENTS.md (08-27, diverged from the team's rules), or replace it with a symlink to CLAUDE.md.

**Worktrees and branches**
- About 142 clean, landed worktrees in `~`, after the action 4 guards.
- Orphan ~/vw-r2-a11y.
- 99 dirty worktrees need a decision:
  - landed: 67 + 9 detached
  - no-pr: 18 + 1 detached
  - open-pr: 3
  - closed-pr: 1
  - The 18 scratch-only ones can go with `--force` after copying out any `.claude/specs` or `HANDOFF.md`.
- Harness: `git worktree remove` the 6 merged ~/ecc-worktrees (chore/context-trim, feat/ui-gate, feat/verify-gate, fix/codex-lane, fix/eval-coverage, fix/hook-layer). Then `git branch -d` those 6 plus the 4 merged worktree-wf_* branches.
- Decide on the 4 unmerged branches: evolve/context-budget-turn-recal-peakctx, evolve/subagent-git-guard, evolve/verify-honesty, harness/catchup-lesson.

**Merge**
- research-queue.md has 367 open items and 0 ever checked. Archive everything before 12-01, delete the 101 "ONE optimization" and 21 "Flags:" lines, move product items to each repo's backlog (the 2 LeaseStack P0s at lines 37-38 already shipped as realos #143 and #144), and keep about 10 harness items. Merge the 4 autopilot-codex duplicates (lines 531, 589, 675, 697).
- MEMORY.md: merge lines 141 and 184 (api-spend and subscription-not-api-cost) into one line, and merge the 3 SendMore lines into one Textsetter line.

---

## 4) Context file edits

**config/global/CLAUDE.md** (touch only these lines; the main session has edits in flight)
- l23 Session open: fetch first; if behind, read AGENTS.md and the spec via `git show origin/<default>:<path>` and say how far behind (action 5).
- "Done means", the e2e sentence: add `env change = a real call through the deployed route in every target env; never read vercel env pull/env ls values; never pipe stdin to vercel env add`. Trim l45 to the push reminder.
- l49 memory rule: `detail in <project>.md as a Current state block (<=60 lines) edited in place; shipped history lives in git/specs`.
- Context-budget wording: change "hook" to "autopilot budget note".

**config/global/RTK.md**
- Add `diff` and `cmp` to the unsafe list (action 1).

**rules/code.md**
- l10, first clause only: `Spawn subagents only when Adam asks, or for the parallel-review lane before /cap and for workflows he opted into;`. Keep the rest of the line, including the browser fix.
- Add: `Never treat a full page or a stopped cursor as complete; page ordered by a unique key until a short page or assert the count; a zero from an external API is an error until a known-good probe says otherwise.` (PostgREST 1000-row cap; mistake rows 10, 148, 178, 226, 242, 243, 253)

**MEMORY.md (index)**
- l34: dead link to amcollective.md. Change it to `- AM Collective Admin Portal — ~/amcollective · master admin hub, complete (auth notes: project_amcollective_auth.md)`, or create the file. Do not point it at the auth note as an overview.
- Delete l145 (duplicate roseline-coffee link).
- Finish or trim the cut-off descriptions at l16, 47, 54, 65, 116, 140 and 141.
- Move project lines out of the preferences section, and move the VendHub step-away line up under the VendHub entries.
- l148 EVPDX: `prod = origin/main (Vercel)`. 15e399a is 110 commits old.
- l83-85: `Textsetter (ex-SetMore/Send More) — ~/sendmore · rebrand pending, no commits since 11-13, see sendmore-rebrand-trademark.md`.
- l62: drop `subset fonts LIVE 10-30`. l29: drop `live 09-23`.
- l115: `Adam merges ~/vendhub app PRs; own vendhub-website PRs: merge when green + CodeRabbit clear`.
- l130: `~/vendhub PRs target staging; ~/vendhub-website PRs target main`.
- Delete l127 (it repeats the global model-tiering line).

**Memory topic files**
- vendhub.md l52, 63, 72: the PROD fix (action 10).
- feedback-api-spend.md, new first body line: `Superseded 12-05 on cost wording: size runs in agent count / subscription share, never dollars (feedback-subscription-not-api-cost.md).`
- references.md: remove the dead link at :64 (admin-api-dashboard-prompt.md) and only the Aside sentence at :104.
- Trim 9 diaries once to a current-state header (paths, prod URL, live branch, open asks, durable gotchas): mentor126-dashboard 1122 lines, sendmore 929, campusgtm 909, leasestack 769, vending-website 763, campaign-os 611, vp-webinars 474, vendhub-website 443, cursive 434. Effort M.

**Repo AGENTS.md**
- realos: action 10.
- vending-website: `## Checks: npm run typecheck && npm run lint && npm test (npm run check:launch before launch work)`.
- evpdx-demo, below the Next.js block: `# EVPDX`, prod = origin/main on Vercel, `Checks: pnpm lint && pnpm test && pnpm build`.
- everything-claude-code: add `worktree done = git worktree remove`.

**Harness docs and config**
- README "Hooks" section: list the 13 real hooks and name config/hooks.json + scripts/apply-hooks.mjs as the source. README:72 is wrong.
- commands/harness-audit.md:77: change to config/hooks.json.
- commands/morning-briefing.md:28-30: extend the existing CI section to flag any repo whose latest default-branch run is not success, is startup_failure, or is older than 7 days. Do not add a second CI section.
- projects.json: add ~/vendhub-website (jira only, no vendhub-db), ~/cursive-app (repoint the cursive entry from ~/cursive-project/cursive-work), ~/vp-webinars, ~/aletto-dashboard and ~/evpdx-demo with `stack` set. Then run `packs sync`.
- skillOverrides in ~/.claude, ~/.claude-aims and ~/.claude-ma settings.json (3 separate files, not symlinks): set `name-only` for the 11 marketing skills, gsap-* except gsap-core, transitions-polish, transitions-ui-generation and dj-*.
- Agent frontmatter: `model: sonnet` on build-error-resolver, refactor-cleaner and tdd-guide. Keep reviewers, planner and architect on opus.

---

## 5) Remaining findings (not covered above)

- **Env present treated as working** (failures, medium, partial): use the "Done means" clause in section 4. No new rule. No env-class mistake has been logged since 11-04.
- **Phone width never auto-checked** (failures, medium, partial): add a second autoScreenshot at 390x844 next to the 1440x900 one (register.tsx:284) and name both paths in the note.
- **`cat >` overwrites test suites** (failures, medium, partial; rows 113, 218, 256): add a Bash-only deny in register.tsx for a `>`, `tee` or `printf >` onto an existing `*.test.*` or `*.spec.*` file (checked with `$.fs.stat`), with the message "file exists; Read and Edit it instead". The Write tool already refuses unread overwrites.
- **Learning loop collects but doesn't prevent** (failures, medium, partial): 320 mistakes vs 17 evals, and the last baseline is 11-12. The "ONE optimization" lines come from a scheduled job outside the repo, not from digest.md. Find it (cloud scheduled tasks or launchd) and make it mark an existing item instead of appending. Add evals for actions 1, 5 and 8 and the test-overwrite guard.
- **mistakes.jsonl malformed** (failures, low): append-mistake.js should exit 1 with usage when any argument starts with `--`. Drop the 6 flag-literal rows (85, 86, 87, 138, 199, 206). Optionally limit tags to about 10 classes.
- **Vendored drift** (skills, low, effort M): add skills/VENDORED.md with each family's source repo and commit, plus the line-3 description trims on the 5 vanderhaka skills. In the marketing skills, replace references to emails, ab-testing, sales-enablement and seo-audit with cold-email, cro, competitors and seo-stack, or drop them.
- **Context-budget thresholds too high** (ops, medium, partial): either lower `SOFT_READS` to 100_000_000 in register.tsx:27-30 (the 286M-read session never trips the soft limit), or reject the idea and stop /digest from re-proposing it.
- **Evolve proposals unshipped** (ops, medium): review only evolve-2026-12-13.md and archive the 17 older reports.
- **CI dead or red for weeks** (failures, low): the morning-briefing edit in section 4. Rows 194, 267 and 271.

---

## 6) Refuted or corrected claims (one line each)

No finding was fully refuted. These sub-claims were wrong:
- Wesley domain expiring: already renewed 12-07 (Wix shows Dec 1, 2027).
- "Opus 4.6" in vendored skills: example content only and selects no model. Leave it.
- "No context-budget mechanism registered": the autopilot mod computes and injects it. Only context-budget.js is dead.
- "morning-briefing has no CI check": it has one at lines 28-30. Only the stale/startup_failure gap is real.
- "About 60 GB recoverable from worktrees": overstated, because pnpm APFS clones free little.
- "Guard the Write tool against test overwrites": redundant. Write already refuses unread overwrites.
- "digest.md writes the ONE optimization lines": no. The producer is a scheduled job outside the repo.
- "ui-gate retirement caused the aletto mobile fixes": those commits came first (09-29). ui-gate never covered vendhub-website.
- "Delete hooks/hooks.json" as-is: that would break hooks.test.js:244-252, so repoint the tests first.
- "vendhub-dev-only.md is an orphan": two notes link to it.
- "Unregistered repos get no packs": they fall through to the `~` entry (jira).
- "~/vendhub HEAD is 8ac371aef": that was an rtk artifact. The real HEAD is a25c203fb.
- "blog-drafter exit 1 = expired login": the log tail shows Code Mode and permission warnings, and the digest ran fine on 12-13.
- realos `CLAUDE.md = @AGENTS.md` alone: that would import the 286-line Codex global file, so line 1 has to go as well.
- MEMORY.md l34 "relink to project_amcollective_auth.md": that note covers auth, not the project.
- "Agents doc-updater/e2e-runner to haiku/sonnet": dropped in favour of deleting them (0 dispatches).
