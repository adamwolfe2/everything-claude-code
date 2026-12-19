import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On , ToolCallResult } from 'claude-code'

// The 1500+ MCP tool union in claude-code-mcp trips TS2589 on $.tool.call; mirror register.tsx's loose call.
const callTool = ($: { tool: { call: unknown } }, input: unknown) =>
  ($.tool.call as (i: unknown) => Promise<ToolCallResult>)(input)

// Fake keys are built at runtime so this file holds no key shape itself.
const AWS = 'AKIA' + 'QZ7RT4WB2N6KDL3P'
const CATCH = 'try { go() } ' + 'catch {}'

type World = {
  files?: Record<string, string>
  runs?: string[][]
  ignored?: boolean
  isNotRepo?: boolean
  status?: string
  branch?: string
  isFsBroken?: boolean
  isProcessBroken?: boolean
  checkDecision?: 'allow' | 'deny'
  engine?: Engine
}

function bottom(on: On, w: World) {
  on('env.get', () => ({ value: '/home/adam' }))
  on('session.cwd', () => ({ value: '/home/adam/repo' }))
  on('session.root', () => ({ value: '/home/adam/repo' }))
  on('session.id', () => ({ value: 'me' }))
  on('clock.now', () => ({ value: 0 }))
  on('fs.exists', (_$, e) => {
    if (w.isFsBroken) throw new Error('EIO')
    return { value: e.path in (w.files ?? {}) }
  })
  on('fs.read', (_$, e) => {
    if (w.isFsBroken) throw new Error('EIO')
    const text = w.files?.[e.path]
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', () => ({ value: undefined }))
  on('process.run', (_$, e) => {
    w.runs?.push([...e.argv])
    const guarded = e.argv[0] === 'git' && ['check-ignore', 'status', 'rev-parse'].includes(e.argv[1] ?? '')
    if (w.isProcessBroken && guarded) throw new Error('spawn git ENOENT')
    const out = (exitCode: number, stdout = '', stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
    // Real git outside a repo: exit 128, "fatal: not a git repository (or any of the parent directories): .git".
    if (e.argv[1] === 'check-ignore') return w.isNotRepo ? out(128, '', 'fatal: not a git repository (or any of the parent directories): .git') : out(w.ignored ? 0 : 1)
    if (e.argv[1] === 'status') return out(0, w.status ?? '')
    if (e.argv[1] === 'rev-parse' && e.argv.includes('--abbrev-ref')) return out(0, `${w.branch ?? 'feat/x'}\n`)
    if (e.argv[0] === 'git') return out(1)
    return out(0)
  })
  on('tool.check', () => ({ decision: w.checkDecision ?? 'allow', reason: 'classifier: blocked' }))
  // Stands in for core: the engine's permission check runs, and a call it refuses resolves `{ deny }`.
  on('tool.call', async (_$, e) => {
    if (!w.engine) return { result: 'ok' }
    const v = await w.engine.tool.check({ tool: e.tool, input: { command: (e as unknown as { command?: string }).command } } as never)
    return v.decision === 'deny' ? { deny: v.reason ?? 'denied' } : { result: 'ok' }
  })
}

const edit = (file_path: string, old_string: string, new_string: string) => ({ tool: 'Edit', file_path, old_string, new_string }) as never
const bash = (command: string) => ({ tool: 'Bash', command }) as never

test('empty catch: denied once, identical retry passes, clean edit and existing catch pass', async ($, on) => {
  const runs: string[][] = []
  bottom(on, { runs })
  const first = await callTool($, edit('/home/adam/repo/a.ts', 'go()', CATCH))
  expect(first.deny).toContain('empty catch')
  expect(runs.some(r => r[0] === 'sh' && r.join(' ').includes('"feature":"guards"'))).toBe(true)
  const retry = await callTool($, edit('/home/adam/repo/a.ts', 'go()', CATCH))
  expect(retry.deny).toBeUndefined()
  expect((await callTool($, edit('/home/adam/repo/a.ts', 'go()', 'go().catch(err => log(err))'))).deny).toBeUndefined()
  expect((await callTool($, edit('/home/adam/repo/b.ts', `${CATCH}\nx()`, `${CATCH}\ny()`))).deny).toBeUndefined()
  expect((await callTool($, edit('/home/adam/repo/c.ts', 'p', 'p.catch(() => {})'))).deny).toContain('empty catch')
  expect((await callTool($, edit('/home/adam/repo/c.py', 'go()', 'try:\n  go()\nexcept Exception:\n  pass'))).deny).toContain('empty catch')
  expect((await callTool($, edit('/home/adam/repo/notes.md', 'a', CATCH))).deny).toBeUndefined()
})

test('weakened tests: skip and dropped assertions denied once; Write compares the file on disk', async ($, on) => {
  const path = '/home/adam/repo/tests/a.test.ts'
  bottom(on, { files: { [path]: "test('a', () => { expect(1).toBe(1); expect(2).toBe(2) })" } })
  expect((await callTool($, edit(path, "test('a'", "test.skip('a'"))).deny).toContain('weakens')
  expect((await callTool($, edit(path, 'expect(1).toBe(1); expect(2).toBe(2)', 'expect(1).toBe(1)'))).deny).toContain('weakens')
  expect((await callTool($, edit(path, 'expect(1).toBe(1)', 'expect(1).toBe(1); expect(3).toBe(3)'))).deny).toBeUndefined()
  const fewer = await callTool($, { tool: 'Write', file_path: path, content: "test('a', () => { expect(1).toBe(1) })" } as never)
  expect(fewer.deny).toContain('weakens')
  const fresh = await callTool($, { tool: 'Write', file_path: '/home/adam/repo/tests/new.test.ts', content: 'expect(1)' } as never)
  expect(fresh.deny).toBeUndefined()
  expect((await callTool($, edit('/home/adam/repo/src/a.ts', 'expect(1)', 'x'))).deny).toBeUndefined()
})

test('weakened-test guard fails open when the file cannot be read', async ($, on) => {
  bottom(on, { isFsBroken: true })
  const ran = await callTool($, { tool: 'Write', file_path: '/home/adam/repo/tests/a.test.ts', content: 'test.skip("a")' } as never)
  expect(ran.deny).toBeUndefined()
})

test('secrets: hard deny in a tracked file, allowed in .env, ~/.claude and ignored files, deny when git fails', async ($, on) => {
  const w: World = {}
  bottom(on, w)
  const line = `const key = '${AWS}'`
  const tracked = await callTool($, edit('/home/adam/repo/a.ts', 'x', line))
  expect(tracked.deny).toContain('secret')
  expect(tracked.deny).not.toContain(AWS)
  expect((await callTool($, edit('/home/adam/repo/a.ts', 'x', line))).deny).toContain('secret')
  expect((await callTool($, edit('/home/adam/repo/.env.local', 'x', `KEY=${AWS}`))).deny).toBeUndefined()
  expect((await callTool($, edit('/home/adam/repo/.env.example', 'x', `KEY=${AWS}`))).deny).toContain('secret')
  expect((await callTool($, edit('/home/adam/.claude/settings.json', 'x', line))).deny).toBeUndefined()
  expect((await callTool($, edit('/home/adam/repo/a.ts', 'x', `const key = 'AKIA${'IOSFODNN7EXAMPLE'}'`))).deny).toBeUndefined()
  expect((await callTool($, edit('/home/adam/repo/a.ts', 'x', 'const key = process.env.KEY'))).deny).toBeUndefined()
  w.ignored = true
  expect((await callTool($, edit('/home/adam/repo/local.json', 'x', line))).deny).toBeUndefined()
  w.ignored = false
  w.isNotRepo = true
  expect((await callTool($, edit('/home/adam/.codex/config.toml', 'x', line))).deny).toBeUndefined()
  w.isNotRepo = false
  w.isProcessBroken = true
  expect((await callTool($, edit('/home/adam/repo/local.json', 'x', line))).deny).toContain('secret')
})

test('risky git: env files, --no-verify, force to main, add -A over an untracked .env', async ($, on) => {
  const w: World = { status: '?? .env.local\n?? src/a.ts\n' }
  bottom(on, w)
  expect((await callTool($, bash('git add .env'))).deny).toContain('env file')
  expect((await callTool($, bash('git add .env.example src/a.ts'))).deny).toBeUndefined()
  expect((await callTool($, bash('git commit --no-verify -m "x"'))).deny).toContain('--no-verify')
  expect((await callTool($, bash('cd /r && git commit -nm "x"'))).deny).toContain('--no-verify')
  expect((await callTool($, bash('git commit -m "skip -n flag"'))).deny).toBeUndefined()
  expect((await callTool($, bash("git commit -F- <<'EOF'\nfeat: guards\n\nThey deny git commit --no-verify.\nEOF"))).deny).toBeUndefined()
  expect((await callTool($, bash('git push --force origin main'))).deny).toContain('Force-push')
  expect((await callTool($, bash('git push origin +master'))).deny).toContain('Force-push')
  expect((await callTool($, bash('git push --force-with-lease origin feat/x'))).deny).toBeUndefined()
  expect((await callTool($, bash('git push -f'))).deny).toBeUndefined()
  w.branch = 'main'
  expect((await callTool($, bash('git push -f'))).deny).toContain('Force-push')
  expect((await callTool($, bash('git push origin main'))).deny).toBeUndefined()
  expect((await callTool($, bash('git add -A && git commit -m x'))).deny).toContain('.env.local')
  w.status = '?? src/a.ts\n'
  expect((await callTool($, bash('git add .'))).deny).toBeUndefined()
})

test('risky git fails open when git cannot run', async ($, on) => {
  bottom(on, { isProcessBroken: true, status: '?? .env' })
  expect((await callTool($, bash('git add -A'))).deny).toBeUndefined()
  expect((await callTool($, bash('git push -f'))).deny).toBeUndefined()
})

test('piped checks get the exit-code hint; plain or pipefail runs do not', async ($, on) => {
  bottom(on, {})
  const piped = await callTool($, bash('pnpm test 2>&1 | tail -20'))
  expect(piped.context?.join(' ')).toContain('Pipe hides')
  expect((await callTool($, bash('npx tsc --noEmit | grep error'))).context?.join(' ')).toContain('Pipe hides')
  expect((await callTool($, bash('set -o pipefail; pnpm test | tail'))).context ?? []).toEqual([])
  expect((await callTool($, bash('pnpm test'))).context ?? []).toEqual([])
  expect((await callTool($, bash('ls | head'))).context ?? []).toEqual([])
})

test('a second permission block of the same command tells the model to stop and ask Adam', async ($, on) => {
  const runs: string[][] = []
  bottom(on, { checkDecision: 'deny', runs, engine: $ })
  // What the model reads: core's refusal arrives as an errored result, a hook's as a deny.
  const seen = (r: { deny?: string; text?: string; context?: readonly string[] }) => [r.deny, r.text, ...(r.context ?? [])].join(' ')
  const first = await callTool($, bash('curl https://x.dev'))
  expect(seen(first)).toContain('classifier: blocked')
  expect(seen(first)).not.toContain('blocked twice')
  const second = await callTool($, bash('cd /tmp && curl -s https://y.dev'))
  expect(seen(second)).toContain('blocked twice')
  expect(runs.some(r => r.join(' ').includes('blocked-twice'))).toBe(true)
  expect(seen(await callTool($, bash('ls')))).not.toContain('blocked twice')
})

test('a guard deny is not a permission block', async ($, on) => {
  bottom(on, {})
  await callTool($, bash('git add .env'))
  const again = await callTool($, bash('git add .env'))
  expect(again.deny).not.toContain('blocked twice')
})

test('commit messages and PR bodies that mention risky git are prose, not commands', async ($, on) => {
  bottom(on, {})
  const heredoc = `git commit -F - <<'EOF'\nfeat: guards\n\ngit push --force origin main is now denied\ngit commit --no-verify is denied too\nEOF`
  expect((await callTool($, bash(heredoc))).deny).toBeUndefined()
  const quoted = `gh pr create --title t --body "Blocks:\ngit add .env\ngit push -f origin main"`
  expect((await callTool($, bash(quoted))).deny).toBeUndefined()
  expect((await callTool($, bash('git commit --no-verify -m x'))).deny).toContain('--no-verify')
})

test('the pipe hint is per pipeline; assert in a comment is not an assertion', async ($, on) => {
  bottom(on, {})
  expect((await callTool($, bash('npm test && git status | head -5'))).context ?? []).toEqual([])
  const old = '// we assert nothing here\nexpect(a).toBe(1)'
  expect((await callTool($, edit('/home/adam/repo/a.test.ts', old, 'expect(a).toBe(1)'))).deny).toBeUndefined()
})

test('.envrc and .env.ts are not env files: a secret there is checked against git', async ($, on) => {
  bottom(on, {})
  expect((await callTool($, edit('/home/adam/repo/.envrc', 'x', `export KEY=${AWS}`))).deny).toContain('secret')
  expect((await callTool($, edit('/home/adam/repo/.env.ts', 'x', `export const KEY = '${AWS}'`))).deny).toContain('secret')
  expect((await callTool($, edit('/home/adam/repo/.env.production', 'x', `KEY=${AWS}`))).deny).toBeUndefined()
})
