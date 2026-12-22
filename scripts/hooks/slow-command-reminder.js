#!/usr/bin/env node
// PostToolUse(+Failure) hook on Bash. When a command's duration_ms runs past
// SLOW_MS, injects Anthropic's Opus 5.6 slow-command reminder (verbatim, from
// platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6#slow-commands)
// at most once per GAP_MS per session. Never blocks.

const fs = require('fs')
const os = require('os')
const path = require('path')

const SLOW_MS = 15000
const GAP_MS = 60000
const DIR = path.join(os.tmpdir(), 'slow-command-reminder')
const REMINDER = "One of your commands was slow. From now on, make slow commands finish sooner. Still run every test and check you normally would, just as often, including the slow ones. Split slow commands, such as test suites, into parts that don't depend on each other and run them at the same time in one tool call. When you write a script to check or measure something, make it finish in about a minute, unless you need a longer run to get a reliable answer. Don't save time in a way that could overload the computer, damage the user's project, or make the results less reliable. Before deleting something you didn't create, look at what it contains, and ask first if it holds anything the user didn't mention. Still ask for authorization when you normally would, and keep working if the user asked you to."

const safe = (s) => String(s || 'none').replace(/[^A-Za-z0-9_-]/g, '_')

function handle(input, now = Date.now()) {
  // duration_ms is the command's own run time, so time spent on a permission prompt never counts.
  if (input.tool_name !== 'Bash' || !(Number(input.duration_ms) > SLOW_MS)) return null
  fs.mkdirSync(DIR, { recursive: true })
  const lastFile = path.join(DIR, `last-${safe(input.session_id)}`)
  const last = fs.existsSync(lastFile) ? Number(fs.readFileSync(lastFile, 'utf8')) : 0
  if (now - last < GAP_MS) return null
  fs.writeFileSync(lastFile, String(now))
  return { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: REMINDER } }
}

if (require.main === module) {
  let d = ''
  process.stdin.on('data', (c) => { d += c })
  process.stdin.on('end', () => {
    try {
      const out = handle(JSON.parse(d))
      if (out) process.stdout.write(JSON.stringify(out))
    } catch (error) {
      // Exit 1 surfaces the error without blocking the tool call (only exit 2 blocks).
      console.error(`[slow-command-reminder] ${error.message}`)
      process.exitCode = 1
    }
  })
}

module.exports = { handle, REMINDER, SLOW_MS, GAP_MS }
