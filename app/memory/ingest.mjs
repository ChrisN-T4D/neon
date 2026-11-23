// Putting what people already have into Neon's memory. Three ways in (all end as ordinary memq proposals, so memq's refusals of secrets and student data apply):
//   about(answers)   a short interview -> a handful of notes, deterministic, no model
//   start({...})     folders of notes or uploaded files -> notes, by reading each file (the LOCAL model picks out what is worth keeping, or each file is kept as a note as it is)
//   paste({...})     one pasted text
// It also makes sure the vault begins with its conventions note, files proposals on request, and remembers which files it has read (by content hash), so
// running an import again only does what is new. Only the local model ever reads the text, never a cloud engine.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { askLocal } from '../jobs/kinds/distill.mjs';
import { BINARY, IMAGE, extractText } from './extract.mjs';
import { CONVENTIONS, KINDS, MAX_BODY, aboutNotes, chunkText, destOf, readable, slug, validScope, READABLE } from './structure.mjs';

export const IMPORT_SYSTEM = `You turn a person's own notes into a memory for their assistant, Neon. You are given one part of one document, its title, and a suggested scope.
Pick out what is worth remembering: decisions and their reasons, preferences and rules, how things are set up, procedures that worked, constraints, and facts about the
person's projects and life that an assistant should know. Write each as ONE atomic note: a short title, and 1 to 6 sentences that make sense on their own (never "as above").
Skip chit-chat, drafts, bare lists of links, and anything that will be stale within weeks.
NEVER include secrets (passwords, tokens, keys, private URLs with credentials), student or roster data, or other people's private details. When in doubt leave it out; an empty list is a good answer.
Reply with JSON only: {"notes":[{"title":"short title","body":"the fact","kind":"fact","scope":"<scope>","tier0":false,"summary":""}]}
kind is one of ${KINDS.join(', ')}. scope is the suggested scope, or "global" when the note is about the person in general, or "profile:<area>" (code, writing, home, teaching, ops) for an area of their work.
Set tier0 true, with a one-line summary, only for a very few facts every conversation needs (who the person is, a hard rule).`;

export function parseImportNotes(text, { max = 4, hint = 'global' } = {}) {
  const m = /\{[\s\S]*\}/.exec(String(text ?? '')); if (!m) return [];
  let v; try { v = JSON.parse(m[0]); } catch { return []; }
  return (Array.isArray(v?.notes) ? v.notes : []).filter((n) => n && typeof n.title === 'string' && typeof n.body === 'string' && n.title.trim() && n.body.trim()).slice(0, max).map((n) => {
    // the model may move a note to "global" or to an area of work, but it may not invent a different project than the folder the note came from
    const scope = validScope(n.scope) && (n.scope === 'global' || n.scope.startsWith('profile:') || n.scope === hint) ? n.scope : hint;
    const note = { title: n.title.trim().slice(0, 120), body: n.body.trim().slice(0, MAX_BODY), kind: KINDS.includes(n.kind) ? n.kind : 'fact', scope };
    if (n.tier0 === true && typeof n.summary === 'string' && n.summary.trim()) Object.assign(note, { tier0: true, summary: n.summary.trim().slice(0, 200) });
    return note;
  });
}

// Which scope a file's notes start in, from where the person kept it: the folder inside the one they picked is a project; a loose file takes the picked folder's name.
export function hintFor(folder, rel) {
  const base = String(folder ?? '').replace(/\/+$/, ''), inside = base && rel.startsWith(`${base}/`) ? rel.slice(base.length + 1) : rel, seg = inside.split('/').filter(Boolean);
  const id = slug(seg.length > 1 ? seg[0] : base.split('/').pop());
  return id ? `project:${id}` : 'global';
}

const MAX_UPLOAD_BYTES = 12_000_000;
// memq turns a title into a file name cut at 60 characters, so the numbered parts of a long title would all become the same file: keep room for " (part 12)".
const shortTitle = (t) => (t.length > 48 ? t.slice(0, 48).replace(/\s+\S*$/, '').trim() || t.slice(0, 48) : t);
const idle = () => ({ state: 'idle' });
const httpError = (status, message) => Object.assign(new Error(message), { status });
const PID = /^proposed (\S+);/, APPROVED = /approved -> (\S+)/;

export function createImporter({ curator, propose, llm = null, fetchImpl = fetch, stateFile = null, collect = null, extract = extractText, keepSearchable = null, afterFiling = null, now = () => Date.now(), maxFiles = 50, maxChunks = 6, llmTimeoutMs = 300000 } = {}) {
  if (!curator || !propose) throw new Error('curator and propose are required');
  let progress = idle(), running = false, cancelled = false;
  const blank = () => ({ files: {}, about: {}, seeded: false });
  const load = () => { try { return { ...blank(), ...JSON.parse(readFileSync(stateFile, 'utf8')) }; } catch { return blank(); } };
  let ledger = stateFile && existsSync(stateFile) ? load() : blank();
  const save = () => { if (!stateFile) return; const tmp = `${stateFile}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(ledger)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, stateFile); };
  const existing = async () => new Map((await curator.index()).map((n) => [n.path, n]));

  // One note, through memq: propose, and (when asked) keep it at once. Returns where it ended up.
  // `seen` is every path already in the vault plus this run's; `batch` is this run's alone. A note that is already in the vault is a duplicate and is skipped;
  // two files of one import with the same name are different notes, so the second is numbered.
  async function file(spec, { autoFile, source, seen, batch }) {
    let title = spec.title;
    if (seen.has(destOf(spec.scope, title)) && !spec.supersedes) {
      if (!spec.suffix || !batch?.has(destOf(spec.scope, title))) return { duplicate: true };
      for (let n = 2; n <= 6 && seen.has(destOf(spec.scope, title)); n++) title = `${shortTitle(spec.title)} (${n})`;
      if (seen.has(destOf(spec.scope, title))) return { duplicate: true };
    }
    const text = await propose({ scope: spec.scope, title, body: spec.body, kind: spec.kind, agent: 'neon-import', ...(source ? { sources: source } : {}), ...(spec.tier0 ? { tier0: true, summary: spec.summary } : {}), ...(spec.supersedes ? { supersedes: spec.supersedes } : {}) });
    const pid = PID.exec(String(text))?.[1]; if (!pid) throw new Error(String(text).slice(0, 160));
    let path = null;
    if (autoFile) { path = APPROVED.exec(String(await curator.approve(pid)))?.[1] ?? null; }
    seen.add(destOf(spec.scope, title)); batch?.add(destOf(spec.scope, title));
    return { pid, path, filed: !!autoFile, tier0: !!spec.tier0 };
  }

  const finishUp = async (tier0) => { try { await afterFiling?.({ tier0 }); } catch { /* search and instructions catch up on their own schedule */ } };

  // The vault starts with its conventions note (how it is organised). Idempotent: a vault that has it, or whose owner already filed it, is left alone.
  async function seed() {
    const have = await existing();
    if (have.has(destOf(CONVENTIONS.scope, CONVENTIONS.title))) { if (!ledger.seeded) { ledger.seeded = true; save(); } return { created: false }; }
    await file({ ...CONVENTIONS }, { autoFile: true, source: null, seen: new Set(have.keys()) });
    ledger.seeded = true; save(); await finishUp(false);
    return { created: true };
  }

  async function about(answers, { autoFile = true } = {}) {
    const specs = aboutNotes(answers);
    if (!specs.length) throw httpError(400, 'Write at least one answer first.');
    const seeded = await seed(), have = await existing(), seen = new Set(have.keys()), made = [], failed = [];
    let tier0 = false;
    for (const spec of specs) {
      const dest = destOf(spec.scope, spec.title), old = ledger.about[spec.key];
      const supersedes = old && have.has(old) ? old : have.has(dest) ? dest : undefined; // answering again replaces the note, never a second copy
      try {
        const r = await file({ ...spec, supersedes }, { autoFile, source: null, seen });
        made.push({ title: spec.title, scope: spec.scope, filed: r.filed, replaced: !!supersedes }); tier0 ||= !!spec.tier0 && r.filed;
        if (r.path) { ledger.about[spec.key] = r.path; seen.add(r.path); }
      } catch (e) { failed.push({ title: spec.title, reason: String(e.message).slice(0, 200) }); }
    }
    save(); if (made.some((m) => m.filed)) await finishUp(tier0);
    return { made, failed, structured: seeded.created };
  }

  // Read one document and turn it into notes. `mode` is "distill" (the local model) or "asis" (each part kept as written).
  async function processDoc(doc, { mode, autoFile, seen, batch, counts, hint }) {
    const { title, text } = readable(doc.name, doc.text);
    if (!text) return;
    const chunks = chunkText(text, mode === 'distill' ? 6000 : MAX_BODY).slice(0, maxChunks);
    for (let i = 0; i < chunks.length; i++) {
      if (cancelled) return;
      let specs;
      if (mode === 'distill') {
        let reply; try { reply = await askLocal(llm, `Document: ${title}\nSuggested scope: ${hint}\n\n${chunks[i]}`, { fetchImpl, timeoutMs: llmTimeoutMs, system: IMPORT_SYSTEM }); }
        catch (e) { counts.modelErrors++; throw Object.assign(new Error(`The local model did not answer (${String(e.message).slice(0, 100)}).`), { fatalIfRepeated: true }); }
        counts.modelErrors = 0;
        specs = parseImportNotes(reply, { hint });
      } else specs = [{ title: chunks.length > 1 ? `${shortTitle(title)} (part ${i + 1})` : title, body: chunks[i], kind: 'fact', scope: hint, suffix: true }];
      for (const spec of specs) {
        try {
          const r = await file(spec, { autoFile, source: doc.source, seen, batch });
          if (r.duplicate) counts.duplicate++; else { counts.proposed++; if (r.filed) counts.filed++; counts.tier0 ||= r.tier0 && r.filed; }
        } catch (e) {
          if (/inbox is full/i.test(e.message)) throw Object.assign(new Error('The review inbox is full (200 notes waiting). Keep or drop some, then import again: files already read are remembered.'), { stop: true });
          counts.skipped++; if (progress.problems.length < 15) progress.problems.push(`${doc.name}: ${String(e.message).slice(0, 140)}`);
        }
      }
    }
  }

  async function run(docs, opts, folders) {
    const seen = new Set((await existing()).keys()), batch = new Set(), counts = { proposed: 0, filed: 0, duplicate: 0, skipped: 0, tier0: false, modelErrors: 0 };
    progress.notes = counts;
    try {
      await seed().catch(() => {});
      for (let doc of docs) {
        if (cancelled) break;
        progress.current = doc.name;
        let raw; try { raw = await doc.load(); } catch (e) { counts.skipped++; progress.done++; if (progress.problems.length < 15) progress.problems.push(`${doc.name} could not be opened (${String(e.message).slice(0, 80)})`); continue; }
        const hash = createHash('sha256').update(raw.buffer ?? raw.text).digest('hex');
        if (ledger.files[hash]) { progress.alreadyRead++; progress.done++; continue; }
        if (raw.buffer) { // a PDF or Word file: its text first (a PDF is read in a locked-down child process, see extract.mjs)
          const x = await extract(doc.name, raw.buffer);
          if (x.reason) { counts.skipped++; progress.done++; if (progress.problems.length < 15) progress.problems.push(`${doc.name} ${x.reason}`); continue; }
          raw = { text: x.text }; if (x.note && progress.problems.length < 15) progress.problems.push(`${doc.name}: ${x.note}`);
        }
        doc = { ...doc, text: raw.text };
        try { await processDoc(doc, { mode: opts.mode, autoFile: opts.autoFile, seen, batch, counts, hint: doc.hint }); }
        catch (e) { if (e.stop) { progress.state = 'paused'; progress.message = e.message; break; } if (e.fatalIfRepeated && counts.modelErrors >= 3) { progress.state = 'failed'; progress.message = `${e.message} Nothing more was read; check it under Settings > Engines and try again.`; break; } if (progress.problems.length < 15) progress.problems.push(`${doc.name}: ${String(e.message).slice(0, 140)}`); counts.skipped++; progress.done++; continue; }
        ledger.files[hash] = { name: doc.name, at: new Date(now()).toISOString() }; save();
        progress.done++;
      }
      if (progress.state === 'running') progress.state = cancelled ? 'cancelled' : 'done';
      if (opts.keepOriginals && folders?.length && keepSearchable && progress.state === 'done') { try { await keepSearchable(folders); progress.originals = true; } catch (e) { progress.problems.push(`keeping the originals searchable failed: ${String(e.message).slice(0, 120)}`); } }
      if (counts.filed) await finishUp(counts.tier0);
    } catch (e) { progress.state = 'failed'; progress.message = String(e.message).slice(0, 200); }
    progress.finishedAt = new Date(now()).toISOString(); progress.current = null;
    const c = progress.notes;
    progress.summary = `${progress.done} file${progress.done === 1 ? '' : 's'} read${progress.alreadyRead ? ` (${progress.alreadyRead} already done before)` : ''}: ${c.proposed} note${c.proposed === 1 ? '' : 's'} ${opts.autoFile ? 'filed' : 'waiting for your review'}${c.duplicate ? `, ${c.duplicate} already in memory` : ''}${c.skipped ? `, ${c.skipped} skipped` : ''}.`;
    running = false;
  }

  return {
    status: () => ({ ...progress, ...(progress.notes ? { notes: { ...progress.notes } } : {}), problems: progress.problems ? [...progress.problems] : undefined, running }),
    cancel() { if (running) cancelled = true; return running; },
    seed, about,

    // folders: { folders: [...] }  or  files: [{ name, text }]; options: mode (distill | asis), scope (uploads), autoFile, keepOriginals
    async start({ folders = null, files = null, mode, scope = 'global', autoFile = false, keepOriginals = false, limit = maxFiles } = {}) {
      if (running) throw httpError(409, 'An import is already running. Wait for it, or cancel it.');
      mode = mode === 'distill' || mode === 'asis' ? mode : llm ? 'distill' : 'asis';
      if (mode === 'distill' && !llm) throw httpError(409, 'Letting Neon pick out what matters needs a local model, and none is set up. Choose "Keep each file as a note", or set up a local model first.');
      let docs = [], problems = [];
      if (folders) {
        if (!collect) throw httpError(409, 'Importing a workspace folder is not available here.');
        const got = collect({ folders }); problems = [...(got.refused ?? []).map((r) => `refused: ${r}`), ...(got.held ? [`${got.held} secret or student files were left out`] : [])];
        docs = got.files.map((f) => ({ name: f.rel, hint: hintFor(f.folder, f.rel), source: f.rel, load: f.load ?? (async () => ({ text: f.text })) }));
      } else if (Array.isArray(files)) {
        if (!validScope(scope)) throw httpError(400, 'The scope must be global, profile:<area> or project:<name>.');
        const old = files.filter((f) => typeof f?.name === 'string' && /\.doc$/i.test(f.name)).length; let tooBig = 0;
        for (const f of files) {
          if (!f || typeof f.name !== 'string' || !(READABLE.test(f.name) || IMAGE.test(f.name))) continue; // pictures are read by OCR
          const name = f.name.split(/[\\/]/).pop().slice(0, 120);
          if (BINARY.test(name)) { // sent as base64 (the browser cannot make text of a PDF or a Word file)
            if (typeof f.data !== 'string' || !f.data) continue;
            const buffer = Buffer.from(f.data, 'base64'); if (!buffer.length) continue;
            if (buffer.length > MAX_UPLOAD_BYTES) { tooBig++; continue; }
            docs.push({ name, hint: scope, source: null, load: async () => ({ buffer }) });
          } else if (typeof f.text === 'string' && f.text.trim()) { const text = f.text.slice(0, 1_500_000); docs.push({ name, hint: scope, source: null, load: async () => ({ text }) }); }
        }
        const left = files.length - docs.length - old - tooBig;
        if (left > 0) problems.push(`${left} file${left === 1 ? ' was' : 's were'} not readable (Markdown, text, HTML, PDF, Word .docx and pictures of text only), or ${left === 1 ? 'was' : 'were'} empty`);
        if (old) problems.push(`${old} old Word (.doc) file${old === 1 ? '' : 's'} cannot be read: open ${old === 1 ? 'it' : 'them'} in Word and save as .docx`);
        if (tooBig) problems.push(`${tooBig} file${tooBig === 1 ? ' was' : 's were'} too large (over ${MAX_UPLOAD_BYTES / 1048576} MB)`);
      } else throw httpError(400, 'Choose folders or files to import.');
      if (!docs.length) throw httpError(400, `Found nothing readable there: Neon reads Markdown, text, HTML, PDF and Word (.docx) files, and pictures of text.${problems.length ? ` (${problems.join('; ')})` : ''}`);
      const cap = Math.min(Math.max(Number(limit) || maxFiles, 1), 200), over = Math.max(0, docs.length - cap);
      if (over) { docs = docs.slice(0, cap); problems.push(`${over} more files were left for next time (${cap} at a time): import again to continue`); }
      running = true; cancelled = false;
      progress = { state: 'running', mode, total: docs.length, done: 0, alreadyRead: 0, startedAt: new Date(now()).toISOString(), problems, notes: { proposed: 0, filed: 0, duplicate: 0, skipped: 0 }, autoFile: !!autoFile };
      run(docs, { mode, autoFile, keepOriginals }, folders).catch((e) => { progress.state = 'failed'; progress.message = String(e.message).slice(0, 200); running = false; });
      return this.status();
    },

    // One pasted text, now (a single document: quick enough to wait for).
    async paste({ text, title, scope = 'global', mode, autoFile = false } = {}) {
      const body = String(text ?? '').trim();
      if (!body) throw httpError(400, 'Paste some text first.');
      if (body.length > 60000) throw httpError(400, 'That is too long to paste (60,000 characters); import it as a file instead.');
      if (!validScope(scope)) throw httpError(400, 'The scope must be global, profile:<area> or project:<name>.');
      mode = mode === 'distill' && llm ? 'distill' : 'asis';
      const seen = new Set((await existing()).keys()), counts = { proposed: 0, filed: 0, duplicate: 0, skipped: 0, tier0: false, modelErrors: 0 };
      const saved = progress; progress = { problems: [] };
      try { await seed().catch(() => {}); await processDoc({ name: `${String(title || 'Pasted note').slice(0, 80)}.md`, text: title ? `# ${String(title).slice(0, 100)}\n\n${body}` : body, source: null }, { mode, autoFile, seen, batch: new Set(), counts, hint: scope }); }
      finally { const problems = progress.problems; progress = saved; counts.problems = problems; }
      if (counts.filed) await finishUp(counts.tier0);
      return counts;
    },

    // Keep every note that is waiting (after the owner has seen how many). One at a time: each is a git commit.
    async fileAll() {
      const pending = await curator.list(), failed = []; let filed = 0, tier0 = false;
      for (const p of pending) { try { await curator.approve(p.id); filed++; tier0 ||= !!p.tier0; } catch (e) { failed.push({ title: p.title, reason: String(e.message).slice(0, 160) }); } }
      if (filed) await finishUp(tier0);
      return { filed, failed, pending: await curator.list() };
    },

    // What is in memory, by scope: the structure the person can see.
    async structure() {
      const rows = (await curator.index()).filter((n) => n.status === 'active' || !n.status), by = (f) => { const m = new Map(); for (const r of rows) { const k = f(r) ?? 'unsorted'; m.set(k, (m.get(k) ?? 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })); };
      return { total: rows.length, scopes: by((r) => r.scope), kinds: by((r) => r.kind), alwaysLoaded: rows.filter((r) => r.tier0).length };
    },
  };
}
