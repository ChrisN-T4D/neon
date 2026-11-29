// Slash commands in the chat: the ones Neon itself handles, and the ones an engine CLI handles that really work from the chat.
//
// Neon's own (handled before any engine sees the message): /new, /recover, /student [on|off] (chat/manager.mjs) and /authorize (server/routes/chat.mjs).
// Engine commands are learned, never guessed: Claude Code lists what it accepts in headless mode in its start-up message (`slash_commands`), the runner
// passes that list on run.started, and the manager keeps the latest list per engine here (a small JSON file, names only). Built-ins that need Claude's own
// file or shell tools are left out, because the chat runs Claude without them (everything goes through the gateway), so they could not do their job.
// A message that starts with one of the listed commands is sent to the CLI bare (no time line or screen note in front), or the CLI would not see a command.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const NEON_COMMANDS = [
  { name: 'new', args: '', about: 'End this conversation segment and start a fresh one (its brief carries forward).' },
  { name: 'recover', args: '', about: 'Recover the chat after a run got stuck.' },
  { name: 'student', args: '[on|off]', about: 'Mark this segment as student data (only the private engine may answer it), or unmark it.' },
  { name: 'authorize', args: '[minutes] [code|secrets] <admin code>', about: 'Start admin elevation with your admin code. Main chat only; the code never reaches an engine or the log.' },
  { name: 'job', args: '<what you want built>', about: 'Plan and build it as a job: a plan to approve, each step to the model that does it best, checks, review, then ship.' },
  { name: 'fix', args: '<the small change>', about: 'A quick fix: sized first, made in a scratch copy, then one card with the diff to apply.' },
  { name: 'brainstorm', args: '<topic>', about: 'Think it through with the thinker (read-only). Inside: "build it" or /build, /panel, /save; /chat ends it.' },
];
const NEON_NAMES = new Set(NEON_COMMANDS.map((c) => c.name));

// Claude Code built-ins that cannot work here: they need Claude's own Read/Bash/Edit tools (which the chat does not give it) or a terminal.
export const CLAUDE_UNUSABLE = new Set(['init', 'review', 'security-review', 'pr-comments', 'add-dir', 'agents', 'bug', 'clear', 'config', 'doctor', 'exit', 'export',
  'help', 'hooks', 'ide', 'install-github-app', 'login', 'logout', 'mcp', 'memory', 'model', 'permissions', 'resume', 'status', 'statusline', 'terminal-setup', 'upgrade', 'vim']);

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/; // plugin commands look like plugin:name
const ENGINES = new Set(['claude-code', 'opencode', 'codex', 'qwen', 'agy']);

// One engine's raw list -> the commands that work from the chat, sorted, de-duplicated, never shadowing a Neon command.
export function usableCommands(engine, raw) {
  if (!Array.isArray(raw)) return [];
  const out = new Set();
  for (const x of raw) {
    const n = String(typeof x === 'string' ? x : x?.name ?? '').replace(/^\//, '');
    if (!NAME.test(n) || NEON_NAMES.has(n.toLowerCase())) continue;
    if (engine === 'claude-code' && CLAUDE_UNUSABLE.has(n.toLowerCase())) continue;
    out.add(n);
  }
  return [...out].sort((a, b) => a.localeCompare(b)).slice(0, 200);
}

// "/name args" -> { name, args } when name is one of `list`; otherwise null (an ordinary message, or a Neon command).
export function matchCommand(text, list) {
  const m = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,63})(?:\s+([\s\S]*))?$/.exec(String(text ?? '').trim());
  if (!m || NEON_NAMES.has(m[1].toLowerCase())) return null;
  const hit = (list ?? []).find((n) => n === m[1]);
  return hit ? { name: hit, args: (m[2] ?? '').trim() } : null;
}

export class CommandCache {
  constructor({ file, now = Date.now } = {}) {
    this.file = file; this.now = now; this.byEngine = {};
    try { const j = JSON.parse(readFileSync(file, 'utf8')); for (const [k, v] of Object.entries(j ?? {})) if (ENGINES.has(k) && Array.isArray(v?.commands)) this.byEngine[k] = { commands: usableCommands(k, v.commands), at: String(v.at ?? '') }; } catch {}
  }
  // Returns true when the list changed (and was saved).
  update(engine, raw) {
    if (!ENGINES.has(engine) || !Array.isArray(raw)) return false;
    const commands = usableCommands(engine, raw), prev = this.byEngine[engine]?.commands ?? null;
    const same = prev && prev.length === commands.length && prev.every((c, i) => c === commands[i]);
    this.byEngine[engine] = { commands, at: new Date(this.now()).toISOString() };
    if (this.file) { try { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify(this.byEngine)); } catch {} }
    return !same;
  }
  get(engine) { return this.byEngine[engine]?.commands ?? []; }
  // What the composer shows: Neon's own, then each engine's (with when the list was last seen; an engine never run yet is simply absent).
  list() { return { neon: NEON_COMMANDS, engines: Object.fromEntries(Object.entries(this.byEngine).map(([k, v]) => [k, { commands: v.commands, seenAt: v.at }])) }; }
}
