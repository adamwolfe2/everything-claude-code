import { expect, test } from 'claude-code/testing'
import type { EngineInterface, ToolCallResult } from 'claude-code'

import { trimResult } from '../hooks/trim'

// The helpers take $ directly, so a plain fake stands in for the engine. The live check (12-13, claude -p with a
// probe mod) showed a rewritten Bash `result` record and an MCP text block are what the model reads.
function fake(opts: { failWrite?: boolean; sipsExit?: number } = {}) {
  const log = { writes: new Map<string, string>(), runs: [] as string[][] }
  const $ = {
    env: { get: async () => '/home/adam' },
    session: { id: async () => 'sess' },
    clock: { now: async () => 0 },
    fs: {
      write: async (path: string, text: string) => {
        if (opts.failWrite) throw new Error('EACCES')
        log.writes.set(path, text)
      },
      stat: async (path: string) => ({ kind: 'file', size: path.endsWith('.jpg') ? 90_000 : 2_000_000, mtimeMs: 0, isLink: false }),
    },
    process: {
      run: async (argv: string[]) => {
        log.runs.push(argv)
        return { exitCode: argv.join(' ').includes('sips') ? (opts.sipsExit ?? 0) : 0, stdout: '', stderr: '' }
      },
    },
    tool: { check: async () => ({ decision: 'allow' }) },
    ui: { log: () => undefined },
  }
  return { $: $ as unknown as EngineInterface, log }
}

const LONG = Array.from({ length: 1000 }, (_, i) => (i === 500 ? 'Error: boom at line 500' : `line ${i} ${'x'.repeat(40)}`)).join('\n')
// Core's shape: `result` the tool's record, `text` what the model read, `ref` its messages.
const bash = (stdout: string) => ({ result: { stdout, stderr: '', interrupted: false }, text: stdout, ref: 1 }) as unknown as ToolCallResult

test('a long Bash result is trimmed to head, error lines, tail and the saved path; ref dropped', async () => {
  const { $, log } = fake()
  const ran = await trimResult($, { tool: 'Bash' }, bash(LONG))
  const out = (ran.result as { stdout: string }).stdout
  expect(out).toContain('line 0 ')
  expect(out).toContain('Error: boom at line 500')
  expect(out).toContain('line 999 ')
  expect(out).not.toContain('line 300 ')
  expect(out).toContain('full output: /home/adam/.claude/tool-output/sess-')
  expect((ran.result as { interrupted: boolean }).interrupted).toBe(false)
  expect(ran.ref).toBeUndefined()
  expect([...log.writes.values()]).toContain(LONG)
  expect(log.runs.some(argv => argv.join(' ').includes('"feature":"trim.bash"'))).toBe(true)
})

test('a short Bash result, a failing one and one whose save fails all pass through untouched', async () => {
  const short = bash('ok\n')
  expect(await trimResult(fake().$, { tool: 'Bash' }, short)).toBe(short)
  const failed = { isError: true, result: `Exit code 1\n${LONG}`, text: `Exit code 1\n${LONG}`, ref: 1 } as unknown as ToolCallResult
  expect(await trimResult(fake().$, { tool: 'Bash' }, failed)).toBe(failed)
  const long = bash(LONG)
  const broken = fake({ failWrite: true })
  expect(await trimResult(broken.$, { tool: 'Bash' }, long)).toBe(long)
  expect(broken.log.writes.size).toBe(0)
})

test('a big MCP result keeps its block shape, head and tail (pagination lives at the end); autopilot tools pass', async () => {
  const body = `${'m'.repeat(30_000)}"next_cursor":"abc123"}`
  const big = { result: [{ type: 'text', text: body }], text: body, ref: 1 } as unknown as ToolCallResult
  const ran = await trimResult(fake().$, { tool: 'mcp__ctx__query' }, big)
  const text = (ran.result as { text: string }[])[0]?.text ?? ''
  expect(text.length).toBeLessThan(8_500)
  expect(text).toContain('Result too long, truncated')
  expect(text).toContain('"next_cursor":"abc123"')
  expect(await trimResult(fake().$, { tool: 'mcp__autopilot__wait' }, big)).toBe(big)
})

test('output the model asked for passes whole: one-line JSON, git diff, cat', async () => {
  const json = bash(JSON.stringify({ items: Array.from({ length: 2_000 }, (_, i) => ({ id: i, name: `item ${i}` })) }))
  expect(await trimResult(fake().$, { tool: 'Bash', command: 'gh api graphql -f query=x' } as never, json)).toBe(json)
  expect(await trimResult(fake().$, { tool: 'Bash', command: 'node dump.js' } as never, json)).toBe(json)
  const long = bash(LONG)
  expect(await trimResult(fake().$, { tool: 'Bash', command: 'git -C /r diff HEAD~3' } as never, long)).toBe(long)
  expect(await trimResult(fake().$, { tool: 'Bash', command: 'cd /r && cat big.log' } as never, long)).toBe(long)
  expect(await trimResult(fake().$, { tool: 'Bash', command: 'npm test' } as never, long)).not.toBe(long)
})
