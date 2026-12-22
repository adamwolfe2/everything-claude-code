// slow-command-reminder: fires once past 15s, throttled to once a minute per session, silent otherwise.
const assert = require('assert')
const path = require('path')
const { handle, REMINDER } = require(path.join(__dirname, '..', '..', 'scripts', 'hooks', 'slow-command-reminder.js'))

let passed = 0
let failed = 0
const t = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`) } catch (error) { failed += 1; console.log(`  ✗ ${name}: ${error.message}`) }
}
const session = `test-${process.pid}-${Date.now()}`
const call = (id, start, end, ev = 'PostToolUse') =>
  handle({ hook_event_name: ev, tool_name: 'Bash', tool_use_id: id, session_id: session, duration_ms: end - start }, end)

t('fast command: no reminder', () => assert.strictEqual(call('a', 0, 5000), null))
t('slow command: reminder injected', () => {
  const out = call('b', 100000, 120000)
  assert.strictEqual(out.hookSpecificOutput.additionalContext, REMINDER)
  assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PostToolUse')
})
t('second slow command within a minute: throttled', () => assert.strictEqual(call('c', 125000, 150000), null))
t('slow failing command after a minute: reminder again', () => {
  const out = call('d', 160000, 185000, 'PostToolUseFailure')
  assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PostToolUseFailure')
})
t('non-Bash tool ignored', () => assert.strictEqual(handle({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_use_id: 'e' }), null))
t('no duration_ms: ignored', () => assert.strictEqual(handle({ hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: session }), null))

console.log(`\nPassed: ${passed}\nFailed: ${failed}`)
process.exit(failed ? 1 : 0)
