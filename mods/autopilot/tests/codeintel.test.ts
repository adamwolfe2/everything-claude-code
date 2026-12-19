import { expect, mock, test } from 'claude-code/testing'
import type { On , ToolCallResult } from 'claude-code'

// The 1500+ MCP tool union in claude-code-mcp trips TS2589 on $.tool.call; mirror register.tsx's loose call.
const callTool = ($: { tool: { call: unknown } }, input: unknown) =>
  ($.tool.call as (i: unknown) => Promise<ToolCallResult>)(input)

const ROOT = '/home/adam/repo'
const DAY = 24 * 60 * 60_000
const ok = (stdout = '', exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

type World = {
  files?: Map<string, string>
  specs?: { name: string; mtimeMs: number }[]
  tsc?: () => ReturnType<typeof ok>
  grep?: () => ReturnType<typeof ok>
  runs: string[][]
  toolCalls?: number
}

// The engine beneath the mod: a git repo at ROOT, files from `files`, tsc and git grep as given.
function bottom(on: On, w: World) {
  mock.env(on, { HOME: '/home/adam' })
  on('fs.exists', (_$, e) => ({ value: w.files?.has(e.path) || (e.path.endsWith('/.claude/specs') && !!w.specs) }))
  on('fs.read', (_$, e) => ({ value: w.files?.get(e.path) ?? '' }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.list', () => ({ value: (w.specs ?? []).map(s => ({ ...s, kind: 'file', size: 1, isLink: false })) as never }))
  on('process.run', (_$, e) => {
    w.runs.push([...e.argv])
    if (e.argv.includes('--show-toplevel')) return ok(`${ROOT}\n`)
    if (e.argv.includes('tsc')) return w.tsc?.() ?? ok()
    if (e.argv.includes('grep')) return w.grep?.() ?? ok('', 1)
    return ok()
  })
  on('fs.stat', () => ({ value: { kind: 'file', size: 100, mtimeMs: 0, isLink: false } }))
  on('session.id', () => ({ value: 'me' }))
  on('session.root', () => ({ value: ROOT }))
  on('tool.call', () => {
    w.toolCalls = (w.toolCalls ?? 0) + 1
    return { result: 'ok' }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
}

const tsRepo = () =>
  new Map([
    [`${ROOT}/tsconfig.json`, '{}'],
    [`${ROOT}/node_modules/typescript`, ''],
  ])
const edit = (file: string, old_string = 'a', new_string = 'b') => ({ tool: 'Edit', file_path: `${ROOT}/${file}`, old_string, new_string }) as never
const read = { tool: 'Read', file_path: `${ROOT}/x.md` } as never
const ctx = (r: { context?: readonly string[] }) => (r.context ?? []).join('\n')

// A noisy repo (> 15 errors) on the first run: only errors in edited files are reported.
const NOISE = Array.from({ length: 16 }, (_, i) => `src/other.ts(${i + 1},1): error TS1005: ; expected.`).join('\n')

test('typecheck: debounced 20s, reports errors in edited files once, on the next tool call', async ($, on) => {
  const clock = mock.clock(on)
  const w: World = {
    files: tsRepo(),
    runs: [],
    tsc: () => ok(`src/a.ts(3,7): error TS2322: Type string is not assignable to number.\n${NOISE}\n`, 2),
  }
  bottom(on, w)
  await callTool($, edit('src/a.ts'))
  await clock.advance(15_000)
  await callTool($, edit('src/a.ts', 'c', 'd'))
  await clock.advance(15_000)
  expect(w.runs.filter(a => a.includes('tsc'))).toHaveLength(0)
  await clock.advance(5_000)
  expect(w.runs.filter(a => a.includes('tsc'))).toEqual([['npx', '--no-install', 'tsc', '--noEmit', '--pretty', 'false', '-p', ROOT]])
  const next = ctx(await callTool($, read))
  expect(next).toContain('[typecheck] 1 errors after your edits')
  expect(next).toContain('src/a.ts:3: TS2322: Type string is not assignable to number.')
  expect(next).not.toContain('other.ts')
  expect(ctx(await callTool($, read))).not.toContain('[typecheck]')
})

test('typecheck: clean run and repos without typescript stay silent; result also reaches prompt.submit', async ($, on) => {
  const clock = mock.clock(on)
  const w: World = { files: tsRepo(), runs: [], tsc: () => ok('') }
  bottom(on, w)
  await callTool($, edit('src/a.ts'))
  await clock.advance(20_000)
  expect(ctx(await callTool($, read))).toBe('')

  w.tsc = () => ok('src/a.ts(9,1): error TS2304: Cannot find name x.\n', 2)
  await callTool($, edit('src/a.ts', 'e', 'f'))
  await clock.advance(20_000)
  const sent = await $.prompt.submit({ text: 'go on', wait: false, origin: { kind: 'composer' } } as never)
  expect(((sent as { context?: string[] }).context ?? []).join('\n')).toContain('src/a.ts:9: TS2304')

  w.files?.delete(`${ROOT}/node_modules/typescript`)
  w.runs.length = 0
  await callTool($, edit('src/b.ts'))
  await clock.advance(30_000)
  expect(w.runs.some(a => a.includes('tsc'))).toBe(false)
})

test('typecheck: a tsc that throws or times out fails open', async ($, on) => {
  const clock = mock.clock(on)
  const w: World = {
    files: tsRepo(),
    runs: [],
    tsc: () => {
      throw new Error('timed out after 120000 ms')
    },
  }
  bottom(on, w)
  const ran = await callTool($, edit('src/a.ts'))
  expect(ran.isError).toBeUndefined()
  await clock.advance(20_000)
  expect(w.runs.some(a => a.includes('tsc'))).toBe(true)
  expect(ctx(await callTool($, read))).toBe('')
  // The repo is not stuck "running": the next edit checks again.
  w.runs.length = 0
  await callTool($, edit('src/a.ts', 'x', 'y'))
  await clock.advance(20_000)
  expect(w.runs.some(a => a.includes('tsc'))).toBe(true)
})

test('callers: a changed exported signature lists other files using it, once per symbol', async ($, on) => {
  mock.clock(on)
  const w: World = { runs: [], grep: () => ok('src/lib.ts\nsrc/page.tsx\nsrc/api.ts\n') }
  bottom(on, w)
  const before = 'export async function loadUser(id: string) {'
  const ran = await callTool($, edit('src/lib.ts', before, 'export async function loadUser(id: string, opts: Opts) {'))
  expect(ctx(ran)).toContain('[callers] loadUser is used in 2 files: src/page.tsx, src/api.ts')
  expect(w.runs).toContainEqual(['git', '-C', ROOT, 'grep', '-l', '-w', '-e', 'loadUser', '--'])
  const again = await callTool($, edit('src/lib.ts', before, 'export async function loadUser(id: number) {'))
  expect(ctx(again)).not.toContain('[callers]')
})

test('callers: body-only edits and Python defs at column 0', async ($, on) => {
  mock.clock(on)
  const w: World = { runs: [], grep: () => ok('app/views.py\n') }
  bottom(on, w)
  const body = await callTool($, edit('src/lib.ts', 'export const total = 1\nconst x = 2', 'export const total = 1\nconst x = 3'))
  expect(ctx(body)).toBe('')
  expect(w.runs.some(a => a.includes('grep'))).toBe(false)
  const py = await callTool($, edit('app/models.py', 'def score(a):', 'def score(a, b):'))
  expect(ctx(py)).toContain('score is used in 1 files: app/views.py')
})

test('callers: a git grep that throws fails open and the edit runs once', async ($, on) => {
  mock.clock(on)
  const w: World = {
    runs: [],
    grep: () => {
      throw new Error('timed out after 3000 ms')
    },
  }
  bottom(on, w)
  const ran = await callTool($, edit('src/lib.ts', 'export function f(a) {', 'export function f(a, b) {'))
  expect(ran.deny).toBeUndefined()
  expect(ctx(ran)).toBe('')
  // Logged, not thrown: a throw would make register.tsx's catch run the edit a second time.
  expect(w.toolCalls).toBe(1)
})

test('scope: a file outside a fresh spec gets one hint; listed, test, and stale-spec files do not', async ($, on) => {
  mock.clock(on, { now: 10 * DAY })
  const spec = 'Files: `src/auth/login.ts`, `src/auth/session.ts`, `app/api/` and `README.md`. Run `npm test`.'
  const w: World = { files: new Map([[`${ROOT}/.claude/specs/2026-12-13-auth.md`, spec]]), specs: [{ name: '2026-12-13-auth.md', mtimeMs: 10 * DAY - 60_000 }], runs: [] }
  bottom(on, w)
  const out = await callTool($, edit('src/billing.ts'))
  expect(ctx(out)).toContain('[scope] src/billing.ts is not in spec .claude/specs/2026-12-13-auth.md; if this is out of scope, say why in your reply.')
  expect(ctx(await callTool($, edit('src/billing.ts', 'c', 'd')))).toBe('')
  expect(ctx(await callTool($, edit('src/auth/login.ts')))).toBe('')
  expect(ctx(await callTool($, edit('app/api/route.ts')))).toBe('')
  expect(ctx(await callTool($, edit('src/auth/login.test.ts')))).toBe('')

  w.specs = [{ name: '2026-12-13-auth.md', mtimeMs: 7 * DAY }]
  expect(ctx(await callTool($, edit('src/other.ts')))).toBe('')
})

test('scope: a spec listing fewer than 3 paths never hints', async ($, on) => {
  mock.clock(on, { now: DAY })
  const w: World = { files: new Map([[`${ROOT}/.claude/specs/s.md`, 'Touch `src/a.ts` and `src/b.ts`.']]), specs: [{ name: 's.md', mtimeMs: DAY }], runs: [] }
  bottom(on, w)
  expect(ctx(await callTool($, edit('src/z.ts')))).toBe('')
})

test('typecheck: a caller broken by an edit is reported even though it was not edited', async ($, on) => {
  const clock = mock.clock(on)
  const w: World = { files: tsRepo(), runs: [], tsc: () => ok('') }
  bottom(on, w)
  await callTool($, edit('src/a.ts'))
  await clock.advance(20_000)
  expect(ctx(await callTool($, read))).toBe('')
  w.tsc = () => ok('src/b.ts(2,22): error TS2554: Expected 3 arguments, but got 2.\n', 2)
  await callTool($, edit('src/a.ts', 'c', 'd'))
  await clock.advance(20_000)
  // A different file: the context module answers an unchanged repeat read from context (a deny).
  const next = ctx(await callTool($, { tool: 'Read', file_path: `${ROOT}/src/c.ts` } as never))
  expect(next).toContain('[typecheck] 1 errors')
  expect(next).toContain('src/b.ts:2: TS2554')
})

test('typecheck: a crashed run (not exit 0/2) is not a baseline; subagent edits start no check', async ($, on) => {
  const clock = mock.clock(on)
  const w: World = { files: tsRepo(), runs: [], tsc: () => ok('npx: command failed\n', 1) }
  bottom(on, w)
  await callTool($, edit('src/a.ts'))
  await clock.advance(20_000)
  w.tsc = () => ok('src/other.ts(1,1): error TS1005: ; expected.\n', 2)
  await callTool($, edit('src/a.ts', 'c', 'd'))
  await clock.advance(20_000)
  // Still no baseline: the first real reading of a near-clean repo reports what it finds.
  expect(ctx(await callTool($, { tool: 'Read', file_path: `${ROOT}/src/z.ts` } as never))).toContain('src/other.ts:1')
  const before = w.runs.filter(a => a.includes('tsc')).length
  await callTool($, { ...(edit('src/a.ts', 'e', 'f') as object), agentId: 'sub-1' } as never)
  await clock.advance(30_000)
  expect(w.runs.filter(a => a.includes('tsc')).length).toBe(before)
})
