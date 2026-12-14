import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { parseSpec } from '../hooks/spec'

const DIR = '/home/adam/acme/.claude/specs'
type Files = Map<string, { text: string; mtimeMs: number }>

function bottom(on: On, files: Files, root = '/home/adam/acme') {
  on('session.root', () => ({ value: root }))
  on('env.get', () => ({ value: '/home/adam' }))
  on('fs.exists', (_$, e) => ({ value: e.path === DIR ? files.size > 0 : files.has(e.path) }))
  on('fs.list', () => ({
    value: [...files].map(([path, f]) => ({ name: path.split('/').at(-1)!, kind: 'file', size: 1, mtimeMs: f.mtimeMs, isLink: false })) as never,
  }))
  on('fs.read', (_$, e) => ({ value: files.get(e.path)?.text ?? '' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent: 20 }, rateLimits: [] } }))
  on('ui.open', () => ({ value: { isPlaced: true } as never }))
  on('ui.close', () => ({ value: undefined }) as never)
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('turn.complete', () => ({ text: '' }))
}

const OLD = '# Old plan\n- [x] done long ago\n'
const NEW = '# Spec pane\n\nIntro.\n- [x] parse checklist\n- [ ] draw pane\n  * [X] nested counts\n'
const pane = { plugin: 'autopilot', surface: 'terminal', component: 'Pane', requestId: 'spec', props: {} } as never
const turn = { answer: 'ok', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never

test('parseSpec reads the title and every checklist line', () => {
  expect(parseSpec(NEW, 'x.md')).toEqual({
    title: 'Spec pane',
    items: [
      { text: 'parse checklist', isDone: true },
      { text: 'draw pane', isDone: false },
      { text: 'nested counts', isDone: true },
    ],
  })
  expect(parseSpec('no heading', '2026-12-13-slug.md').title).toBe('2026-12-13-slug')
})

test('/spec shows the newest spec, refreshes when it changes, and toggles closed', async ($, on) => {
  const files: Files = new Map([
    [`${DIR}/2026-12-01-old.md`, { text: OLD, mtimeMs: 100 }],
    [`${DIR}/2026-12-13-spec.md`, { text: NEW, mtimeMs: 200 }],
  ])
  bottom(on, files)
  const ran = await $.command.run({ command: 'spec', args: '' } as never)
  expect(ran.text).toContain('Spec pane open')
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /^Spec pane$/ } as never)).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2\/3 done/ } as never)).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /draw pane/ } as never)).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Old plan/ } as never)).toBeUndefined()

  files.set(`${DIR}/2026-12-13-spec.md`, { text: NEW.replace('- [ ] draw pane', '- [x] draw pane'), mtimeMs: 300 })
  await $.turn.complete(turn)
  expect(await ui.find({ type: 'Text', text: /3\/3 done/ } as never)).toBeDefined()

  const closed = await $.command.run({ command: 'spec', args: '' } as never)
  expect(closed.text).toContain('closed')
})

test('a repo with no spec says so in one line', async ($, on) => {
  bottom(on, new Map(), '/home/adam/vendhub')
  await $.command.run({ command: 'spec', args: '' } as never)
  const ui = await $.ui.mount(pane)
  expect(await ui.find({ type: 'Text', text: /No spec in vendhub; \/plan writes one\./ } as never)).toBeDefined()
})
