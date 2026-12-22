#!/usr/bin/env node
// Install config/hooks.json into each account's settings.json (~/.claude, ~/.claude-ma, ~/.claude-aims).
// Replaces harness-owned hook entries, keeps entries other tools wrote, backs up each file first.
//   node scripts/apply-hooks.mjs --dry-run   show what would change
//   node scripts/apply-hooks.mjs             apply (backup in ~/.claude/backups/)
import { readFileSync, writeFileSync, renameSync, mkdirSync, realpathSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'hooks.json');
// Each account has its own settings.json (not a symlink), so install into all of them.
const SETTINGS_FILES = [...new Set(['.claude', '.claude-ma', '.claude-aims']
  .map((d) => join(homedir(), d, 'settings.json')).filter(existsSync).map((f) => realpathSync(f)))];

const HARNESS = '/everything-claude-code/';
const commands = (e) => (e.hooks ?? []).map((h) => h.command ?? h.url ?? '');

// Wanted entries replace harness-owned ones. Entries other tools wrote (agent-nook, impeccable,
// herdr, account banner) are kept; empty or harness-owned leftovers are dropped as stale.
export function mergeHooks(current, wanted) {
  const wantedCmds = new Set(Object.values(wanted).flat().flatMap(commands));
  const foreign = (e) => e.agent_nook_event
    || (commands(e).length > 0 && !commands(e).some((c) => c.includes(HARNESS) || wantedCmds.has(c)));
  const events = new Set([...Object.keys(current), ...Object.keys(wanted)]);
  const merged = {};
  for (const ev of events) {
    const entries = [...(wanted[ev] ?? []), ...(current[ev] ?? []).filter(foreign)];
    if (entries.length) merged[ev] = entries;
  }
  return merged;
}

const describe = (hooks) => Object.entries(hooks).flatMap(([ev, arr]) =>
  arr.filter((e) => !e.agent_nook_event).flatMap((e) => e.hooks.map((h) => `${ev} [${e.matcher}] ${h.command ?? h.url}`)));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const wanted = JSON.parse(readFileSync(CONFIG, 'utf8')).hooks;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const file of SETTINGS_FILES) {
    console.log(`== ${file}`);
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    const next = mergeHooks(settings.hooks ?? {}, wanted);
    const before = new Set(describe(settings.hooks ?? {}));
    const after = new Set(describe(next));
    for (const l of before) if (!after.has(l)) console.log(`- ${l}`);
    for (const l of after) if (!before.has(l)) console.log(`+ ${l}`);
    if (process.argv.includes('--dry-run')) continue;
    const backupDir = join(dirname(file), 'backups');
    mkdirSync(backupDir, { recursive: true });
    const backup = join(backupDir, `settings.json.${stamp}`);
    writeFileSync(backup, readFileSync(file));
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...settings, hooks: next }, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
    console.log(`applied. backup: ${backup}`);
  }
}
