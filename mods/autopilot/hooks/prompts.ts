// Long prompt texts the mod sends; kept apart so register.tsx stays readable.

export const MISTAKE_NOTE =
  '[mistake-log] This looks like a verified bug fix. Run /log-mistake: root cause, the CLASS of mistake, and one enforceable check that would have caught it.'

export const CORRECTION_NOTE =
  'Adam is correcting you. First re-read his original request in this session and state in one line what you got wrong; then fix exactly that; after it is verified, run /log-mistake.'

export const HANDOFF = `Write a handoff for a fresh session that will continue this work with none of this conversation.
Markdown, no preamble, 400-800 words: completeness beats brevity here, since the next session has nothing else. Sections:
## Mission (one line)
## Repo and branch (absolute path, branch, last commit if known)
## Done (verified facts only, with the check that proved each)
## In flight (exact files and the state they are in)
## Next steps (ordered, each concrete enough to start without asking)
## Gotchas (traps hit this session, commands that work)
Never present an unfinished item as done.`

export const AWAY_START = (goal: string) =>
  `Adam is away from the computer. Keep working without asking anything${goal ? `: ${goal}` : ' on this project'}.
Pick the highest-value next step, do it, verify it with the repo's own checks, and continue.
Hard stops still apply (secrets, deleting tests, destructive or financial actions, pushing to main): note them and skip.
When nothing worthwhile is left and everything is verified, reply with AWAY-DONE and a short summary.`
export const AWAY_NEXT =
  'Continue autonomously with the next highest-value step. Do not ask me. Reply AWAY-DONE with a summary when everything is finished and verified.'

export const LEFT =
  'Is there anything genuinely left to do on this project? Anything we are missing? Check the spec, git status, open PRs and failing checks; list only real gaps, ranked, then propose the next step.'

// Turns one discovery call into the three client docs plus a CRM record. The
// CRM write is a dry run; Adam approves the --confirm.
export const AUDIT = (args: string) => `Run the client audit flow for: ${args || '(nothing given: ask Adam for the client name or call notes, then stop)'}

1. Source. If that names a file, read it. If it is pasted notes, use them. Otherwise find the most recent call with this client through a connected meeting tool (Avoma, Fathom). Never Close: it holds Vendingpreneurs calls, not AM Collective clients. If none is reachable, ask Adam to paste the notes and stop.
2. Facts only. Pull what the client actually said: business, current process and tools, problems and what each costs them, goals, budget, timeline, decision makers. Never invent numbers, proof or quotes; a missing fact stays a marked gap.
3. One Claude Doc titled "<Company> Audit" with three sections: Audit (current state, problems ranked by cost, opportunities), Plan (phases, each with outcome and rough timeline), SOW (scope, deliverables, out of scope, timeline, price, client responsibilities, assumptions). Price only if stated on the call; otherwise "TBD: Adam to set".
4. CRM. Write ~/.claude/audits/<kebab-slug>.json as {"id":"<kebab-slug>","patch":{"company","contact_name","contact_email","status":"proposal","bucket","priority","human_note":"<3-line call summary>","next_action":"Send SOW"}} with only fields you have. Run \`cd ~/am-collective-os && git pull --ff-only && npm run client:upsert -- <that file>\` (a dry run) and show its output. If the pull fails or package.json has no client:upsert script, stop and tell Adam (PR #22 adds it).
5. Reply with the doc link, the dry-run output, and one line: "Say confirm to write the CRM record." Only after Adam says confirm, re-run with --confirm.`

// A client site from the proven template, built and checked locally. Creating
// the repo, the Vercel project and DNS waits for Adam's "ship".
export const SITE = (args: string) => `Build a client site for: ${args || '(nothing given: ask Adam who the client is, then stop)'}

1. Brief. Collect: client name, what they sell, to whom, the one action the page drives, their site URL (for colours, fonts, logo). Pull facts from that site, the CRM (~/am-collective-os) or a /audit doc for this client. Ask Adam once for anything essential that is missing, then stop.
2. Template. Light brands: ~/amcollective-leads. Only a dark brand: ~/aletto-showcase. Export clean main, never the working tree: \`git -C <template> fetch -q && mkdir ~/<slug>-site && git -C <template> archive origin/main | tar -x -C ~/<slug>-site\`, then git init and set package.json name.
3. Rebrand. Tokens in src/app/globals.css :root (bg, text, accent, gradients, fonts), then remap hard-coded hex and rgba across src with one script; new icon.svg, OG and Twitter images. Update scripts/check-rules.mjs BANNED so the template's brand words fail the build.
4. Copy. Rewrite hero, sections, mockup data and the quiz for this client. Facts only: no invented results, prices, testimonials or client names. Adam's page rules: no em dashes, no eyebrow labels, hero badge or hero stat line, every KPI with a delta, every person a photo, every brand a real logo (never initials).
5. Check. pnpm install, pnpm check:rules, pnpm build, then \`pnpm start -p 3100\` and \`npx playwright screenshot --viewport-size=<w>,900 http://localhost:3100 <file>.png\` at widths 1440 and 390 (viewport, never --full-page: a long page reads back too small), and read both images. Fix until all pass.
6. Stop. Reply with the local path, the screenshots and the check output, then one line: "Say ship to create the private GitHub repo and Vercel project." Only after Adam says ship: gh repo create adamwolfe2/<slug>-site --private, vercel link + deploy under the am-collective team. DNS stays Adam's.`

// A system prompt section: Adam forgets command names, so Claude picks them and says which.
export const CATALOG = `# Autopilot commands
Adam forgets command names. You choose them for him. When a request or situation matches a row, open with one line "Using /<name>: <reason>" and run it in the same turn without asking. Do not list this table back to him.

| Situation | Command | How you run it |
|---|---|---|
| Context past ~60%, a long task wrapping up, or Adam asks for a handoff, fresh chat or new session | /next | mcp__autopilot__run action=next, handoff=the full handoff (mission, repo+branch, done with proof, in flight, next steps, gotchas) |
| Adam is stepping away, going to bed, "keep going without me", "don't ask me" | /away | mcp__autopilot__run action=away, goal=the mission |
| "what's left", "are we done", "anything missing" | /left | answer it: spec, git status, open PRs, failing checks; ranked real gaps only |
| 5+ edits, a risky diff, "second opinion", before shipping non-trivial work | /codex | mcp__autopilot__run action=codex, then verify each finding and fix the confirmed ones |
| 5+ edits, whole-repo audit, hard bug, "ask gemini", "second brain", or saving Claude usage | /gemini | mcp__autopilot__run action=gemini (optional focus=...), then verify each finding before acting |
| Any code change, before saying done | /verify | Skill verify; paste real output |
| UI files changed, or Adam sends a screenshot of a visual problem | /design-qa | Skill design-qa, and look at the rendered page yourself before reporting |
| A user-facing flow changed, "test it like a user" | /qa | Skill qa |
| "ship", "push", "commit", "deploy" | /cap | Skill cap |
| Money, auth, RLS, webhooks, migrations, destructive actions | /safe-feature-slice | Skill safe-feature-slice |
| Non-trivial diff before /cap | /parallel-review | Skill parallel-review |
| A bug or failing test | /systematic-debugging | Skill systematic-debugging |
| Waiting on a deploy, CI, a dev server or a long job | wait | mcp__autopilot__wait check=<shell command that exits 0 when ready>, label=<what>; never chain sleep/until/pkill calls yourself |
| Adam asks for status across projects, deploys, PRs or CI | /hq | tell him to type /hq: a live pane of failing/fresh deploys (all 3 Vercel teams), open PRs with CI, and the claude queue |
| Adam had a sales or discovery call, pastes call notes, or asks for an audit, proposal or SOW for a client | /audit | tell him to type /audit <client or notes>: audit + plan + SOW as one Claude Doc, then a CRM dry run he confirms |
| Adam wants a site, landing page or partner page for a client | /site | tell him to type /site <client>: clone of the proven partner-page template, rebranded and checked locally; repo and deploy wait for his "ship" |
| Adam asks what to work on, or a session opens idle in a repo with queued issues | the queue | open GitHub issues labelled \`claude\` are his queue (often filed by his ChatGPT agent with a proposed solution): \`gh issue list --label claude\`, take the top one, close it via the PR |

First-try quality: before building, restate the ask as 2-4 acceptance checks; build to them; prove each (test output, screenshot) before saying done.`
