import { atom, read, update } from 'claude-code'
import type { EngineInterface, FsEntry, On } from 'claude-code'

import type { SpecItem, SpecView } from '../types'

// The newest .claude/specs/*.md of the session's repo: title + checklist, beside the chat. /spec toggles it.
const PANE = 'spec'
const spec = atom({ plugin: 'autopilot', key: 'spec' } as const, null)
const pane = { isOpen: false, key: '' }

export function parseSpec(text: string, file: string): { title: string; items: SpecItem[] } {
  const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? file.replace(/\.md$/, '')
  const items = [...text.matchAll(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/gm)].map(m => ({ text: m[2]!.trim(), isDone: m[1] !== ' ' }))
  return { title, items }
}

async function newest($: EngineInterface, dir: string): Promise<FsEntry | undefined> {
  if (!(await $.fs.exists(dir))) return undefined
  const mds = (await $.fs.list(dir)).filter(f => f.kind === 'file' && f.name.endsWith('.md'))
  return mds.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))[0]
}

/** Re-reads the spec when the newest file or its mtime changed (or `force`); one fs.list otherwise. */
export async function loadSpec($: EngineInterface, force = false): Promise<void> {
  const root = await $.session.root()
  const dir = `${root}/.claude/specs`
  const repo = root.split('/').filter(Boolean).at(-1) ?? root
  const top = await newest($, dir)
  const key = `${root}|${top?.name ?? ''}|${top?.mtimeMs ?? 0}`
  if (!force && key === pane.key) return
  pane.key = key
  const view: SpecView = top
    ? { repo, file: top.name, mtimeMs: top.mtimeMs, ...parseSpec(await $.fs.read(`${dir}/${top.name}`), top.name) }
    : { repo, file: '', title: '', items: [], mtimeMs: 0 }
  await update($, spec, () => view)
}

/** For register.tsx's `commands` list (registered in its session.start, as /hq is). */
export const SPEC_COMMAND = ['spec', "Toggle the pane with this repo's newest spec and its checklist"] as const

export function registerSpec(on: On) {
  on('command.run', { command: 'spec' }, async $ => {
    if (pane.isOpen) {
      pane.isOpen = false
      await $.ui.close({ id: PANE })
      return { text: 'Spec pane closed.' }
    }
    await loadSpec($, true)
    pane.isOpen = (await $.ui.open({ id: PANE, title: 'Spec' })).isPlaced
    return { text: 'Spec pane open; it refreshes when a spec changes. /spec again closes it.' }
  }).catch(($, e, next) => ({ text: `autopilot /spec failed: ${String(next.error)}` }))

  // A person closing the pane by hand: the next /spec opens it again.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    pane.isOpen = false
    return next(e)
  }).catch(($, e, next) => next(e))

  // Matched (not bare): a module may hook an event bare only once, and register.tsx already does.
  on('turn.complete', { isAborted: false }, async ($, e, next) => {
    if (pane.isOpen && e.agentId === undefined) await loadSpec($)
    return next(e)
  }).catch(($, e, next) => {
    $.ui.log(`autopilot spec refresh: ${String(next.error)}`, { to: 'debug' })
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const data = await read($, spec)
    if (!data) return <Text dimColor>Loading spec...</Text>
    if (!data.file) return <Text dimColor>No spec in {data.repo}; /plan writes one.</Text>
    const done = data.items.filter(i => i.isDone).length
    const room = Math.max(4, (e.viewport?.rows ?? 30) - 4)
    const shown = data.items.slice(0, room)
    return (
      <Box flexDirection="column">
        <Text bold wrap="truncate-end">{data.title}</Text>
        <Text dimColor wrap="truncate-end">
          {data.repo} · {data.file} · {data.items.length ? `${done}/${data.items.length} done` : 'no checklist'}
        </Text>
        {shown.map((item, i) => (
          <Text key={`s-${i}`} wrap="truncate-end" dimColor={item.isDone}>
            <Text color={item.isDone ? 'success' : 'subtle'}>{item.isDone ? '[x]' : '[ ]'}</Text> {item.text}
          </Text>
        ))}
        {data.items.length > shown.length && <Text dimColor>+{data.items.length - shown.length} more</Text>}
      </Box>
    )
  })
}
