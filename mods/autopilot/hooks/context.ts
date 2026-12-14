import type { EngineInterface, InstructionFile, On, PromptSubmitInput, ToolCallResult } from 'claude-code'
import { modLog } from './modlog'

// Less re-sent context per turn: sharper compaction, a lean memory index, no repeat reads,
// a one-shot project card, an idle-cache warning, and a spec nudge on large diffs.

const COMPACT_NOTE = `[autopilot] Preserve verbatim: the current task and its acceptance checks; the spec path; repo and branch; every file edited; unresolved errors with their exact text; the commands that verify the work; decisions Adam made; pending next steps.
Drop: tool output already acted on, file dumps, and dead-end exploration.`
const IDLE_MS = 60 * 60_000
const IDLE_TOKENS = 120_000
const DIFF_EVERY = 15
const DIFF_LINES = 400
const SPEC_FRESH_MS = 2 * 24 * 60 * 60_000
const GIT_MS = 3_000
const EDIT_TOOL = /^(Edit|Write|MultiEdit|NotebookEdit)$/
const TYPED = new Set(['composer', 'bridge', 'sdk'])

type ReadSeen = { key: string; size: number; mtimeMs: number; turn: number; chars: number; isGuarded: boolean }
const s = {
  turn: 0,
  lastDoneAt: 0,
  reads: new Map<string, ReadSeen>(),
  roots: new Map<string, string | null>(),
  edits: new Map<string, number>(),
  diffWarned: new Set<string>(),
}

// A declaration, not an arrow: the engine follows $ across files only into function declarations.
function debug($: EngineInterface, msg: string) {
  $.ui.log(`autopilot context: ${msg}`, { to: 'debug' })
}

async function git($: EngineInterface, root: string, args: string[]): Promise<string | undefined> {
  try {
    const run = await $.process.run(['git', ...args], { cwd: root, timeoutMs: GIT_MS })
    return run.exitCode === 0 ? run.stdout.trimEnd() : undefined
  } catch (err) {
    debug($, `git ${args[0]}: ${String(err)}`)
    return undefined
  }
}

// --- 2. Lean memory index: `## Projects` lines keep name, link, ~/paths and LIVE/ACTIVE/READ. ---

function leanLine(line: string): string {
  const m = /^(- \[[^\]]+\]\([^)]+\))\s+—\s+(.*)$/.exec(line)
  // READ lines are instructions ("READ before any X work"): kept whole.
  if (!m?.[1] || m[2] === undefined || /\bREAD\b/.test(m[2])) return line
  const keep = [...new Set([...(m[2].match(/~\/[\w./-]*[\w/]/g) ?? []), ...(m[2].match(/\b(LIVE|ACTIVE)\b/g) ?? [])])]
  return keep.length > 0 ? `${m[1]} — ${keep.join(' ')}` : m[1]
}

export function leanIndex(text: string): string {
  const start = text.search(/^## Projects[ \t]*$/m)
  if (start < 0) return text
  const after = text.slice(start + 1).search(/^## /m)
  const end = after < 0 ? text.length : start + 1 + after
  return text.slice(0, start) + text.slice(start, end).split('\n').map(leanLine).join('\n') + text.slice(end)
}

const isMemoryIndex = (f: InstructionFile) => f.path.endsWith('/memory/MEMORY.md')

// --- 4. Project card: what 5-10 orientation calls would fetch, in <= 25 lines. ---

async function newestSpec($: EngineInterface, root: string): Promise<string | undefined> {
  const dir = `${root}/.claude/specs`
  if (!(await $.fs.exists(dir))) return undefined
  const specs = (await $.fs.list(dir)).filter(f => f.kind === 'file' && f.name.endsWith('.md'))
  const newest = specs.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))[0]
  return newest ? `${dir}/${newest.name}` : undefined
}

function statusSection(text: string): string[] {
  const at = text.search(/^## Status[ \t]*$/m)
  if (at < 0) return []
  const body = text.slice(at).split('\n').slice(1)
  const end = body.findIndex(l => l.startsWith('## '))
  return (end < 0 ? body : body.slice(0, end)).filter(l => l.trim() !== '').slice(0, 15)
}

async function specLines($: EngineInterface, root: string): Promise<string[]> {
  try {
    const spec = await newestSpec($, root)
    if (!spec) return []
    const status = statusSection(await $.fs.read(spec))
    return [`spec: ${spec}`, ...(status.length > 0 ? ['spec status:', ...status] : [])]
  } catch (err) {
    debug($, `spec: ${String(err)}`)
    return []
  }
}

export async function projectCard($: EngineInterface, root: string): Promise<string | undefined> {
  try {
    const [branch, status, log, counts, spec] = await Promise.all([
      git($, root, ['rev-parse', '--abbrev-ref', 'HEAD']),
      git($, root, ['status', '--short']),
      git($, root, ['log', '--oneline', '-3']),
      git($, root, ['rev-list', '--left-right', '--count', '@{u}...HEAD']),
      specLines($, root),
    ])
    if (branch === undefined) return undefined
    const [behind, ahead] = counts?.split(/\s+/) ?? []
    const changed = status ? status.split('\n') : []
    const lines = [
      `[project card] ${root}`,
      `branch: ${branch}${ahead !== undefined && behind !== undefined ? ` (ahead ${ahead}, behind ${behind})` : ''}`,
      ...(status === undefined ? [] : [`changes: ${changed.length}${changed.length > 12 ? ' (first 12)' : ''}`, ...changed.slice(0, 12)]),
      ...(log ? ['last commits:', ...log.split('\n')] : []),
      ...spec,
    ]
    return lines.slice(0, 25).join('\n')
  } catch (err) {
    debug($, `project card: ${String(err)}`)
    return undefined
  }
}

// --- 6. Large change without a plan. ---

async function repoOf($: EngineInterface, path: string): Promise<string | undefined> {
  const dir = path.slice(0, path.lastIndexOf('/')) || '/'
  if (!s.roots.has(dir)) s.roots.set(dir, (await git($, dir, ['rev-parse', '--show-toplevel'])) ?? null)
  return s.roots.get(dir) ?? undefined
}

async function hasFreshSpec($: EngineInterface, root: string): Promise<boolean> {
  const dir = `${root}/.claude/specs`
  if (!(await $.fs.exists(dir))) return false
  const since = (await $.clock.now()) - SPEC_FRESH_MS
  return (await $.fs.list(dir)).some(f => f.mtimeMs >= since)
}

export async function largeDiffNote($: EngineInterface, path: string): Promise<string | undefined> {
  const root = await repoOf($, path)
  if (!root || s.diffWarned.has(root)) return undefined
  const n = (s.edits.get(root) ?? 0) + 1
  s.edits.set(root, n)
  if (n % DIFF_EVERY !== 0) return undefined
  const stat = await git($, root, ['diff', '--shortstat', 'HEAD'])
  const lines = [/(\d+) insertion/, /(\d+) deletion/].reduce((sum, re) => sum + Number(re.exec(stat ?? '')?.[1] ?? 0), 0)
  if (lines <= DIFF_LINES || (await hasFreshSpec($, root))) return undefined
  s.diffWarned.add(root)
  await modLog($, 'large-diff', { root, lines })
  const date = new Date(await $.clock.now()).toISOString().slice(0, 10)
  return `Large diff (${lines} lines) without a spec: write .claude/specs/${date}-<slug>.md with acceptance checks before continuing.`
}

// --- 3. Repeat-read guard: same path and range, file untouched, still in context. ---

type ToolInput = { tool: string; agentId?: string; file_path?: unknown; offset?: number; limit?: number; pages?: string }
const readKey = (e: ToolInput) => `${e.offset ?? ''}:${e.limit ?? ''}:${e.pages ?? ''}`

/** Call first in the main loop's Read hook: a deny text for a repeat read, else undefined. Never throws. */
export async function repeatRead($: EngineInterface, e: ToolInput): Promise<string | undefined> {
  try {
    const path = String(e.file_path ?? '')
    const seen = s.reads.get(path)
    // One guard per read: when the model asks again the content is gone (cleared), so it goes through.
    if (e.agentId !== undefined || !seen || seen.isGuarded || seen.key !== readKey(e)) return undefined
    const { kind, size, mtimeMs } = await $.fs.stat(path)
    if (kind !== 'file' || size !== seen.size || mtimeMs !== seen.mtimeMs) return undefined
    s.reads.set(path, { ...seen, isGuarded: true })
    await modLog($, 'reread-guard', { chars: seen.chars })
    const ago = s.turn - seen.turn
    const when = ago === 0 ? 'earlier this turn' : `${ago} turn${ago === 1 ? '' : 's'} ago`
    return `[autopilot] ${path} unchanged since you read it ${when}; content is above in context. (If it is not, Read again and it goes through.)`
  } catch (err) {
    debug($, `repeat read: ${String(err)}`)
    return undefined
  }
}

async function noteRead($: EngineInterface, e: ToolInput, chars: number) {
  const path = String(e.file_path ?? '')
  const { kind, size, mtimeMs } = await $.fs.stat(path)
  if (kind === 'file') s.reads.set(path, { key: readKey(e), size, mtimeMs, turn: s.turn, chars: chars || size, isGuarded: false })
}

/** Call on every tool result (after next): records reads, forgets edited files, adds the large-diff note. Never throws. */
export async function withContext($: EngineInterface, e: ToolInput, ran: ToolCallResult): Promise<ToolCallResult> {
  try {
    if (ran.deny !== undefined || ran.isError === true || e.file_path === undefined) return ran
    if (e.tool === 'Read' && e.agentId === undefined) await noteRead($, e, ran.text?.length ?? 0)
    if (!EDIT_TOOL.test(e.tool)) return ran
    const path = String(e.file_path)
    s.reads.delete(path)
    const note = e.agentId === undefined ? await largeDiffNote($, path) : undefined
    return note ? { ...ran, context: [...(ran.context ?? []), note] } : ran
  } catch (err) {
    debug($, `tool result: ${String(err)}`)
    return ran
  }
}

/** Call from turn.complete. Never throws. */
export async function noteTurn($: EngineInterface, e: { agentId?: string }): Promise<void> {
  try {
    if (e.agentId !== undefined) return
    s.turn += 1
    s.lastDoneAt = await $.clock.now()
  } catch (err) {
    debug($, `turn: ${String(err)}`)
  }
}

// --- 5. Idle resume: the prompt cache is gone after an hour, so the next turn re-pays everything. ---

/** Call from prompt.submit: notes to append to `context`. Never throws. */
export async function contextNotes($: EngineInterface, e: PromptSubmitInput): Promise<string[]> {
  try {
    if (!TYPED.has(e.origin.kind) || e.command || s.lastDoneAt === 0) return []
    const idle = (await $.clock.now()) - s.lastDoneAt
    if (idle <= IDLE_MS) return []
    const tokens = (await $.session.usage()).context.tokens ?? 0
    if (tokens <= IDLE_TOKENS) return []
    s.lastDoneAt = 0
    const k = Math.round(tokens / 1000)
    $.ui.toast(`Idle >1h: next turn re-reads ~${k}K tokens uncached`)
    await modLog($, 'idle-resume', { tokens, idleMin: Math.round(idle / 60_000) })
    return [`Idle >1h: prompt cache expired, so the next turn re-pays the whole context (~${k}K tokens). If the task changed, suggest /next to Adam.`]
  } catch (err) {
    debug($, `idle: ${String(err)}`)
    return []
  }
}

// --- 1 + 2. Events register.tsx does not hook: compaction, first-message context, session end. ---

export function registerContext(on: On): void {
  // Steer the summary; never skip it or touch `trigger`.
  on('session.compact', async ($, e, next) => {
    const instructions = e.instructions?.trim() ? `${e.instructions}\n\n${COMPACT_NOTE}` : COMPACT_NOTE
    const done = await next({ ...e, instructions })
    if (e.trigger !== 'precompute' && e.agentId === undefined && done.skip === undefined) {
      s.reads.clear()
      await modLog($, 'compact-guide', { trigger: e.trigger, tokensBefore: done.tokensBefore, tokensAfter: done.tokensAfter })
    }
    return done
  }).catch(($, e, next) => next(e))

  // /clear ends the session: nothing read before it is in context.
  on('session.end', async ($, e, next) => {
    s.reads.clear()
    s.lastDoneAt = 0
    return next(e)
  }).catch(($, e, next) => next(e))

  // MEMORY.md rides in the claudeMd block as an instruction file.
  on('prompt.context', async ($, e, next) => {
    const ran = await next(e)
    const files = ran.instructionFiles ?? e.instructionFiles
    const index = files?.find(isMemoryIndex)
    if (!files || !index) return ran
    const content = leanIndex(index.content)
    if (content === index.content) return ran
    await modLog($, 'lean-memory', { before: index.content.length, after: content.length })
    return { ...ran, instructionFiles: files.map(f => (f === index ? { ...f, content } : f)) }
  }).catch(($, e, next) => next(e))
}

