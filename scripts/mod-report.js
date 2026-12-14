#!/usr/bin/env node
// Weekly autopilot mod report: kind:'mod' lines in ~/.claude/telemetry.jsonl (written by mods/autopilot/hooks/modlog.ts),
// grouped by feature, with saved_chars (~tokens = chars/4). Features seen before the window but silent in it
// are listed as never fired. session.usage totals are printed for scale.
// Usage: node scripts/mod-report.js [--days 7] [--file ~/.claude/telemetry.jsonl]

const fs = require('fs')
const os = require('os')
const path = require('path')

const DAY_MS = 86400 * 1000
const MAX_ROWS = 25

function summarize(lines, days, now) {
  const since = now - days * DAY_MS
  const features = new Map()
  const known = new Set()
  const usage = { sessions: 0, turns: 0, cacheRead: 0 }
  for (const line of lines) {
    if (!line.includes('"mod"') && !line.includes('"session.usage"')) continue
    let event
    try {
      event = JSON.parse(line)
    } catch (error) {
      continue // a torn line from a concurrent append; the rest still counts
    }
    const ts = Date.parse(event.ts)
    const isRecent = ts >= since && ts <= now
    if (event.kind === 'mod' && event.feature) {
      known.add(event.feature)
      if (!isRecent) continue
      const f = features.get(event.feature) ?? { count: 0, saved: 0 }
      features.set(event.feature, { count: f.count + 1, saved: f.saved + (Number(event.saved_chars) || 0) })
    } else if (event.type === 'session.usage' && isRecent) {
      usage.sessions += 1
      usage.turns += event.turns || 0
      usage.cacheRead += event.cache_read || 0
    }
  }
  const rows = [...features].map(([feature, f]) => ({ feature, ...f })).sort((a, b) => b.saved - a.saved || b.count - a.count)
  const silent = [...known].filter(name => !features.has(name)).sort()
  return { rows, silent, usage }
}

const n = x => Math.round(x).toLocaleString('en-US')

function format({ rows, silent, usage }, days, now) {
  const out = [`Autopilot mod report: last ${days} days (since ${new Date(now - days * DAY_MS).toISOString().slice(0, 10)})`, '']
  if (rows.length === 0) out.push('No mod events in this window.')
  else {
    out.push(`${'feature'.padEnd(24)}${'events'.padStart(8)}${'saved chars'.padStart(14)}${'~tokens'.padStart(10)}`)
    for (const r of rows.slice(0, MAX_ROWS)) out.push(`${r.feature.slice(0, 23).padEnd(24)}${n(r.count).padStart(8)}${n(r.saved).padStart(14)}${n(r.saved / 4).padStart(10)}`)
    if (rows.length > MAX_ROWS) out.push(`+${rows.length - MAX_ROWS} more features`)
    const saved = rows.reduce((s, r) => s + r.saved, 0)
    const count = rows.reduce((s, r) => s + r.count, 0)
    out.push(`${'total'.padEnd(24)}${n(count).padStart(8)}${n(saved).padStart(14)}${n(saved / 4).padStart(10)}`)
  }
  if (silent.length) out.push('', `Never fired (consider removing): ${silent.join(', ')}`)
  if (usage.sessions) out.push('', `Context: ${n(usage.sessions)} sessions, ${n(usage.turns)} turns, ${n(usage.cacheRead)} cache-read tokens`)
  return out.join('\n')
}

module.exports = { summarize, format }

if (require.main === module) {
  const arg = name => {
    const i = process.argv.indexOf(name)
    return i > -1 ? process.argv[i + 1] : undefined
  }
  const days = Number(arg('--days')) || 7
  const file = arg('--file') || path.join(os.homedir(), '.claude', 'telemetry.jsonl')
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : []
  const now = Date.now()
  console.log(format(summarize(lines, days, now), days, now))
}
