import type { EngineInterface } from 'claude-code'

// One JSON line per mod action in ~/.claude/telemetry.jsonl ({kind:'mod', feature, ...}); feeds the weekly mod report.
// Never throws: telemetry must not break a hook.
export async function modLog($: EngineInterface, feature: string, fields: Record<string, unknown> = {}): Promise<void> {
  try {
    const home = (await $.env.get('HOME')) ?? ''
    if (!home) return
    const line = JSON.stringify({ ts: new Date(await $.clock.now()).toISOString(), kind: 'mod', feature, ...fields })
    const run = await $.process.run(['sh', '-c', 'printf "%s\\n" "$1" >> "$2"', 'sh', line, `${home}/.claude/telemetry.jsonl`])
    if (run.exitCode !== 0) $.ui.log(`autopilot modlog: append exited ${run.exitCode}`, { to: 'debug' })
  } catch (err) {
    $.ui.log(`autopilot modlog: ${String(err)}`, { to: 'debug' })
  }
}
