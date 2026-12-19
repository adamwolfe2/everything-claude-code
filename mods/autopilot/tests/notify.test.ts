import { expect, test } from 'claude-code/testing'
import type { On , ToolCallResult } from 'claude-code'

// The 1500+ MCP tool union in claude-code-mcp trips TS2589 on $.tool.call; mirror register.tsx's loose call.
const callTool = ($: { tool: { call: unknown } }, input: unknown) =>
  ($.tool.call as (i: unknown) => Promise<ToolCallResult>)(input)

const SCRIPT = '/home/adam/everything-claude-code/scripts/slack-dm.sh'

function bottom(on: On, runs: string[][]) {
  on('env.get', () => ({ value: '/home/adam' }))
  on('session.root', () => ({ value: '/home/adam/acme' }))
  on('fs.read', () => ({ value: '{"routes":[]}' }))
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] as never }))
  on('process.run', (_$, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent: 20 }, rateLimits: [] } }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('tool.call', () => ({ result: 'READY: vercel deploy after 30s' }))
  on('turn.complete', () => ({ text: '' }))
}

const dms = (runs: string[][]) => runs.filter(r => r[1] === SCRIPT).map(r => (expect(r[2]).toBe("--"), r[3]))

test('/notify sends one DM through slack-dm.sh, and at most 6 an hour', async ($, on) => {
  const runs: string[][] = []
  bottom(on, runs)
  expect((await $.command.run({ command: 'notify', args: '' } as never)).text).toContain('Usage')
  const replies: string[] = []
  for (let i = 0; i < 7; i++) replies.push((await $.command.run({ command: 'notify', args: `ping ${i}` } as never)).text ?? '')
  expect(dms(runs)).toEqual(['ping 0', 'ping 1', 'ping 2', 'ping 3', 'ping 4', 'ping 5'])
  expect(runs[0]?.[0]).toBe('bash')
  expect(replies[6]).toContain('rate limit')
})

test('away mode DMs a finished wait and the end of the run', async ($, on) => {
  const runs: string[][] = []
  bottom(on, runs)
  await callTool($, { tool: 'mcp__autopilot__run', action: 'away', goal: 'ship it' } as never)
  await callTool($, { tool: 'mcp__autopilot__wait', check: 'true', label: 'vercel deploy' } as never)
  await $.turn.complete({ answer: 'AWAY-DONE shipped the footer fix', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  expect(dms(runs)).toEqual(['vercel deploy: ready', 'Away run finished in acme. Open the session in Paseo for the summary.'])
})

test('a wait outside away mode sends nothing', async ($, on) => {
  const runs: string[][] = []
  bottom(on, runs)
  await callTool($, { tool: 'mcp__autopilot__wait', check: 'true', label: 'vercel deploy' } as never)
  expect(dms(runs)).toEqual([])
})
