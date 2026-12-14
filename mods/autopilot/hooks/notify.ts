import type { EngineInterface, On } from 'claude-code'

// Slack DM to Adam's phone (travel 12-23 to 01-08) via ~/everything-claude-code/scripts/slack-dm.sh.
// Fire and forget: never blocks a hook, never throws. ponytail: per-module-load rate limit, resets on reload.
const MAX_PER_HOUR = 6
const HOUR_MS = 60 * 60_000
const sent: number[] = []

/** Starts one DM in the background; false when rate-limited or the script could not start. */
export async function notifyAdam($: EngineInterface, text: string): Promise<boolean> {
  try {
    const now = await $.clock.now()
    const recent = sent.filter(t => now - t < HOUR_MS)
    sent.splice(0, sent.length, ...recent)
    if (recent.length >= MAX_PER_HOUR) {
      $.ui.log(`autopilot notify: rate limit (${MAX_PER_HOUR}/h), dropped: ${text.slice(0, 80)}`, { to: 'debug' })
      return false
    }
    sent.push(now)
    const home = (await $.env.get('HOME')) ?? ''
    void $.process
      .run(['bash', `${home}/everything-claude-code/scripts/slack-dm.sh`, text.slice(0, 1500)], { cwd: '/tmp', timeoutMs: 90_000 })
      .then(run => {
        if (run.exitCode !== 0) $.ui.log(`autopilot notify: slack-dm exited ${run.exitCode}: ${run.stderr.slice(0, 200)}`, { to: 'debug' })
      })
      .catch((err: unknown) => $.ui.log(`autopilot notify: ${String(err)}`, { to: 'debug' }))
    return true
  } catch (err) {
    $.ui.log(`autopilot notify: ${String(err)}`, { to: 'debug' })
    return false
  }
}

// The DM is relayed by a model holding a Slack send tool, so it carries no free-form model text
// (an answer quoting a web page could otherwise steer where it is sent). Short labels only.
const label = (text: string) => text.replace(/[^\w .:/-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)

/** Away mode ended: which repo and how. The answer itself stays in the session (open it from Paseo). */
export async function notifyAwayEnd($: EngineInterface, _answer: string, how = 'finished'): Promise<boolean> {
  try {
    const repo = label((await $.session.root()).split('/').filter(Boolean).at(-1) ?? 'a repo')
    return await notifyAdam($, `Away run ${label(how)} in ${repo}. Open the session in Paseo for the summary.`)
  } catch (err) {
    $.ui.log(`autopilot notify: ${String(err)}`, { to: 'debug' })
    return false
  }
}

/** A wait finished while away: the wait tool's text starts READY or TIMEOUT. */
export function notifyWait($: EngineInterface, name: string, text: string): Promise<boolean> {
  return notifyAdam($, `${label(name)}: ${text.startsWith('READY') ? 'ready' : 'timed out'}`)
}

/** For register.tsx's `commands` list (registered in its session.start, as /hq is). */
export const NOTIFY_COMMAND = ['notify', 'Send Adam a test Slack DM (/notify <text>)'] as const

export function registerNotify(on: On) {
  on('command.run', { command: 'notify' }, async ($, e) => {
    const text = e.args.trim()
    if (!text) return { text: 'Usage: /notify <text>' }
    return { text: (await notifyAdam($, text)) ? 'Slack DM on its way (takes ~30s).' : 'Not sent: rate limit is 6 DMs an hour.' }
  }).catch(($, e, next) => ({ text: `autopilot /notify failed: ${String(next.error)}` }))
}
