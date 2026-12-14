import type { EngineInterface, ToolCallResult } from 'claude-code'

import { modLog } from './modlog'

// Bash: core already persists outputs past ~30K chars to a 2KB preview; this covers the band below that.
const BASH_CHARS = 12_000
const BASH_LINES = 250
const HEAD = 60
const TAIL = 60
const MAX_HITS = 40
const LINE_CAP = 1_000
const HIT = /error|fail|warn|exception|traceback|✗|exit code|denied/i
const MCP_CHARS = 20_000
const MCP_KEEP = 8_000
const IMAGE = /\.(png|jpe?g|webp)$/i
const IMAGE_BYTES = 300_000

let seq = 0

// ~/.claude/tool-output/<session>-<n>.txt; throws when the write fails so the caller keeps the original.
// ponytail: never pruned; add an age sweep if ~/.claude/tool-output grows past a few hundred MB.
async function outPath($: EngineInterface, ext: string): Promise<string> {
  const home = await $.env.get('HOME')
  if (!home) throw new Error('HOME unset')
  const id = await $.session.id().catch(() => String(Date.now()))
  seq += 1
  return `${home}/.claude/tool-output/${id}-${seq}.${ext}`
}

async function save($: EngineInterface, text: string): Promise<string> {
  const path = await outPath($, 'txt')
  await $.fs.write(path, text)
  return path
}

const isBig = (text: string) => text.length > BASH_CHARS || text.split('\n').length > BASH_LINES

// First 60 lines, up to 40 error-looking lines from the middle, last 60 lines. Undefined when that saves nothing.
export function trimLines(text: string, path: string): string | undefined {
  const lines = text.split('\n')
  const cap = (l: string) => (l.length > LINE_CAP ? `${l.slice(0, LINE_CAP)}…` : l)
  const middle = lines.length > HEAD + TAIL ? lines.slice(HEAD, -TAIL) : []
  const hits = middle.filter(l => HIT.test(l)).slice(0, MAX_HITS)
  const kept = middle.length > 0
    ? [...lines.slice(0, HEAD), `[... ${middle.length} lines cut; ${hits.length} that look like errors kept below ...]`, ...hits, ...lines.slice(-TAIL)]
    : lines
  const body = kept.map(cap)
  const saved = text.length - body.join('\n').length
  if (saved < 1_000) return undefined
  const dropped = middle.length - hits.length
  body.push(`[autopilot trimmed ${dropped} lines (~${Math.round(saved / 4000)}K tokens); full output: ${path} — Read it with offset/limit if you need more]`)
  return body.join('\n')
}

type BashRecord = { stdout?: unknown; stderr?: unknown; backgroundTaskId?: unknown; persistedOutputPath?: unknown; stdoutHoldsOutputEnd?: unknown; isImage?: unknown }

// Rewrites the field core maps for the model (`result`), never `text` (core sets it, ignores a hook's).
// `ref` is dropped: it names core's messages for the untrimmed output.
async function trimBash($: EngineInterface, ran: ToolCallResult): Promise<ToolCallResult> {
  // Errors pass whole: core holds a hook's errored Bash result to the success schema (a string fails it, live 12-13).
  if (ran.deny !== undefined || ran.isError === true) return ran
  const full = ran.text ?? ''
  if (!isBig(full) || full.includes('<persisted-output>')) return ran
  const rec = ran.result as BashRecord
  if (typeof rec !== 'object' || rec === null || typeof rec.stdout !== 'string') return ran
  if (rec.backgroundTaskId || rec.persistedOutputPath || rec.stdoutHoldsOutputEnd || rec.isImage) return ran
  // ponytail: each stream is judged alone, so 7K stdout + 7K stderr passes whole.
  const err = typeof rec.stderr === 'string' && isBig(rec.stderr) ? rec.stderr : undefined
  if (!isBig(rec.stdout) && err === undefined) return ran
  const path = await save($, full)
  const stdout = isBig(rec.stdout) ? trimLines(rec.stdout, path) : undefined
  const stderr = err === undefined ? undefined : trimLines(err, path)
  if (stdout === undefined && stderr === undefined) return ran
  const result = { ...rec, ...(stdout !== undefined ? { stdout } : {}), ...(stderr !== undefined ? { stderr } : {}) }
  const saved = String(rec.stdout).length + String(rec.stderr ?? '').length - String(result.stdout).length - String(result.stderr ?? '').length
  await modLog($, 'trim.bash', { saved_chars: saved })
  return { result: result as never, ...(ran.context ? { context: ran.context } : {}), ...(ran.isReadOnly ? { isReadOnly: true } : {}) }
}

// Text-only MCP results keep their shape (a string, or one text block); any image or other block passes through.
async function trimMcp($: EngineInterface, tool: string, ran: ToolCallResult): Promise<ToolCallResult> {
  if (ran.deny !== undefined || ran.isError === true) return ran
  const full = ran.text ?? ''
  if (full.length <= MCP_CHARS) return ran
  const blocks = ran.result
  const isText = typeof blocks === 'string' || (Array.isArray(blocks) && blocks.every(b => (b as { type?: unknown })?.type === 'text'))
  if (!isText) return ran
  const path = await save($, full)
  const saved = full.length - MCP_KEEP
  const text = `${full.slice(0, MCP_KEEP)}\n[autopilot trimmed ~${Math.round(saved / 4000)}K tokens; full: ${path}. Next time pass limit/filter/columns to this tool]`
  const result = typeof blocks === 'string' ? text : [{ type: 'text', text }]
  await modLog($, 'trim.mcp', { saved_chars: saved, tool })
  return { result: result as never, ...(ran.context ? { context: ran.context } : {}) }
}

// A 1400px JPEG copy of a big screenshot; undefined (read the original) when sips fails or Read of the copy is not plainly allowed.
async function shrinkImage($: EngineInterface, src: string): Promise<{ path: string; savedBytes: number } | undefined> {
  const { size } = await $.fs.stat(src)
  if (size <= IMAGE_BYTES) return undefined
  const out = await outPath($, 'jpg')
  const dir = out.slice(0, out.lastIndexOf('/'))
  const run = await $.process.run(['sh', '-c', 'mkdir -p "$1" && sips -Z 1400 "$2" --out "$3" -s format jpeg -s formatOptions 60', 'sh', dir, src, out])
  if (run.exitCode !== 0) {
    $.ui.log(`autopilot trim.image: sips exited ${run.exitCode}: ${run.stderr.slice(0, 200)}`, { to: 'debug' })
    return undefined
  }
  const shrunk = (await $.fs.stat(out)).size
  if (shrunk >= size) return undefined
  const verdict = await $.tool.check({ tool: 'Read', input: { file_path: out } })
  return verdict.decision === 'allow' ? { path: out, savedBytes: size - shrunk } : undefined
}

// Helpers register.tsx calls (one hooks module per mod, one unmatched tool.call hook). Both never throw.

// The catch-all tool.call hook passes every result through this right after next(e); subagents included.
export async function trimResult($: EngineInterface, e: { tool: string }, ran: ToolCallResult): Promise<ToolCallResult> {
  try {
    if (e.tool === 'Bash') return await trimBash($, ran)
    if (e.tool.startsWith('mcp__') && !e.tool.startsWith('mcp__autopilot__')) return await trimMcp($, e.tool, ran)
  } catch (err) {
    $.ui.log(`autopilot trim ${e.tool}: ${String(err)}`, { to: 'debug' })
  }
  return ran
}

// The Read hook runs next(await shrinkRead($, e) ?? e) for image paths: a whole read of a big screenshot reads a 1400px copy.
export async function shrinkRead<E extends { file_path: string }>($: EngineInterface, e: E): Promise<E | undefined> {
  const input = e as E & { offset?: number; limit?: number }
  if (!IMAGE.test(input.file_path) || input.offset != null || input.limit != null) return undefined
  try {
    const small = await shrinkImage($, input.file_path)
    if (small === undefined) return undefined
    await modLog($, 'trim.image', { saved_chars: 0, saved_bytes: small.savedBytes })
    return { ...e, file_path: small.path }
  } catch (err) {
    $.ui.log(`autopilot trim.image: ${String(err)}`, { to: 'debug' })
    return undefined
  }
}
