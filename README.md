# everything-claude-code (Adam Wolfe's setup)

Personal Claude Code configuration. Forked from [affaan-m/everything-claude-code](https://github.com/affaan-m/everything-claude-code), then heavily reshaped around how I actually ship SaaS products: Next.js + Clerk + Prisma/Drizzle + Neon + Stripe + AI SDK, with strict preflight, money/permissions/RLS safety, and design craft.

This repo is symlinked into `~/.claude/` (agents, commands, rules, skills) so every project on this machine inherits the same setup.

```
~/.claude/agents    -> everything-claude-code/agents
~/.claude/commands  -> everything-claude-code/commands
~/.claude/rules     -> everything-claude-code/rules
~/.claude/skills    -> everything-claude-code/skills
```

---

## Layout

```
everything-claude-code/
|-- agents/             Specialized subagents (CEO, planner, tdd-guide, ...)
|-- commands/           Slash commands (/cap, /tdd, /plan, /qa, ...)
|-- skills/             Workflow/domain knowledge (impeccable, safe-feature-slice, ...)
|-- rules/              Always-follow guidelines (security, testing, git, ...)
|-- hooks/              hooks.json + Node-based session lifecycle scripts
|-- scripts/            Cross-platform Node implementations of hooks
|-- contexts/           Mode prompts (dev / review / research)
|-- mcp-configs/        MCP server definitions
|-- examples/           Sample project + user CLAUDE.md
|-- archive/            Skills/hooks parked out of the active selector
|-- .claude-plugin/     Plugin manifest (if I ever publish this)
```

---

## Agents (10)

| Agent | Role |
|---|---|
| planner | Implementation planning, risk assessment, slice decomposition |
| architect | System design, scalability, tech decisions |
| tdd-guide | RED/GREEN/REFACTOR, 80%+ coverage enforcement |
| code-reviewer | Quality, maintainability, simplicity |
| security-reviewer | Auth, payment, PII, OWASP, RLS audits |
| build-error-resolver | Minimal-diff fixes for TS/build errors |
| refactor-cleaner | Dead code, dependency cleanup, knip/ts-prune |

## Commands (slash)

Daily-driver core: `/init` `/plan` `/tdd` `/cap` `/qa` `/code-review` `/verify` `/refactor-clean`

Extras: `/orchestrate` `/update-codemaps` `/update-docs` `/onboard-project`

The headline workflow is **`/cap`** — commit + push with full preflight (lint, types, tests, format, build, env sync, optional CodeRabbit, session memory extraction, push, deploy URL).

## Skills (live)

backend-patterns · catch-up · clerk · coding-standards · eval-harness · frontend-patterns · impeccable · safe-feature-slice · security · security-review · tdd-workflow · (plus marketing/cold-email and others added later)

Archived skills sit in `archive/` and stop polluting the selector. Add back per-project if needed.

## Rules

`rules/code.md`: one ~1 KB file (immutability, errors, validation, secrets, size limits, commits/PRs, delegation). `~/.claude/rules` symlinks here, so every session loads it.

Global instructions live in `config/global/CLAUDE.md` and `RTK.md`; install with `node scripts/apply-context.mjs` (backs up first).

## Hooks

Live hooks are defined in `config/hooks.json` and installed into all three accounts' `settings.json` with `node scripts/apply-hooks.mjs` (`--dry-run` first; it keeps hooks other tools wrote). The important ones:

- **PreToolUse**: `rtk hook claude` rewrites Bash through the token filter; `scope-check.js` warns when an edit strays outside the current spec's allowed scope.
- **PostToolUse / PostToolUseFailure** (Bash): `slow-command-reminder.js` nudges the model to speed up commands that ran past 15s.
- **Stop**: `taste-lint.js` reports serious issues in lines this session added (empty or log-only catch, `as any`, emoji, secrets).
- **SessionStart / SessionEnd / PreCompact**: session card and next-move suggestions, usage log, pre-compaction notes.

More guards (secrets, weakened tests, `--no-verify`, router, context budget) run inside the autopilot mod, `mods/autopilot`. `hooks/hooks.json` is a legacy file from the upstream plugin; nothing loads it.

## MCPs

Configured globally in `~/.claude.json`. Production set: Airtable, Slack, Notion, Gmail, Drive, Calendar, Asana, Microsoft 365, Stripe, Supabase, Vercel, Vibiz, Magic, Tavily, AirOps, Figma, Clerk, HubSpot, Mercury, n8n, blooio, emailbison.

Rule of thumb: 20–30 configured, ≤10 active per project, <80 tools live. Disable per-project via `disabledMcpServers` to keep context window healthy.

---

## Provenance

Net of integrations from external repos:

- **affaan-m/everything-claude-code** — original fork foundation
- **affaan-m/ecc** — selective: `/quality-gate`, `/harness-audit`, `/multi-plan`; skills: `cost-aware-llm-pipeline`, `database-migrations`, `deployment-patterns`
- **coreyhaines31/marketingskills** — marketing skills: `cold-email`, `cro`, `onboarding`, `pricing`, `launch`
- **nextlevelbuilder/ui-ux-pro-max-skill** — CSV data + MASTER.md pattern merged into `impeccable`
- **JuliusBrussee/caveman** — `/caveman-commit`, `/caveman-compress`
- **gsd-build/gsd-2** — concepts only (slice/task decomposition into `planner`, `.claude/specs/` per-project state)
- **James Vanderhaak's workflow** — `safe-feature-slice` skill, `/cap` design
