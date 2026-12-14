import type { EngineInterface, Timer, ToolCallInput, ToolCallResult } from 'claude-code'

import { modLog } from './modlog'

// Catches mistakes while editing: a background type-check of edited TS files, the callers of a
// changed exported signature, and edits outside the current spec. Every note is context, never a deny.

const EDIT_TOOL = /^(Edit|Write|MultiEdit)$/
const TS_FILE = /\.tsx?$/
const DEBOUNCE_MS = 20_000
const TSC_TIMEOUT_MS = 120_000
const TSC_LINE = /^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/
const DECL = /^[ \t]*export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)|^[ \t]*export\s+(?:const|class)\s+(\w+)|^def\s+(\w+)/gm
// Framework entry points share names across every route; a caller list for them is noise.
const CONVENTION_NAME = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Page|Layout|Loading|NotFound|Error|default|metadata|generateMetadata|generateStaticParams|middleware|config|handler|main|register)$/
const TEST_FILE =/(^|\/)(tests?|__tests__)\/|[._](test|spec)\.\w+$/
const SPEC_MAX_AGE_MS = 2 * 24 * 60 * 60_000
const SPEC_PATH = /`([\w@.\-/[\]()]+)`/g

// macOS: /tmp and /var are /private/tmp and /private/var, and git reports the /private form.
const norm = (p: string) => p.replace(/^\/private(?=\/(tmp|var)\/)/, '')

// Module state: a hot reload starts it over, which only costs one repeated note.
const roots = new Map<string, string | null>()
const edited = new Set<string>()
const timers = new Map<string, Timer>()
const running = new Set<string>()
const ready = new Map<string, string>()
const baseline = new Map<string, Set<string>>()
const notedSymbols = new Set<string>()
const notedScope = new Set<string>()
let spec: { path: string; mtimeMs: number; paths: string[] } | undefined

async function repoRoot($: EngineInterface, file: string): Promise<string | null> {
  const dir = file.slice(0, file.lastIndexOf('/')) || '/'
  if (roots.has(dir)) return roots.get(dir) ?? null
  const run = await $.process.run(['git', '-C', dir, 'rev-parse', '--show-toplevel'], { timeoutMs: 5_000 })
  const root = run.exitCode === 0 ? norm(run.stdout.trim()) || null : null
  roots.set(dir, root)
  return root
}

function takeReady(): string[] {
  const notes = [...ready.values()]
  ready.clear()
  return notes
}

// Restarts the repo's 20 s timer; the check runs from the timer, so no tool call ever waits on tsc.
async function scheduleTypecheck($: EngineInterface, root: string) {
  if (!(await $.fs.exists(`${root}/tsconfig.json`)) || !(await $.fs.exists(`${root}/node_modules/typescript`))) return
  timers.get(root)?.cancel()
  timers.set(
    root,
    $.clock.after(DEBOUNCE_MS, () => {
      void typecheck($, root)
    }),
  )
}

// ponytail: only the tsconfig at the git root; a monorepo package's own tsconfig is not found.
async function typecheck($: EngineInterface, root: string) {
  // One run per repo: an edit landing mid-run waits for the next quiet 20 s.
  if (running.has(root)) {
    await scheduleTypecheck($, root).catch((err: unknown) => $.ui.log(`autopilot codeintel: ${String(err)}`, { to: 'debug' }))
    return
  }
  running.add(root)
  try {
    const started = await $.clock.now()
    const run = await $.process.run(['npx', '--no-install', 'tsc', '--noEmit', '--pretty', 'false', '-p', root], {
      cwd: root,
      timeoutMs: TSC_TIMEOUT_MS,
    })
    // Errors in edited files, plus any error new since the last run: a changed signature breaks its
    // callers, which were not edited. The first run has no baseline: a near-clean repo (<= 15 errors)
    // reports them all, a noisy one only edited files.
    const all = run.stdout
      .split('\n')
      .map(line => TSC_LINE.exec(line.trim()))
      .filter((m): m is RegExpExecArray => m !== null)
      .map(m => ({ file: norm(m[1]!.startsWith('/') ? m[1]! : `${root}/${m[1]}`), text: `${m[1]}:${m[2]}: ${m[3]}` }))
    // tsc exits 0 (clean) or 2 (errors); anything else (timeout, npx failure) is no reading at all.
    if (run.exitCode !== 0 && run.exitCode !== 2) return
    const before = baseline.get(root)
    baseline.set(root, new Set(all.map(x => x.text)))
    const isNew = (t: string) => (before === undefined ? all.length <= 15 : !before.has(t))
    const errors = all.filter(x => edited.has(x.file) || isNew(x.text)).map(x => x.text)
    ready.delete(root)
    if (errors.length > 0) ready.set(root, [`[typecheck] ${errors.length} errors after your edits (edited files + new since last run):`, ...errors.slice(0, 10)].join('\n'))
    await modLog($, 'codeintel.typecheck', { root, exitCode: run.exitCode, errors: errors.length, ms: (await $.clock.now()) - started })
  } catch (err) {
    $.ui.log(`autopilot codeintel typecheck: ${String(err)}`, { to: 'debug' })
  } finally {
    running.delete(root)
  }
}

// A changed line holding an exported declaration is a signature change: list who else uses the name.
async function callers($: EngineInterface, root: string, file: string, before: string, after: string): Promise<string[]> {
  const notes: string[] = []
  for (const m of before.matchAll(DECL)) {
    const name = m[1] ?? m[2] ?? m[3] ?? ''
    const end = before.indexOf('\n', m.index)
    const line = before.slice(m.index, end < 0 ? undefined : end)
    const key = `${root}:${name}`
    if (!name || CONVENTION_NAME.test(name) || after.includes(line) || notedSymbols.has(key)) continue
    notedSymbols.add(key)
    const run = await $.process.run(['git', '-C', root, 'grep', '-l', '-w', '-e', name, '--'], { timeoutMs: 3_000 })
    const used = run.stdout.split('\n').filter(p => p && norm(file) !== `${root}/${p}`)
    if (used.length === 0) continue
    const shown = used.slice(0, 15).join(', ') + (used.length > 15 ? ', …' : '')
    notes.push(`[callers] ${name} is used in ${used.length} files: ${shown} — update or check each caller (root-cause rule).`)
    await modLog($, 'codeintel.callers', { name, files: used.length })
  }
  return notes
}

// The newest spec edited in the last 2 days, re-read only when it changes.
async function currentSpec($: EngineInterface, root: string) {
  const dir = `${root}/.claude/specs`
  if (!(await $.fs.exists(dir))) return undefined
  const now = await $.clock.now()
  const newest = (await $.fs.list(dir))
    .filter(f => f.kind === 'file' && f.name.endsWith('.md') && now - f.mtimeMs < SPEC_MAX_AGE_MS)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
  if (!newest) return undefined
  const path = `${dir}/${newest.name}`
  if (spec?.path !== path || spec.mtimeMs !== newest.mtimeMs) {
    const text = await $.fs.read(path)
    // A finished spec (every box ticked) no longer defines the scope of new work.
    const isDone = /- \[x\]/i.test(text) && !/- \[ \]/.test(text)
    const paths = [...text.matchAll(SPEC_PATH)].map(m => m[1]!.replace(/^\.\//, '')).filter(p => p.includes('/') || /\.\w{1,5}$/.test(p))
    spec = { path, mtimeMs: newest.mtimeMs, paths: isDone ? [] : paths }
  }
  return spec
}

async function scopeNote($: EngineInterface, root: string, path: string): Promise<string | undefined> {
  const file = norm(path)
  const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
  if (notedScope.has(file) || TEST_FILE.test(rel) || rel.startsWith('.claude/')) return undefined
  const current = await currentSpec($, root)
  if (!current || current.paths.length < 3) return undefined
  if (current.paths.some(p => rel.endsWith(p) || (p.endsWith('/') && rel.startsWith(p)))) return undefined
  notedScope.add(file)
  const specRel = current.path.slice(root.length + 1)
  await modLog($, 'codeintel.scope', { file: rel, spec: specRel })
  return `[scope] ${rel} is not in spec ${specRel}; if this is out of scope, say why in your reply.`
}

async function editNotes($: EngineInterface, e: Record<string, unknown>, isMain: boolean): Promise<string[]> {
  const file = typeof e.file_path === 'string' ? e.file_path : ''
  if (!file.startsWith('/')) return []
  const root = await repoRoot($, file)
  if (!root) return []
  if (isMain && TS_FILE.test(file)) {
    edited.add(norm(file))
    await scheduleTypecheck($, root)
  }
  const notes =
    e.tool === 'Edit' && typeof e.old_string === 'string' && typeof e.new_string === 'string'
      ? await callers($, root, file, e.old_string, e.new_string)
      : []
  const scope = await scopeNote($, root, file)
  return scope ? [...notes, scope] : notes
}

// A plugin hooks each event once (one unmatched tool.call, one prompt.submit), so register.tsx's own
// hooks call these two. Neither throws.

// In register.tsx's catch-all tool.call hook: `const ran = await withCodeintel($, e, await next(e))`.
export async function withCodeintel($: EngineInterface, e: ToolCallInput, ran: ToolCallResult): Promise<ToolCallResult> {
  try {
    if (ran.deny !== undefined) return ran
    const notes = e.agentId === undefined ? takeReady() : []
    if (ran.isError !== true && EDIT_TOOL.test(e.tool)) {
      notes.push(
        ...(await editNotes($, e as unknown as Record<string, unknown>, e.agentId === undefined).catch((err: unknown) => {
          $.ui.log(`autopilot codeintel: ${String(err)}`, { to: 'debug' })
          return []
        })),
      )
    }
    return notes.length > 0 ? { ...ran, context: [...(ran.context ?? []), ...notes] } : ran
  } catch (err) {
    $.ui.log(`autopilot codeintel: ${String(err)}`, { to: 'debug' })
    return ran
  }
}

// In register.tsx's prompt.submit hook: append these to the prompt's context.
export function codeintelPending(): string[] {
  return takeReady()
}

// register.tsx's session.end hook: a pending check must not report into the next conversation.
export function resetCodeintel(): void {
  for (const timer of timers.values()) timer.cancel()
  timers.clear()
  edited.clear()
  ready.clear()
  notedSymbols.clear()
  notedScope.clear()
}
