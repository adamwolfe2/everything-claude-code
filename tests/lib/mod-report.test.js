// mod-report.js groups kind:'mod' telemetry by feature over a window and lists features gone silent.
const assert = require('assert')
const path = require('path')
const { summarize, format } = require(path.join(__dirname, '..', '..', 'scripts', 'mod-report.js'))

const now = Date.parse('2026-12-13T12:00:00Z')
const day = 86400 * 1000
const at = daysAgo => new Date(now - daysAgo * day).toISOString()
const mod = (daysAgo, feature, saved) => JSON.stringify({ ts: at(daysAgo), kind: 'mod', feature, ...(saved ? { saved_chars: saved } : {}) })
const lines = [
  mod(1, 'read-guard', 4000), mod(2, 'read-guard', 8000), mod(3, 'spec-pane'),
  mod(20, 'old-feature', 100), // seen once, long ago: never fired this week
  JSON.stringify({ ts: at(1), type: 'session.usage', turns: 10, cache_read: 5000 }),
  JSON.stringify({ ts: at(30), type: 'session.usage', turns: 99, cache_read: 1 }),
  JSON.stringify({ ts: at(1), type: 'autopilot.prompt' }),
  '{torn line "mod"',
]

let failed = 0
const t = (name, fn) => {
  try { fn(); console.log(`  ✓ ${name}`) } catch (error) { failed += 1; console.log(`  ✗ ${name}: ${error.message}`) }
}
const s = summarize(lines, 7, now)
t('features grouped and ranked by saved chars', () => assert.deepStrictEqual(s.rows, [
  { feature: 'read-guard', count: 2, saved: 12000 },
  { feature: 'spec-pane', count: 1, saved: 0 },
]))
t('a feature silent in the window is never fired', () => assert.deepStrictEqual(s.silent, ['old-feature']))
t('session usage counts the window only', () => assert.deepStrictEqual(s.usage, { sessions: 1, turns: 10, cacheRead: 5000 }))
const text = format(s, 7, now)
t('report shows ~tokens as chars/4 and stays under 40 lines', () => {
  assert.match(text, /read-guard\s+2\s+12,000\s+3,000/)
  assert.match(text, /Never fired \(consider removing\): old-feature/)
  assert.ok(text.split('\n').length <= 40)
})
t('--days widens the window', () => assert.strictEqual(summarize(lines, 30, now).silent.length, 0))
console.log(`\nPassed: ${5 - failed}\nFailed: ${failed}`)
process.exit(failed ? 1 : 0)
