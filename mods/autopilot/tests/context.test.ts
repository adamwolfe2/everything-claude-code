import { expect, test } from 'claude-code/testing'
import type { EngineInterface, On, ToolCallResult } from 'claude-code'
import { contextNotes, leanIndex, noteTurn, projectCard, registerContext, repeatRead, withContext } from '../hooks/context'

type World = {
  now?: number
  tokens?: number
  mtime?: number
  stdout?: (argv: string[]) => string | undefined
  specs?: { name: string; mtimeMs: number }[]
  files?: Record<string, string>
  failing?: string[]
  toasts?: string[]
}

// The helpers run inside the plugin; a test's own `$` only raises events, so they get a stand-in engine.
function fake(w: World): EngineInterface {
  const fail = (noun: string) => {
    if (w.failing?.includes(noun)) throw new Error(`${noun} boom`)
  }
  return {
    env: { get: async () => undefined },
    clock: { now: async () => w.now ?? 0 },
    session: {
      usage: async () => {
        fail('session.usage')
        return { startedAt: 0, context: { window: 1_000_000, tokens: w.tokens ?? 0 }, rateLimits: [] }
      },
    },
    fs: {
      stat: async () => {
        fail('fs.stat')
        return { kind: 'file', size: 500, mtimeMs: w.mtime ?? 1, isLink: false }
      },
      exists: async (path: string) => path.endsWith('.claude/specs') && w.specs !== undefined,
      list: async () => (w.specs ?? []).map(f => ({ ...f, kind: 'file', size: 1, isLink: false })),
      read: async (path: string) => w.files?.[path] ?? '',
    },
    process: {
      run: async (argv: string[]) => {
        if (w.failing?.some(f => argv.includes(f))) throw new Error('timed out')
        const stdout = w.stdout?.([...argv])
        return { exitCode: stdout === undefined ? 128 : 0, stdout: stdout ?? '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
      },
    },
    ui: { toast: (text: string) => w.toasts?.push(text), log: () => undefined },
  } as unknown as EngineInterface
}

type Hook = ($: EngineInterface, e: unknown, next: (e: never) => Promise<unknown>) => Promise<unknown>
function hooks(): Record<string, Hook> {
  const found: Record<string, Hook> = {}
  registerContext(((name: string, hook: Hook) => {
    found[name] = hook
    return { catch: () => undefined }
  }) as unknown as On)
  return found
}

const OK = { result: 'ok', text: 'x'.repeat(1200) } as unknown as ToolCallResult
const read = (path: string, extra: object = {}) => ({ tool: 'Read', file_path: path, ...extra })

test("compaction keeps Adam's instructions, adds the preserve list, passes trigger and the result through", async () => {
  const seen: { instructions?: string; trigger?: string }[] = []
  const next = async (e: never) => {
    seen.push(e)
    return { messages: [] } as never
  }
  const done = await hooks()['session.compact']?.(fake({}), { trigger: 'auto', instructions: 'keep the SQL', messages: [] }, next)
  expect(done).toEqual({ messages: [] })
  expect(seen[0]?.trigger).toBe('auto')
  expect(seen[0]?.instructions).toContain('keep the SQL')
  expect(seen[0]?.instructions).toContain('unresolved errors with their exact text')
  expect(seen[0]?.instructions).toContain('Drop: tool output already acted on')
  // A skip from below stands as given.
  const skipped = await hooks()['session.compact']?.(fake({}), { trigger: 'manual', messages: [] }, async () => ({ skip: 'off' }) as never)
  expect(skipped).toEqual({ skip: 'off' })
})

const INDEX = `# Memory index
Projects only.

## Projects
- [CASCADA pitch site](cascada-demo.md) — ~/cascada-demo · LIVE cascadapdx.vercel.app 12-12: cutaway hero
- [Pocket](agent-nook.md) — ~/agent-nook-modules feat/pocket + ~/pocket
- [VendHub index](vendhub-index.md) — READ before any VendHub work: 81 entries
- [Our Moving Castle](moving-castle.md)
- VendHub ACTIVE LANES: read ~/vendhub-website/.claude/LANES.md before ANY edit
- [LeaseStack: merge without asking](feedback.md) — 11-20 standing yes to merge/push

## Always-on preferences
- [Travel](travel.md) — Adam abroad, phone-only via Paseo; nothing may need a local click
`

test('memory index: Projects lines keep name, link, paths and LIVE; READ lines and other sections untouched', async () => {
  const lean = leanIndex(INDEX)
  expect(lean).toContain('- [CASCADA pitch site](cascada-demo.md) — ~/cascada-demo LIVE\n')
  expect(lean).toContain('- [Pocket](agent-nook.md) — ~/agent-nook-modules ~/pocket\n')
  expect(lean).toContain('- [VendHub index](vendhub-index.md) — READ before any VendHub work: 81 entries\n')
  expect(lean).toContain('- [Our Moving Castle](moving-castle.md)\n')
  expect(lean).toContain('- VendHub ACTIVE LANES: read ~/vendhub-website/.claude/LANES.md before ANY edit\n')
  expect(lean).toContain('- [LeaseStack: merge without asking](feedback.md)\n')
  expect(lean.slice(lean.indexOf('## Always-on'))).toBe(INDEX.slice(INDEX.indexOf('## Always-on')))
  expect(lean.length < INDEX.length).toBe(true)
  // Clean: no Projects section, nothing changes.
  expect(leanIndex('# Notes\n- [a](a.md) — long text here\n')).toBe('# Notes\n- [a](a.md) — long text here\n')
})

test('prompt.context leans only the MEMORY.md file; without instruction files it passes through', async () => {
  const files = [
    { path: '/home/adam/.claude/CLAUDE.md', kind: 'user', content: '## Projects\n- [x](x.md) — keep all of this' },
    { path: '/home/adam/.claude/projects/-Users-adam/memory/MEMORY.md', kind: 'memory', content: INDEX },
  ]
  const blocks = [{ name: 'claudeMd', text: 'x' }]
  const hook = hooks()['prompt.context']
  const out = (await hook?.(fake({}), { blocks, instructionFiles: files }, async () => ({ blocks, instructionFiles: files }) as never)) as {
    instructionFiles: { content: string }[]
  }
  expect(out.instructionFiles[0]?.content).toBe(files[0]?.content)
  expect(out.instructionFiles[1]?.content).toBe(leanIndex(INDEX))
  const bare = await hook?.(fake({}), { blocks }, async () => ({ blocks }) as never)
  expect(bare).toEqual({ blocks })
})

test('a repeat read of an unchanged file is answered once from context; ranges, edits and changes go through', async () => {
  const w: World = { mtime: 1 }
  const $ = fake(w)
  await withContext($, read('/r/a.ts'), OK)
  await noteTurn($, {})
  await noteTurn($, {})
  expect(await repeatRead($, read('/r/a.ts'))).toBe(
    '[autopilot] /r/a.ts unchanged since you read it 2 turns ago; content is above in context. (If it is not, Read again and it goes through.)',
  )
  expect(await repeatRead($, read('/r/a.ts'))).toBe(undefined)
  // Clean cases: another range, a subagent, a changed file, an edited file.
  await withContext($, read('/r/b.ts'), OK)
  expect(await repeatRead($, read('/r/b.ts', { offset: 10 }))).toBe(undefined)
  expect(await repeatRead($, read('/r/b.ts', { agentId: 'a1' }))).toBe(undefined)
  w.mtime = 2
  expect(await repeatRead($, read('/r/b.ts'))).toBe(undefined)
  await withContext($, read('/r/b.ts'), OK)
  await withContext($, { tool: 'Edit', file_path: '/r/b.ts' }, OK)
  expect(await repeatRead($, read('/r/b.ts'))).toBe(undefined)
})

test('the read guard fails open when stat throws', async () => {
  const w: World = {}
  const $ = fake(w)
  await withContext($, read('/r/c.ts'), OK)
  w.failing = ['fs.stat']
  expect(await repeatRead($, read('/r/c.ts'))).toBe(undefined)
  expect(await withContext($, read('/r/d.ts'), OK)).toBe(OK)
})

test('compaction and session end forget earlier reads', async () => {
  const $ = fake({})
  await withContext($, read('/r/e.ts'), OK)
  await hooks()['session.compact']?.($, { trigger: 'auto', messages: [] }, async () => ({ messages: [] }) as never)
  expect(await repeatRead($, read('/r/e.ts'))).toBe(undefined)
  await withContext($, read('/r/f.ts'), OK)
  await hooks()['session.end']?.($, { reason: 'clear' }, async () => ({}) as never)
  expect(await repeatRead($, read('/r/f.ts'))).toBe(undefined)
})

const GIT: Record<string, string> = {
  'rev-parse': 'main',
  status: Array.from({ length: 14 }, (_, i) => ` M f${i}.ts`).join('\n'),
  log: 'a1 feat: one\nb2 fix: two\nc3 chore: three',
  'rev-list': '1\t3',
}
const SPEC = '# Spec\n\n## Status\n- [x] slice one\n- [ ] slice two\n\n## Notes\nnot this'

test('project card: branch with ahead/behind, 12 changes + count, commits, newest spec status, <= 25 lines', async () => {
  const $ = fake({
    stdout: argv => GIT[argv[1] ?? ''],
    specs: [{ name: '2026-12-01-old.md', mtimeMs: 1 }, { name: '2026-12-10-new.md', mtimeMs: 5 }],
    files: { '/repo/.claude/specs/2026-12-10-new.md': SPEC },
  })
  const card = (await projectCard($, '/repo')) ?? ''
  const lines = card.split('\n')
  expect(lines.length <= 25).toBe(true)
  expect(lines[1]).toBe('branch: main (ahead 3, behind 1)')
  expect(lines[2]).toBe('changes: 14 (first 12)')
  expect(card).toContain(' M f11.ts')
  expect(card.includes(' M f12.ts')).toBe(false)
  expect(card).toContain('b2 fix: two')
  expect(card).toContain('spec: /repo/.claude/specs/2026-12-10-new.md')
  expect(card).toContain('- [ ] slice two')
  expect(card.includes('not this')).toBe(false)
})

test('project card: not a repo gives nothing; a git call that times out drops only its line', async () => {
  const w: World = { stdout: () => undefined }
  expect(await projectCard(fake(w), '/nope')).toBe(undefined)
  w.stdout = argv => GIT[argv[1] ?? '']
  w.failing = ['rev-list']
  const card = (await projectCard(fake(w), '/repo2')) ?? ''
  expect(card.split('\n')[1]).toBe('branch: main')
  expect(card).toContain('a1 feat: one')
})

const typed = { text: 'carry on', wait: false, origin: { kind: 'composer' } } as never

test('idle over an hour with a big context: one note and toast per gap; small context or a plugin prompt: none', async () => {
  const w: World = { now: 1_000, tokens: 150_000, toasts: [] }
  const $ = fake(w)
  await noteTurn($, {})
  w.now = 1_000 + 61 * 60_000
  expect(await contextNotes($, typed)).toEqual([
    'Idle >1h: prompt cache expired, so the next turn re-pays the whole context (~150K tokens). If the task changed, suggest /next to Adam.',
  ])
  expect(w.toasts).toEqual(['Idle >1h: next turn re-reads ~150K tokens uncached'])
  expect(await contextNotes($, typed)).toEqual([])
  await noteTurn($, {})
  w.now += 30 * 60_000
  expect(await contextNotes($, typed)).toEqual([])
  w.now += 61 * 60_000
  expect(await contextNotes($, { text: 'x', wait: false, origin: { kind: 'plugin', name: 'p' } } as never)).toEqual([])
  w.tokens = 100_000
  expect(await contextNotes($, typed)).toEqual([])
  w.tokens = 150_000
  w.failing = ['session.usage']
  expect(await contextNotes($, typed)).toEqual([])
})

const shortstat = ' 9 files changed, 300 insertions(+), 200 deletions(-)'

test('every 15th edit checks the diff: over 400 lines with no fresh spec adds a note once', async () => {
  const $ = fake({ now: 10 * 86_400_000, stdout: argv => (argv[1] === 'rev-parse' ? '/big' : argv[1] === 'diff' ? shortstat : '') })
  const notes: string[] = []
  for (let i = 0; i < 30; i += 1) {
    const out = await withContext($, { tool: 'Edit', file_path: `/big/src/f${i % 3}.ts` }, OK)
    notes.push(...(out.context ?? []))
  }
  expect(notes).toEqual(['Large diff (500 lines) without a spec: write .claude/specs/1970-01-11-<slug>.md with acceptance checks before continuing.'])
})

test('a fresh spec, a small diff, or a failing git keeps edits quiet', async () => {
  const now = 10 * 86_400_000
  const w: World = { now, specs: [{ name: 'plan.md', mtimeMs: now - 86_400_000 }], stdout: argv => (argv[1] === 'rev-parse' ? '/spec' : argv[1] === 'diff' ? shortstat : '') }
  const $ = fake(w)
  const run = async (root: string) => {
    const out: string[] = []
    for (let i = 0; i < 15; i += 1) out.push(...((await withContext($, { tool: 'Write', file_path: `${root}/a.ts` }, OK)).context ?? []))
    return out
  }
  expect(await run('/spec')).toEqual([])
  w.specs = undefined
  w.stdout = argv => (argv[1] === 'rev-parse' ? '/small' : argv[1] === 'diff' ? ' 1 file changed, 20 insertions(+)' : '')
  expect(await run('/small')).toEqual([])
  w.stdout = argv => (argv[1] === 'rev-parse' ? '/broken' : '')
  w.failing = ['diff']
  expect(await run('/broken')).toEqual([])
})
