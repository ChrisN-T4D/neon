// The housekeeping jobs on the Schedules list. Each one does real work and answers { ok, detail, notice?, signature? }.
// A job with nothing to do says so; a job that cannot work fails. None of them reports "ok" for work it did not do.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { ensureDir, readJson, writeJsonAtomic } from '../config.mjs';
import { findBinary, probeOpenAIEndpoint } from '../engines/registry.mjs';
import { scrub } from '../ops/broker.mjs';
import { askLocal } from './local-model.mjs';

const run = promisify(execFile);
const DISK_LIMIT = 85; // percent used
const QUIET_MS = 30 * 60 * 1000; // distill leaves a conversation alone while it is still going

// Kinds that came over from the old Neon and have no job to do here. They are shown with the reason and never run.
export const RETIRED = {
  'due-scan': 'The Board is retired; the morning brief lists the to-dos that are due.',
  'board-review': 'The Board is retired.',
  'index-documents': 'No document folders were ever chosen.',
  'repo-snapshot': 'The nightly snapshot timer on the server already does this.',
  'refresh-instructions': 'Neon 1.0 builds its instructions fresh for every message.',
};

const SECRET_SHAPES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key removed]'],
  [/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,})/g, '***'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '***'],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1***@'],
  [/\b((?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, '$1***'],
];

/** Take saved token values and anything shaped like a credential out of text that is about to be kept. */
export function redact(text, tokenStore = null) {
  const saved = tokenStore ? tokenStore.list().map((t) => tokenStore.get(typeof t === 'string' ? t : t.name)) : [];
  return SECRET_SHAPES.reduce((out, [re, to]) => out.replace(re, to), scrub(text, saved));
}

function readEvents(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a half-written line */ }
  }
  return out;
}

// A turn is the user's message (plus anything added while it ran) and the reply to it.
function turnsOf(events) {
  const turns = [];
  let open = null;
  for (const ev of events) {
    if (ev.type === 'user') {
      if (ev.steered && open) open.users.push(ev);
      else open = { users: [ev], reply: null };
    } else if (ev.type === 'assistant' && open) {
      open.reply = ev;
      turns.push(open);
      open = null;
    }
  }
  return turns;
}

const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * The saved chats as notes, one per conversation segment. Left out: Writing documents,
 * local-only projects, any chat in Private mode now, every turn marked private,
 * scheduled runs, and failed turns. Non-private turns that auto-routed to a local engine
 * (such as Voice or quick Chat) are included so Memory holds continuity across surfaces.
 */
export function readTranscripts({ dataDir, projectRegistry, registry, tokenStore = null, ownerName = 'Owner' }) {
  const root = path.join(dataDir, 'sessions');
  let scopes = [];
  try { scopes = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; }

  const out = [];
  for (const scope of scopes.sort()) {
    if (scope === 'writing' || /^doc-[0-9a-f]{24}$/.test(scope)) continue;
    if (scope.startsWith('proj-') && projectRegistry?.get(scope.slice(5))?.localOnly) continue;
    if (readJson(path.join(root, scope, 'state.json'), {})?.localOnly) continue;

    const segments = [[]];
    for (const ev of readEvents(path.join(root, scope, 'events.jsonl'))) {
      if (ev.type === 'segment_rollover') segments.push([]);
      else segments.at(-1).push(ev);
    }

    for (const events of segments) {
      const turns = turnsOf(events).filter(({ users, reply }) => !reply.error
        && reply.text !== '(no output)'
        && ![...users, reply].some((e) => e.private)
        && !String(users[0].text || '').startsWith('[Scheduled:'));
      if (!turns.length) continue;

      const started = new Date(events[0].ts);
      const date = localDate(started);
      const name = `${date}-v1-${scope.replace(/[^A-Za-z0-9-]+/g, '-').slice(0, 60)}-${events[0].seq}`;
      const lines = ['---', 'source: neon-chat', `chat: ${scope}`, `date: ${date}`, '---', '', '## Conversation', ''];
      for (const { users, reply } of turns) {
        for (const u of users) {
          const at = new Date(u.ts);
          lines.push(`**${ownerName}** (${pad(at.getHours())}:${pad(at.getMinutes())}):`, '', String(u.text || '').trim(), '');
        }
        const at = new Date(reply.ts);
        lines.push(`**${reply.engine}** (${pad(at.getHours())}:${pad(at.getMinutes())}):`, '');
        for (const tool of reply.tools || []) lines.push(`- tool: ${tool}`);
        lines.push('', String(reply.text || '').trim(), '');
      }
      out.push({
        name,
        scope,
        text: redact(lines.join('\n'), tokenStore).slice(0, 2_000_000),
        lastTs: Date.parse(turns.at(-1).reply.ts) || 0,
      });
    }
  }
  return out;
}

const hashOf = (text) => createHash('sha256').update(text).digest('hex');
// "Web-shop deploy procedure" and "Web shop deploy procedure." are the same note.
const sameTitle = (title) => String(title).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// A project chat's notes belong to that project. The model only chooses for the other chats.
const noteScope = (chat, chosen) => (chat.startsWith('proj-') ? `project:${chat.slice(5)}` : chosen.replace(/^project:proj-/, 'project:'));

const DISTILL_SYSTEM = `You read one finished conversation between a user and an assistant and pick out knowledge worth remembering for months.
Keep only durable knowledge: how something is set up, a decision and its reason, a rule the user gave, a procedure that worked.
NEVER include: passwords, keys, tokens or other secrets; student, class roster or grade information; health or money details;
personal information about other people; anything that only mattered during this conversation.
Most conversations have nothing worth keeping. Then answer {"notes":[]}.
Answer with JSON only: {"notes":[{"title":"short title","body":"2-6 sentences","kind":"fact|rule|procedure|pointer|decision|constraint","scope":"global or project:NAME"}]}`;

export function parseNotes(text, max = 3) {
  const match = String(text || '').match(/\{[\s\S]*\}/);
  if (!match) throw new Error('the local model did not answer with JSON');
  const notes = JSON.parse(match[0]).notes;
  if (!Array.isArray(notes)) throw new Error('the local model answer had no notes list');
  const kinds = new Set(['fact', 'rule', 'procedure', 'pointer', 'decision', 'constraint']);
  return notes
    .filter((n) => n && typeof n.title === 'string' && typeof n.body === 'string' && n.title.trim() && n.body.trim())
    .slice(0, max)
    .map((n) => ({
      title: n.title.trim().slice(0, 120),
      body: n.body.trim().slice(0, 4000),
      kind: kinds.has(n.kind) ? n.kind : 'fact',
      scope: /^(global|(profile|project):[A-Za-z0-9_-]{1,40})$/.test(n.scope) ? n.scope : 'global',
    }));
}

function diskUse(dir) {
  const s = fs.statfsSync(dir);
  const used = s.blocks - s.bfree;
  return Math.round((used / (used + s.bavail)) * 100);
}

export function createTasks({ cfg, dataDir, memoryClient, projectRegistry, registry, tokenStore, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const stateDir = path.join(dataDir, 'schedule-state');
  const stateFile = (name) => path.join(ensureDir(stateDir), `${name}.json`);
  const transcripts = () => readTranscripts({ dataDir, projectRegistry, registry, tokenStore, ownerName: cfg.neon.owner?.name });

  async function archiveChats() {
    const file = stateFile('archive');
    const sent = readJson(file, {});
    const all = transcripts();
    const changed = all.filter((t) => sent[t.name] !== hashOf(t.text));
    let done = 0;
    for (const t of changed) {
      const r = await memoryClient.curator('archive', { name: t.name, text: t.text }, 30_000);
      if (!r.ok) return { ok: false, detail: `The memory service did not take a chat (${r.data?.error || r.error || `HTTP ${r.status}`}); ${done} of ${changed.length} saved.` };
      sent[t.name] = hashOf(t.text);
      writeJsonAtomic(file, sent);
      done += 1;
    }
    return { ok: true, detail: done ? `Saved ${done} conversation(s) into the vault.` : `Nothing new to save (${all.length} already up to date).` };
  }

  async function distillSessions() {
    const file = stateFile('distill');
    const done = readJson(file, {});
    const ready = transcripts()
      .filter((t) => Date.now() - t.lastTs > QUIET_MS && done[t.name] !== hashOf(t.text))
      .sort((a, b) => a.lastTs - b.lastTs);
    let read = 0;
    let proposed = 0;
    let repeats = 0;
    const known = new Set(ready.length ? (await memoryClient.pendingTitles()).map(sameTitle) : []);
    for (const t of ready.slice(0, 6)) {
      const answer = await askLocal(cfg.neon.localModel, DISTILL_SYSTEM, t.text.slice(0, 24_000));
      for (const note of parseNotes(answer)) {
        if (known.has(sameTitle(note.title))) { repeats += 1; continue; }
        const r = await memoryClient.propose({
          ...note,
          scope: noteScope(t.scope, note.scope),
          title: redact(note.title, tokenStore),
          body: redact(note.body, tokenStore),
          agent: 'neon-distill',
          sources: `_chat-archive/${t.name}.md`,
        });
        if (!r.ok) return { ok: false, detail: `The memory service refused a note: ${r.error}` };
        known.add(sameTitle(note.title));
        proposed += 1;
      }
      done[t.name] = hashOf(t.text);
      writeJsonAtomic(file, done);
      read += 1;
    }
    if (!read) return { ok: true, detail: 'No finished conversation to read.' };
    const left = ready.length - read;
    return { ok: true, detail: `Read ${read} conversation(s), proposed ${proposed} note(s)${repeats ? `, skipped ${repeats} already waiting` : ''}${left ? `, ${left} left for next time` : ''}.` };
  }

  async function indexVault() {
    const { request, pending } = cfg.neon.memory?.reindex || {};
    if (!request?.length || !pending?.length) return { ok: false, detail: 'No re-index command is set (memory.reindex in neon.json).' };
    await run(request[0], request.slice(1), { timeout: 30_000 });
    for (let i = 0; i < 24; i++) {
      await wait(5000);
      try {
        await run(pending[0], pending.slice(1), { timeout: 15_000 });
      } catch (err) {
        // Exit 1 with nothing on stderr is "the request is gone"; anything else is the check itself failing.
        if (err.code === 1 && !String(err.stderr || '').trim()) return { ok: true, detail: 'The search indexer picked up the request.' };
        return { ok: false, detail: `Could not check on the indexer: ${String(err.stderr || err.message).trim().slice(0, 160)}` };
      }
    }
    return { ok: false, detail: 'The search indexer did not pick up the request within 2 minutes.' };
  }

  async function memoryReview() {
    const r = await memoryClient.curator('status');
    if (!r.ok) return { ok: false, detail: `The memory service did not answer (${r.error || `HTTP ${r.status}`}).` };
    const waiting = Array.isArray(r.data?.pending) ? r.data.pending.length : Number(r.data?.pending);
    if (!Number.isFinite(waiting)) return { ok: false, detail: 'The memory service gave no count of waiting notes.' };
    if (!waiting) return { ok: true, detail: 'No memory notes waiting.' };
    const text = `${waiting} memory note(s) waiting for review in Settings > Memory.`;
    return { ok: true, detail: text, notice: text };
  }

  async function health() {
    const problems = [];
    const good = [];
    for (const dir of cfg.neon.health?.disks || ['/']) {
      try {
        const pct = diskUse(dir);
        if (pct >= DISK_LIMIT) problems.push({ key: `disk ${dir}`, text: `disk ${dir} is ${pct}% full` });
        else good.push(`disk ${dir} ${pct}%`);
      } catch (err) {
        problems.push({ key: `disk ${dir}`, text: `disk ${dir} cannot be read (${err.code || err.message})` });
      }
    }
    const model = await probeOpenAIEndpoint(cfg.neon.localModel?.baseUrl, 8000);
    if (model.ok) good.push('local model');
    else problems.push({ key: 'local model', text: `local model is not answering (${model.error})` });
    const mem = await memoryClient.health();
    for (const [key, label] of [['memq', 'memory service'], ['qmd', 'search']]) {
      if (mem[key].ok) good.push(label);
      else problems.push({ key: label, text: `${label} is not answering` });
    }
    const engines = registry.list().filter((e) => e.enabled !== false);
    const missing = engines.filter((e) => !findBinary(e.bin || e.id));
    for (const e of missing) problems.push({ key: `engine ${e.id}`, text: `engine ${e.id} is not installed` });
    if (!missing.length) good.push(`${engines.length} engines`);

    if (!problems.length) return { ok: true, detail: `All good: ${good.join(', ')}.` };
    return { ok: false, detail: problems.map((p) => p.text).join('; '), signature: problems.map((p) => p.key).sort().join(',') };
  }

  return {
    'archive-chats': archiveChats,
    'distill-sessions': distillSessions,
    'index-vault': indexVault,
    'memory-review': memoryReview,
    health,
  };
}
