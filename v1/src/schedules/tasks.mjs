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

const noteTally = (filed, repeats, refused) => `filed ${filed} note(s)${repeats ? `, skipped ${repeats} already known` : ''}${refused ? `, ${refused} refused by the secret or scope check` : ''}`;
const DISTILL_CHUNK_CHARS = 20_000;
const DISTILL_OLD_SLICE = 24_000;
const DISTILL_MAX_NOTES_PER_CHAT = 12;
const DISTILL_STATE_VERSION = 2;

export function projectWing(scope, taxonomy = null) {
  const wings = Array.isArray(taxonomy?.wings) ? taxonomy.wings : [];
  if (!wings.length) return null;
  const wingSet = new Set(wings);
  const raw = String(scope || '').trim().toLowerCase();
  const id = raw.startsWith('proj-')
    ? raw.slice(5)
    : raw.startsWith('project:')
      ? raw.slice(8)
      : raw;
  if (!id) return null;
  if (wingSet.has(id)) return id;
  for (const w of wings) {
    if (id.startsWith(`${w}-`)) return w;
  }
  const byWing = taxonomy?.by_wing && typeof taxonomy.by_wing === 'object' ? taxonomy.by_wing : {};
  for (const w of wings) {
    const rooms = (Array.isArray(byWing[w]) ? byWing[w] : []).map((r) => (typeof r === 'string' ? r : r?.room)).filter(Boolean);
    if (rooms.some((r) => r === id || r === `${id}s` || id === `${r}s` || id.startsWith(`${r}-`) || r.startsWith(`${id}-`))) return w;
  }
  return null;
}

/**
 * Split a chat transcript into turn-aligned chunks under `chunkChars` so long conversations
 * are read in full by the local model instead of truncated at 24k chars.
 */
export function chunkTranscript(text, { chunkChars = DISTILL_CHUNK_CHARS, maxChunks = 60 } = {}) {
  const full = String(text || '');
  if (!full) return [];
  if (full.length <= chunkChars) return [full];

  const convMarker = '## Conversation\n\n';
  const markerIdx = full.indexOf(convMarker);
  const header = markerIdx >= 0 ? full.slice(0, markerIdx + convMarker.length) : '';
  const body = markerIdx >= 0 ? full.slice(markerIdx + convMarker.length) : full;

  // Prefer splitting on archived turn headers like "**Owner** (14:05):"
  const rawParts = body.split(/\n(?=\*\*[^*\n]+\*\* \(\d{2}:\d{2}\):)/);
  const units = [];
  const budget = Math.max(2000, chunkChars - header.length - 80);

  for (const part of rawParts) {
    if (part.length <= budget) {
      units.push(part);
      continue;
    }
    // Fall back to paragraph boundaries, then hard slices for giant single turns.
    const paras = part.split(/\n\n+/);
    let cur = '';
    for (const p of paras) {
      if (p.length > budget) {
        if (cur) { units.push(cur); cur = ''; }
        for (let i = 0; i < p.length; i += budget) units.push(p.slice(i, i + budget));
      } else if (cur && cur.length + 2 + p.length > budget) {
        units.push(cur);
        cur = p;
      } else {
        cur = cur ? `${cur}\n\n${p}` : p;
      }
    }
    if (cur) units.push(cur);
  }

  const slices = [];
  let buf = '';
  for (const u of units) {
    if (buf && buf.length + 2 + u.length > budget) {
      slices.push(buf);
      buf = u;
    } else {
      buf = buf ? `${buf}\n\n${u}` : u;
    }
  }
  if (buf) slices.push(buf);

  const limited = slices.slice(0, maxChunks);
  if (limited.length === 1) return [`${header}${limited[0]}`];
  return limited.map((s, i) => `${header}[Part ${i + 1} of ${limited.length} of this conversation]\n\n${s}`);
}

const DISTILL_SYSTEM_BASE = `You read one finished conversation (or one numbered part of a longer conversation) between a user and an assistant and pick out knowledge worth remembering for months.
Keep only durable knowledge: how something is set up, a decision and its reason, a rule the user gave, a procedure that worked.
NEVER include: passwords, keys, tokens or other secrets; student, class roster or grade information; health or money details;
personal information about other people; anything that only mattered during this conversation.
Most conversations have nothing worth keeping. Then answer {"notes":[]}.`;

export function buildDistillSystem(taxonomy = null) {
  const wings = Array.isArray(taxonomy?.wings) ? taxonomy.wings : [];
  const byWing = taxonomy?.by_wing && typeof taxonomy.by_wing === 'object' ? taxonomy.by_wing : {};
  if (!wings.length) {
    return `${DISTILL_SYSTEM_BASE}\nReturn at most 3 concise notes per part.\nAnswer with JSON only: {"notes":[{"title":"short title","body":"2-6 sentences","kind":"fact|rule|procedure|pointer|decision|constraint","scope":"global or project:NAME"}]}`;
  }
  const lines = wings.map((w) => {
    const rooms = (Array.isArray(byWing[w]) ? byWing[w] : []).map((r) => (typeof r === 'string' ? r : r.room)).filter(Boolean);
    return `- ${w}: ${rooms.join(', ')}`;
  });
  return `${DISTILL_SYSTEM_BASE}
Place every note in the memory palace using an existing wing and room from the list below:
${lines.join('\n')}
Reuse an existing room name from the list above (the same room name may link across wings when appropriate).
Only when NO existing room fits, set "room": null and add a final sentence in "body" starting with "Suggested new room:" for the curator — NEVER invent an unlisted room name.
Return at most 3 concise notes per part.
Answer with JSON only: {"notes":[{"title":"short title","body":"2-6 sentences","kind":"fact|rule|procedure|pointer|decision|constraint","scope":"global or project:NAME","wing":"wing-slug","room":"room-slug-or-null"}]}`;
}

function extractNotesArray(text) {
  const raw = String(text || '');
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      if (Array.isArray(parsed?.notes)) return parsed.notes;
      throw new Error('the local model answer had no notes list');
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  // Recover complete note objects if a reasoning model hits max_tokens mid-array.
  const arrStart = raw.search(/"notes"\s*:\s*\[/);
  if (arrStart < 0) throw new Error('the local model did not answer with JSON');
  const openBracket = raw.indexOf('[', arrStart);
  const recovered = [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  let objStart = -1;
  for (let i = openBracket + 1; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && objStart >= 0) {
        try { recovered.push(JSON.parse(raw.slice(objStart, i + 1))); } catch { /* skip malformed item */ }
        objStart = -1;
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }
  if (recovered.length) return recovered;
  throw new Error('the local model answer had malformed JSON');
}

export function parseNotes(text, maxOrOpts = 3) {
  const opts = typeof maxOrOpts === 'number' ? { max: maxOrOpts } : (maxOrOpts || {});
  const max = Number.isFinite(opts.max) ? opts.max : 3;
  const taxonomy = opts.taxonomy || null;
  const defaultWing = opts.defaultWing || null;
  const validWings = new Set(Array.isArray(taxonomy?.wings) ? taxonomy.wings : []);
  const validRooms = new Set(Array.isArray(taxonomy?.rooms) ? taxonomy.rooms : []);
  if (taxonomy?.by_wing && typeof taxonomy.by_wing === 'object') {
    for (const list of Object.values(taxonomy.by_wing)) {
      if (!Array.isArray(list)) continue;
      for (const r of list) {
        const slug = typeof r === 'string' ? r : r?.room;
        if (slug) validRooms.add(slug);
      }
    }
  }

  const notes = extractNotesArray(text);
  const kinds = new Set(['fact', 'rule', 'procedure', 'pointer', 'decision', 'constraint']);
  return notes
    .filter((n) => n && typeof n.title === 'string' && typeof n.body === 'string' && n.title.trim() && n.body.trim())
    .slice(0, max)
    .map((n) => {
      const out = {
        title: n.title.trim().slice(0, 120),
        body: n.body.trim().slice(0, 4000),
        kind: kinds.has(n.kind) ? n.kind : 'fact',
        scope: /^(global|(profile|project):[A-Za-z0-9_-]{1,40})$/.test(n.scope) ? n.scope : 'global',
      };
      if (validWings.size) {
        const rawWing = typeof n.wing === 'string' ? n.wing.trim().toLowerCase() : '';
        const rawRoom = typeof n.room === 'string' ? n.room.trim().toLowerCase() : '';
        const wing = validWings.has(rawWing)
          ? rawWing
          : (defaultWing && validWings.has(defaultWing) ? defaultWing : null);
        if (wing) out.wing = wing;
        if (validRooms.has(rawRoom)) out.room = rawRoom;
      }
      return out;
    });
}

function isDistilled(entry, text) {
  const hash = hashOf(text);
  if (typeof entry === 'string') {
    // Legacy v1 entries only read the first 24,000 chars; re-read longer chats with chunking.
    return entry === hash && text.length <= DISTILL_OLD_SLICE;
  }
  return Boolean(entry && typeof entry === 'object' && entry.hash === hash && (entry.v || 0) >= DISTILL_STATE_VERSION);
}

function parseArchiveScope(text) {
  const m = String(text || '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return '';
  const line = m[1].split(/\r?\n/).find((l) => l.startsWith('chat:'));
  return line ? line.slice(5).trim() : '';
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

  async function loadPalaceTaxonomy() {
    if (!memoryClient || typeof memoryClient.curator !== 'function') return null;
    try {
      const r = await memoryClient.curator('palace', {}, 10_000);
      if (r?.ok && Array.isArray(r.data?.wings) && r.data.wings.length) return r.data;
    } catch { /* fall back to unlabeled if memq is older or unavailable */ }
    return null;
  }

  async function distillOneChat({ name, scope, text, system, taxonomy, known, chunkChars = DISTILL_CHUNK_CHARS }) {
    const chunks = chunkTranscript(text, { chunkChars });
    const defaultWing = projectWing(scope, taxonomy);
    let filed = 0;
    let repeats = 0;
    let refused = 0;

    for (const chunk of chunks) {
      if (filed >= DISTILL_MAX_NOTES_PER_CHAT) break;
      const answer = await askLocal(cfg.neon.localModel, system, chunk, { maxTokens: 6000 });
      const remaining = DISTILL_MAX_NOTES_PER_CHAT - filed;
      for (const note of parseNotes(answer, { max: Math.min(3, remaining), taxonomy, defaultWing })) {
        if (known.has(sameTitle(note.title))) { repeats += 1; continue; }
        const finalScope = noteScope(scope || '', note.scope);
        const wing = note.wing || projectWing(finalScope, taxonomy);
        const payload = {
          title: redact(note.title, tokenStore),
          body: redact(note.body, tokenStore),
          kind: note.kind,
          scope: finalScope,
          agent: 'neon-distill',
          sources: `_chat-archive/${name}.md`,
        };
        if (wing) payload.wing = wing;
        if (note.room) payload.room = note.room;
        // Straight into the vault: the owner asked for no review step on the distill's own notes.
        const r = await memoryClient.file(payload);
        if (!r.ok) return { ok: false, error: r.error, filed, repeats, refused, chunks: chunks.length };
        known.add(sameTitle(note.title));
        if (r.refused) refused += 1; // the secret or scope check said no to this note; the rest still go in
        else if (r.filed) filed += 1;
        else repeats += 1; // a note with this name is already there
      }
    }
    return { ok: true, filed, repeats, refused, chunks: chunks.length };
  }

  // What the distill must not write again: notes in the vault and proposals still waiting.
  async function knownTitles() {
    const [waiting, filed] = await Promise.all([memoryClient.pendingTitles(), memoryClient.noteTitles()]);
    return new Set([...waiting, ...filed].map(sameTitle));
  }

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

  async function distillSessions({ maxChats = 6, chunkChars = DISTILL_CHUNK_CHARS } = {}) {
    const file = stateFile('distill');
    const done = readJson(file, {});
    const ready = transcripts()
      .filter((t) => Date.now() - t.lastTs > QUIET_MS && !isDistilled(done[t.name], t.text))
      .sort((a, b) => a.lastTs - b.lastTs);
    let read = 0;
    let filed = 0;
    let repeats = 0;
    let refused = 0;
    const known = ready.length ? await knownTitles() : new Set();
    const taxonomy = ready.length ? await loadPalaceTaxonomy() : null;
    const system = buildDistillSystem(taxonomy);

    for (const t of ready.slice(0, maxChats)) {
      const res = await distillOneChat({ name: t.name, scope: t.scope, text: t.text, system, taxonomy, known, chunkChars });
      if (!res.ok) return { ok: false, detail: `The memory service did not take a note: ${res.error}` };
      filed += res.filed;
      repeats += res.repeats;
      refused += res.refused;
      done[t.name] = { hash: hashOf(t.text), v: DISTILL_STATE_VERSION };
      writeJsonAtomic(file, done);
      read += 1;
    }
    if (!read) return { ok: true, detail: 'No finished conversation to read.' };
    const left = ready.length - read;
    return { ok: true, detail: `Read ${read} conversation(s), ${noteTally(filed, repeats, refused)}${left ? `, ${left} left for next time` : ''}.` };
  }

  /**
   * One-time local-only pass over long archived chats (>24k chars) in /vault/_chat-archive/.
   * Only reads chats past the old 24k cutoff (from chunk 2 onward or full text), tracked in distill-backfill.json.
   */
  async function distillLongArchives({ minBytes = DISTILL_OLD_SLICE + 1, limit = 200, v1Only = false, chunkChars = DISTILL_CHUNK_CHARS, onProgress = null } = {}) {
    const listRes = await memoryClient.curator('archives', {}, 15_000);
    if (!listRes?.ok || !Array.isArray(listRes.data?.archives)) {
      return { ok: false, detail: `Could not list chat archives (${listRes?.data?.error || listRes?.error || `HTTP ${listRes?.status}`}).` };
    }
    const file = stateFile('distill-backfill');
    const done = readJson(file, {});
    const candidates = listRes.data.archives
      .filter((a) => a.bytes >= minBytes && (!v1Only || a.name.includes('-v1-')))
      .filter((a) => !done[a.name]);

    if (!candidates.length) return { ok: true, detail: 'No long archived conversations left to backfill.' };
    const known = await knownTitles();
    const taxonomy = await loadPalaceTaxonomy();
    const system = buildDistillSystem(taxonomy);

    let read = 0;
    let filed = 0;
    let repeats = 0;
    let refused = 0;
    let failed = 0;
    let consecutiveFailures = 0;
    for (const item of candidates.slice(0, limit)) {
      const doc = await memoryClient.curator('archive-read', { name: item.name }, 20_000);
      if (!doc?.ok || typeof doc.data?.text !== 'string') {
        return { ok: false, detail: `Could not read archive ${item.name} after ${read} chat(s).` };
      }
      const text = redact(doc.data.text, tokenStore);
      const scope = parseArchiveScope(text);
      if (scope === 'writing' || /^doc-[0-9a-f]{24}$/.test(scope)) {
        done[item.name] = { skipped: 'writing', v: DISTILL_STATE_VERSION };
        writeJsonAtomic(file, done);
        continue;
      }
      if (scope.startsWith('proj-') && projectRegistry?.get(scope.slice(5))?.localOnly) {
        done[item.name] = { skipped: 'localOnly', v: DISTILL_STATE_VERSION };
        writeJsonAtomic(file, done);
        continue;
      }
      let res;
      try {
        res = await distillOneChat({ name: item.name, scope, text, system, taxonomy, known, chunkChars });
      } catch (err) {
        failed += 1;
        consecutiveFailures += 1;
        if (typeof onProgress === 'function') {
          try { onProgress({ index: read + failed, total: Math.min(candidates.length, limit), name: item.name, error: err.message }); } catch {}
        }
        if (consecutiveFailures >= 5) {
          return { ok: false, detail: `Stopped after 5 consecutive local-model errors (${err.message}); backfilled ${read} chat(s), filed ${filed} note(s).` };
        }
        continue;
      }
      consecutiveFailures = 0;
      if (!res.ok) return { ok: false, detail: `The memory service did not take a note on ${item.name}: ${res.error}` };
      filed += res.filed;
      repeats += res.repeats;
      refused += res.refused;
      done[item.name] = { hash: hashOf(text), chunks: res.chunks, filed: res.filed, v: DISTILL_STATE_VERSION };
      writeJsonAtomic(file, done);
      read += 1;
      if (typeof onProgress === 'function') {
        try { onProgress({ index: read, total: Math.min(candidates.length, limit), name: item.name, chunks: res.chunks, filed: res.filed, repeats: res.repeats }); } catch {}
      }
    }
    const left = candidates.length - read;
    return {
      ok: failed === 0,
      detail: `Backfilled ${read} long chat(s), ${noteTally(filed, repeats, refused)}${failed ? `, ${failed} failed` : ''}${left ? `, ${left} left` : ''}.`,
    };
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
    'distill-long-archives': distillLongArchives,
    'index-vault': indexVault,
    'memory-review': memoryReview,
    health,
  };
}
