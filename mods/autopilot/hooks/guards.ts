import type { EngineInterface, On, ToolCallInput, ToolCallResult } from 'claude-code'
import { modLog } from './modlog'

// Adam's CLAUDE.md hard stops, enforced at the tool call for the main loop and subagents alike.
// A plugin hooks tool.call once, so register.tsx wires these in (guardCall, guardResult, registerGuards).
// Every guard fails open (a throw lets the call run) except the secret guard, which denies when it
// cannot show the file is git-ignored. Judgement calls deny once and let the identical retry through.

type Input = {
  file_path?: string
  old_string?: string
  new_string?: string
  content?: string
  edits?: readonly { old_string?: string; new_string?: string }[]
  command?: string
}
type Verdict = { guard: string; deny: string; isOnce?: true }
type Pair = { old: string; new: string }

const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/
const EMPTY_CATCH_JS = /\bcatch\s*(\([^()]*\))?\s*\{\s*\}|\.catch\(\s*(\([^()]*\)|\w+)\s*=>\s*(\{\s*\}|undefined|null|void 0)\s*\)/g
const EMPTY_EXCEPT = /\bexcept\b[^:\n]*:\s*pass\b/g
const TEST_FILE = /\.(test|spec)\.|(^|\/)(__tests__|tests)\/|(^|\/)test_[^/]*\.py$/
const SKIP_MARK = /\.(skip|only)\(|\bx(it|describe|test)\(|\b(it|test)\.todo\(|@pytest\.mark\.skip/g
// Calls (expect(, assertEqual(, assert.ok() and Python statements at line start; not the word in prose.
const ASSERT = /\bexpect\(|\bassert[\w.]*\(|^\s*assert\s/gm
const SECRET =
  /sk-ant-[A-Za-z0-9_-]{20,}|sk-proj-[A-Za-z0-9_-]{20,}|[sr]k[-_]live[-_][A-Za-z0-9]{16,}|gh[po]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|\bAKIA[0-9A-Z]{16}\b|xox[abpr]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{35}/g
// ponytail: placeholder heuristic (xxxx, EXAMPLE, ...); a real key that happens to contain one slips through.
const PLACEHOLDER = /x{6,}|X{6,}|EXAMPLE|\.\.\.|0{8,}/
const SAMPLE_ENV = /\.(example|sample|template)$/
const ENV_ARG = /(^|\/)\.env(\.[\w.*-]+|\*)?$/
const CHECK =
  /\b(npm|pnpm|yarn|bun|npx)\s+(run\s+)?(test|build|lint|typecheck|check|verify)\b|\b(vitest|jest|tsc|pytest|playwright|eslint|next build|cargo test|go test)\b/
const PIPE_SINK = /^\s*(grep|rg|tail|head|rtk)\b/
const CD_PREFIX = /^\s*(cd\s+("[^"]+"|'[^']+'|\S+)\s*(&&|;)\s*)+/

const RETRY = 'If it is deliberate, tell Adam why in your reply, then retry the identical call and it will pass.'
const PIPE_NOTE = "[guards] Pipe hides the check's exit code; re-run unpiped or read PIPESTATUS before calling it green."
const BLOCKED_NOTE = "[guards] This was blocked twice. Stop trying variants; list it under 'needs Adam' in your reply."

const count = (re: RegExp, text: string) => text.match(re)?.length ?? 0
const total = (re: RegExp, ps: Pair[], side: 'old' | 'new') => ps.reduce((n, p) => n + count(re, p[side]), 0)
const grew = (re: RegExp, ps: Pair[]) => total(re, ps, 'new') > total(re, ps, 'old')
const unquote = (s: string) => s.replace(/^["']|["']$/g, '')
const isEnvFile = (path: string) => ENV_ARG.test(unquote(path)) && !SAMPLE_ENV.test(unquote(path))

function pairs(tool: string, input: Input, current: string): Pair[] {
  if (tool === 'Write') return [{ old: current, new: input.content ?? '' }]
  if (tool === 'MultiEdit') return (input.edits ?? []).map(x => ({ old: x.old_string ?? '', new: x.new_string ?? '' }))
  return [{ old: input.old_string ?? '', new: input.new_string ?? '' }]
}

// What a Write replaces: '' for a new file, undefined when it cannot be read (the judgement guards then pass).
async function currentText($: EngineInterface, tool: string, path: string): Promise<string | undefined> {
  if (tool !== 'Write') return ''
  try {
    return (await $.fs.exists(path)) ? await $.fs.read(path) : ''
  } catch (err) {
    $.ui.log(`autopilot guards: read ${path}: ${String(err)}`, { to: 'debug' })
    return undefined
  }
}

function addedSecret(ps: Pair[]): string | undefined {
  const before = new Set(ps.flatMap(p => p.old.match(SECRET) ?? []))
  return ps.flatMap(p => p.new.match(SECRET) ?? []).find(m => !before.has(m) && !PLACEHOLDER.test(m))
}

async function secretAllowed($: EngineInterface, path: string): Promise<boolean> {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (/^\.env(\.[\w-]+)?$/.test(name) && !SAMPLE_ENV.test(name) && !/\.(ts|js|mjs|cjs|json|sh|py)$/.test(name)) return true
  const home = (await $.env.get('HOME')) ?? ''
  if (home && /^\.claude(-[\w-]+)?\//.test(path.slice(home.length + 1)) && path.startsWith(`${home}/`)) return true
  try {
    // A new file may sit in a folder that does not exist yet: ask git from the nearest existing one.
    let dir = path.slice(0, path.lastIndexOf('/')) || '/'
    while (dir !== '/' && !(await $.fs.exists(dir))) dir = dir.slice(0, dir.lastIndexOf('/')) || '/'
    const run = await $.process.run(['git', 'check-ignore', '-q', '--', path], { cwd: dir, timeoutMs: 3_000 })
    // 0 = ignored; "not a git repository" = nothing can commit it (local config such as ~/.codex).
    return run.exitCode === 0 || (run.exitCode === 128 && /not a git repository/.test(run.stderr))
  } catch (err) {
    $.ui.log(`autopilot guards: check-ignore ${path}: ${String(err)}`, { to: 'debug' })
    return false
  }
}

async function editVerdict($: EngineInterface, tool: string, input: Input): Promise<Verdict | undefined> {
  const path = input.file_path ?? ''
  const current = await currentText($, tool, path)
  const ps = pairs(tool, input, current ?? '')
  const secret = addedSecret(ps)
  if (secret && !(await secretAllowed($, path))) {
    return {
      guard: 'secret',
      deny: `[guards] This writes a live-looking secret (${secret.slice(0, 4)}...) into ${path}, a tracked file. Hard stop: secrets live in .env* files or the environment; read it from there.`,
    }
  }
  if (current === undefined) return undefined
  if ((CODE_FILE.test(path) && grew(EMPTY_CATCH_JS, ps)) || (path.endsWith('.py') && grew(EMPTY_EXCEPT, ps))) {
    return {
      guard: 'empty-catch',
      isOnce: true,
      deny: `[guards] This adds an empty catch (a swallowed error) to ${path}, a CLAUDE.md hard stop. Log with context and rethrow, or return a typed error. ${RETRY}`,
    }
  }
  if (TEST_FILE.test(path) && (grew(SKIP_MARK, ps) || total(ASSERT, ps, 'new') < total(ASSERT, ps, 'old'))) {
    return {
      guard: 'weak-test',
      isOnce: true,
      deny: `[guards] This weakens ${path} (adds skip/only/todo or drops assertions), a CLAUDE.md hard stop. Fix the code, not the test. ${RETRY}`,
    }
  }
  return undefined
}

function tokens(segment: string): string[] {
  return segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
}

// `git [-C dir] [-c k=v] <sub> <args>` leading one shell segment, so prose that mentions git
// (a commit message body in a heredoc) is never read as a command.
function gitCall(t: string[]): { sub: string; args: string[]; dir?: string } | undefined {
  let i = t.indexOf('git')
  if (i < 0 || !t.slice(0, i).every(w => /^(rtk|sudo|command|env|\w+=\S*)$/.test(w))) return undefined
  let dir: string | undefined
  for (i++; t[i]?.startsWith('-'); i++) {
    if (t[i] === '-C') dir = unquote(t[i + 1] ?? '')
    if (t[i] === '-C' || t[i] === '-c') i++
  }
  const sub = t[i]
  return sub === undefined ? undefined : { sub, args: t.slice(i + 1), dir }
}

async function bashCwd($: EngineInterface, command: string): Promise<string> {
  const cwd = await $.session.cwd()
  const m = /^\s*cd\s+("[^"]+"|'[^']+'|\S+)\s*(&&|;)/.exec(command)
  if (!m) return cwd
  const dir = unquote(m[1] ?? '').replace(/^~(?=\/|$)/, (await $.env.get('HOME')) ?? '~')
  return dir.startsWith('/') ? dir : `${cwd}/${dir}`
}

async function git($: EngineInterface, argv: string[], cwd: string): Promise<string | undefined> {
  try {
    const run = await $.process.run(['git', ...argv], { cwd, timeoutMs: 3_000 })
    return run.exitCode === 0 ? run.stdout : undefined
  } catch (err) {
    $.ui.log(`autopilot guards: git ${argv[0]}: ${String(err)}`, { to: 'debug' })
    return undefined
  }
}

async function forcesMain($: EngineInterface, args: string[], cwd: string): Promise<boolean> {
  const refs = args.filter(a => !a.startsWith('-')).slice(1)
  const isForce = args.some(a => /^--force(-with-lease|-if-includes)?(=.*)?$/.test(a) || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a)) || refs.some(r => r.startsWith('+'))
  if (!isForce) return false
  const targets = refs.length > 0 ? refs : [((await git($, ['rev-parse', '--abbrev-ref', 'HEAD'], cwd)) ?? '').trim()]
  return targets.some(r => /(^\+?|:)(refs\/heads\/)?(main|master)$/.test(r))
}

async function untrackedEnv($: EngineInterface, cwd: string): Promise<string | undefined> {
  const out = (await git($, ['status', '--porcelain', '--untracked-files=all'], cwd)) ?? ''
  return out
    .split('\n')
    .filter(l => l.startsWith('?? '))
    .map(l => unquote(l.slice(3).trim()))
    .find(p => /^\.env(\..+)?$/.test(p.slice(p.lastIndexOf('/') + 1)) && !SAMPLE_ENV.test(p))
}

async function gitVerdict($: EngineInterface, call: { sub: string; args: string[]; dir?: string }, command: string): Promise<Verdict | undefined> {
  const { sub, args } = call
  if (args.includes('--no-verify') || (sub === 'commit' && args.some(a => /^-[aqsv]*n[a-zA-Z]*$/.test(a)))) {
    return { guard: 'no-verify', deny: '[guards] --no-verify / -n skips the repo hooks, a CLAUDE.md hard stop. Run it plainly and fix what the hook reports.' }
  }
  if (sub === 'add') {
    const env = args.find(isEnvFile)
    if (env) return { guard: 'git-env', deny: `[guards] git add names ${env}, an env file (secrets). Hard stop: never stage .env files; stage the others by name.` }
  }
  if (sub !== 'push' && !(sub === 'add' && args.some(a => a === '.' || a === '--all' || /^-[a-zA-Z]*A/.test(a)))) return undefined
  const cwd = call.dir ?? (await bashCwd($, command))
  if (sub === 'push') {
    return (await forcesMain($, args, cwd))
      ? { guard: 'force-main', deny: '[guards] Force-push to main/master is a CLAUDE.md hard stop. Push a branch and open a PR; on your own branch use --force-with-lease.' }
      : undefined
  }
  const env = await untrackedEnv($, cwd)
  return env ? { guard: 'git-env', deny: `[guards] git add -A/. would stage untracked ${env} (secrets). Add it to .gitignore or stage files by name.` } : undefined
}

// Heredoc bodies and multi-line quoted strings are prose (commit messages, PR bodies), never commands.
const prose = (command: string) =>
  command.replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(\n|$)/g, '\n').replace(/"[^"]*\n[^"]*"|'[^']*\n[^']*'/g, '""')

async function bashVerdict($: EngineInterface, command: string): Promise<Verdict | undefined> {
  for (const segment of prose(command).split(/&&|\|\||[;|\n]/)) {
    const call = gitCall(tokens(segment))
    const verdict = call ? await gitVerdict($, call, command) : undefined
    if (verdict) return verdict
  }
  return undefined
}

// Per pipeline: `npm test && git status | head` pipes git, not the test.
function hidesExit(command: string): boolean {
  if (/pipefail|PIPESTATUS/.test(command)) return false
  return prose(command).split(/&&|\|\||[;\n]/).some(pipeline => {
    const parts = pipeline.split('|')
    return parts.some((p, i) => i > 0 && PIPE_SINK.test(p) && parts.slice(0, i).some(q => CHECK.test(q)))
  })
}

const blockKey = (tool: string, command?: string) => `${tool}:${(command ?? '').replace(CD_PREFIX, '').trim().split(/\s+/)[0]}`

// Per session (module state; a reload starts it over).
const shown = new Set<string>() // deny-once keys already refused once
const gated = new Set<string>() // block keys a permission check or the classifier denied (an ask a person answers is not counted)
const blocks = new Map<string, { n: number; at: number }>()
const BLOCK_WINDOW_MS = 10 * 60_000

// register.tsx's catch-all tool.call hook, before next(e): `const guard = await guardCall($, e); if (guard) return guard`.
export async function guardCall($: EngineInterface, e: ToolCallInput): Promise<{ deny: string } | undefined> {
  try {
    const input = e as unknown as Input
    const verdict = /^(Edit|Write|MultiEdit)$/.test(e.tool)
      ? await editVerdict($, e.tool, input)
      : e.tool === 'Bash' && input.command
        ? await bashVerdict($, input.command)
        : undefined
    if (!verdict) return undefined
    const key = `${verdict.guard}|${JSON.stringify([e.tool, input.file_path, input.old_string, input.new_string, input.content, input.edits, input.command])}`
    const isRetry = verdict.isOnce === true && shown.has(key)
    if (verdict.isOnce) shown.add(key)
    await modLog($, 'guards', { guard: verdict.guard, action: isRetry ? 'retry-allowed' : 'deny', tool: e.tool, isSubagent: e.agentId !== undefined })
    return isRetry ? undefined : { deny: verdict.deny }
  } catch (err) {
    $.ui.log(`autopilot guards: ${String(err)}`, { to: 'debug' })
    return undefined
  }
}

// Same hook, after next(e): `ran = await guardResult($, e, ran)`. Second permission block of a key; piped checks.
export async function guardResult($: EngineInterface, e: ToolCallInput, ran: ToolCallResult): Promise<ToolCallResult> {
  try {
    const command = (e as unknown as Input).command
    const key = blockKey(e.tool, command)
    const wasGated = gated.delete(key)
    // A refusal reaches hooks as `{ deny }` or as an errored result; `wasGated` says a check or the classifier refused it.
    if (wasGated && (ran.deny !== undefined || ran.isError === true)) {
      const now = await $.clock.now()
      const prev = blocks.get(key)
      const n = prev && now - prev.at < BLOCK_WINDOW_MS ? prev.n + 1 : 1
      blocks.set(key, { n, at: now })
      if (n < 2) return ran
      await modLog($, 'guards', { guard: 'blocked-twice', action: 'note', key, count: n, isSubagent: e.agentId !== undefined })
      return ran.deny !== undefined ? { deny: `${ran.deny}\n\n${BLOCKED_NOTE}` } : { ...ran, context: [...(ran.context ?? []), BLOCKED_NOTE] }
    }
    if (ran.deny !== undefined) return ran
    if (e.tool !== 'Bash' || !command || !hidesExit(command)) return ran
    await modLog($, 'guards', { guard: 'pipe-exit', action: 'hint', isSubagent: e.agentId !== undefined })
    return { ...ran, context: [...(ran.context ?? []), PIPE_NOTE] }
  } catch (err) {
    $.ui.log(`autopilot guards: after call: ${String(err)}`, { to: 'debug' })
    return ran
  }
}

// In register(): `registerGuards(on)`. Watches permission and classifier verdicts; changes none.
export function registerGuards(on: On) {
  const watch = (tool: string, input: unknown, decision: string) => {
    if (decision === 'deny') gated.add(blockKey(tool, (input as Input | undefined)?.command))
  }
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    watch(e.tool, e.input, verdict.decision)
    return verdict
  }).catch(($, e, next) => next(e))
  on('tool.judge', async ($, e, next) => {
    const verdict = await next(e)
    watch(e.tool, e.input, verdict.decision)
    return verdict
  }).catch(($, e, next) => next(e))
}
