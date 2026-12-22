// config/git/pre-commit rule 7: credential-looking values in staged .claude/specs notes block the commit.
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const HOOK = path.join(__dirname, '..', '..', 'config', 'git', 'pre-commit')
let passed = 0
let failed = 0
const t = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`) } catch (error) { failed += 1; console.log(`  ✗ ${name}: ${error.message}`) }
}

// Fresh repo with `files` staged; returns the hook's exit status and stderr.
function runHook(files, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'precommit-'))
  try {
    const git = (...args) => spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8' })
    git('init', '-q')
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, rel), text)
    }
    git('add', '-A')
    const res = spawnSync('bash', [HOOK], { cwd: dir, encoding: 'utf8', env: { ...process.env, ALLOW_UNSAFE_COMMIT: '', ...env } })
    return { status: res.status, stderr: res.stderr }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const SPEC = '.claude/specs/2026-12-22-notes.md'
const fakePassword = 'Prod DB password: Tr0ub4dorHorse99\n'

t('password in a staged spec blocks', () => {
  const r = runHook({ [SPEC]: fakePassword })
  assert.strictEqual(r.status, 1)
  assert.match(r.stderr, /\.claude\/specs/)
})
t('connection string with a password in a nested spec blocks', () => {
  const r = runHook({ 'app/.claude/specs/x.md': 'DB: postgresql://svc.abcd:RealPass123@db.pooler.example-cloud.com:6543/postgres\n' })
  assert.strictEqual(r.status, 1)
})
t('placeholders, env names and local URLs pass', () => {
  const r = runHook({ [SPEC]: [
    'password: stored in Keychain',
    'SUPABASE_DB_PASSWORD=$SUPABASE_DB_PASSWORD',
    'token: <your-token-here>',
    'local: postgres://postgres:postgres@localhost:54322/postgres',
    'API key: ANTHROPIC_API_KEY',
    'Key tokens used below: `--foreground`, tokens: emerald-500/30, token: rounded-2xl/full',
    'GET /v2/search?api_key=KEY&post=1 and token = base64url(hmac(id))',
    'Token: `/api/webinar/ticket`'
  ].join('\n') + '\n' })
  assert.strictEqual(r.status, 0, r.stderr)
})
t('same line outside .claude/specs is not blocked by this rule', () => {
  assert.strictEqual(runHook({ 'notes/todo.md': fakePassword }).status, 0)
})
t('Stripe restricted live key anywhere blocks', () => {
  const key = 'rk_' + 'live_' + 'A1b2C3d4'.repeat(4) // built at runtime so scanners skip this file
  assert.strictEqual(runHook({ 'src/pay.ts': `const k = ${JSON.stringify(key)}\n` }).status, 1)
})
t('JS debug statement blocks; the word in a staged shell file next to JS does not', () => {
  const word = 'debug' + 'ger' // split so this file does not trip the rule it tests
  assert.strictEqual(runHook({ 'a.js': `${word}\n` }).status, 1)
  assert.strictEqual(runHook({ 'a.js': 'const ok = 1\n', 'hook.sh': `say "${word} statement staged"\n` }).status, 0)
})
t('ALLOW_UNSAFE_COMMIT=1 overrides', () => {
  assert.strictEqual(runHook({ [SPEC]: fakePassword }, { ALLOW_UNSAFE_COMMIT: '1' }).status, 0)
})

console.log(`\nPassed: ${passed}\nFailed: ${failed}`)
process.exit(failed ? 1 : 0)
