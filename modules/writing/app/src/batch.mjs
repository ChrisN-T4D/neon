// Class queue: grade a folder of papers one after another with the local model (the model is single-slot, so strictly one at a time).
// State lives on disk so a restart never loses the queue; after a restart a running batch comes back PAUSED and waits for the user.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import * as grader from './grader.mjs';
import { audit, errWhere } from './session.mjs';

const DATA = () => process.env.WORKBENCH_DATA || `${homedir()}/assistant-workbench/data`;
const DIR = () => `${DATA()}/batches`;
const fileOf = (id) => `${DIR()}/${id}.json`;
const save = (b) => { mkdirSync(DIR(), { recursive: true }); writeFileSync(fileOf(b.id), JSON.stringify(b, null, 1)); };
export const getBatch = (id) => (existsSync(fileOf(id)) ? JSON.parse(readFileSync(fileOf(id), 'utf8')) : null);
export function listBatches(folder) {
  if (!existsSync(DIR())) return [];
  return readdirSync(DIR()).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(`${DIR()}/${f}`, 'utf8'))).filter((b) => !folder || b.folder === folder).sort((a, b) => b.created.localeCompare(a.created))
    .map(({ items, ...b }) => ({ ...b, counts: count(items) }));
}
const count = (items) => items.reduce((c, i) => ({ ...c, [i.status]: (c[i.status] || 0) + 1 }), { queued: 0, running: 0, done: 0, failed: 0, skipped: 0 });

let ctx = null; let busy = false;
const emitB = (b, type, data = {}) => ctx.emit(b.folder, type, { batch: b.id, ...data }, 'Grader (local model)');

/** Wire in the Nextcloud client and the event emitter; any batch that was running when the service stopped comes back paused. */
export function init({ dav, emit }) {
  ctx = { dav, emit };
  if (!existsSync(DIR())) return;
  for (const f of readdirSync(DIR()).filter((x) => x.endsWith('.json'))) {
    const b = JSON.parse(readFileSync(`${DIR()}/${f}`, 'utf8'));
    if (b.state === 'running') { b.items.forEach((i) => { if (i.status === 'running') i.status = 'queued'; }); b.state = 'paused'; b.note = 'The service restarted; press Resume to continue.'; save(b); }
  }
}

export async function createBatch({ folder, config, name, requestedBy = process.env.WB_OWNER || 'owner' }) {
  const kids = (await ctx.dav.list(folder)).filter((k) => !k.dir && /\.docx$/i.test(k.name) && !k.name.startsWith('~$')).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!kids.length) throw Object.assign(new Error('No .docx files in that folder.'), { status: 400 });
  if (!String(config?.rubric || '').trim()) throw Object.assign(new Error('The rubric is required.'), { status: 400 });
  const cfg = { assignment: String(config.assignment || ''), rubric: String(config.rubric), max_points: Number(config.max_points) || 100, refcheck: !!config.refcheck, experts: Array.isArray(config.experts) ? config.experts : undefined, rubric_source: config.rubric_source || null };
  const items = kids.map((k) => {
    const path = `${folder}/${k.name}`; const prev = grader.getRecord(path);
    return prev ? { path, name: k.name, status: 'done', previous: true, total: grader.withTotals(prev).total, max: prev.max_points, flag: !!prev.integrity?.recommend_human_review } : { path, name: k.name, status: 'queued' };
  });
  const b = { id: Date.now().toString(36), name: name || folder.split('/').pop(), folder, created: new Date().toISOString(), state: 'running', config: cfg, items, by: requestedBy };
  save(b); audit({ event: 'batch-created', path: folder, batch: b.id, papers: items.length, already_graded: items.filter((i) => i.previous).length });
  emitB(b, 'batch_started', { of: items.length });
  kick();
  return b;
}

export function control(id, action) {
  const b = getBatch(id); if (!b) throw Object.assign(new Error('no such batch'), { status: 404 });
  if (action === 'pause' && b.state === 'running') b.state = 'paused';
  else if (action === 'resume' && b.state === 'paused') { b.state = 'running'; delete b.note; }
  else if (action === 'cancel') { b.state = 'cancelled'; b.items.forEach((i) => { if (i.status === 'queued') i.status = 'skipped'; }); }
  else if (action === 'retry-failed') { b.items.forEach((i) => { if (i.status === 'failed') { i.status = 'queued'; delete i.error; } }); if (['done', 'paused'].includes(b.state) || b.state === 'cancelled') b.state = 'running'; }
  else throw Object.assign(new Error(`cannot ${action} a batch that is ${b.state}`), { status: 409 });
  save(b); audit({ event: 'batch-control', path: b.folder, batch: id, action });
  emitB(b, 'batch_control', { action, state: b.state });
  if (b.state === 'running') kick();
  return b;
}

function kick() { if (!busy) setImmediate(loop); }

async function loop() {
  if (busy) return; busy = true;
  try {
    for (;;) {
      const b = listBatches().map((x) => getBatch(x.id)).filter((x) => x.state === 'running').reverse().find((x) => x.items.some((i) => i.status === 'queued'));
      if (!b) {
        for (const x of listBatches().filter((y) => y.state === 'running')) { const full = getBatch(x.id); if (!full.items.some((i) => i.status === 'queued')) { full.state = 'done'; full.finished = new Date().toISOString(); save(full); emitB(full, 'batch_done', { counts: count(full.items) }); } }
        break;
      }
      const index = b.items.findIndex((i) => i.status === 'queued'); const item = b.items[index];
      item.status = 'running'; item.started = new Date().toISOString(); save(b);
      emitB(b, 'batch_item_started', { name: item.name, index: index + 1, of: b.items.length, path: item.path });
      const t0 = Date.now();
      try {
        grader.setConfig(item.path, b.config);
        const r = await grader.runGrade({ dav: ctx.dav, path: item.path, emit: (t, d) => { ctx.emit(item.path, t, d, 'Grader (local model)'); if (t === 'grade_stage') { emitB(b, 'batch_item_stage', { name: item.name, index: index + 1, ...d }); const cur = getBatch(b.id); if (cur) { cur.current = { name: item.name, index: index + 1, stage: d.stage, of: d.of, sub: d.index, pass: d.pass, started: item.started, at: new Date().toISOString() }; save(cur); } } } });
        if (b.config.refcheck) { try { const rc = await grader.runRefcheck({ dav: ctx.dav, path: item.path }); item.refs = { not_found: rc.summary.not_found, check: rc.summary.check, missing: rc.summary.cited_but_not_listed }; } catch (e) { item.refs_error = String(e.message).slice(0, 100); } }
        item.status = 'done'; item.total = r.record.total; item.max = r.record.max_points; item.flag = !!r.record.integrity.recommend_human_review; delete item.error;
        ctx.emit(item.path, 'grade_done', { total: item.total, max: item.max, anchored: r.anchored }, 'Grader (local model)');
      } catch (e) { console.error('batch grading failed:', e && e.stack); item.status = 'failed'; item.error = String(e.message).slice(0, 200); item.where = errWhere(e); ctx.emit(item.path, 'error', { message: `grading failed: ${item.error}`, where: item.where, kind: (e && e.name) || 'Error' }, 'Grader (local model)'); }
      item.finished = new Date().toISOString(); item.seconds = Math.round((Date.now() - t0) / 1000);
      // re-read so a pause/cancel pressed during this item is honoured and not overwritten
      const fresh = getBatch(b.id); fresh.items[index] = item; delete fresh.current; save(fresh);
      emitB(fresh, item.status === 'done' ? 'batch_item_done' : 'batch_item_failed', { name: item.name, index: index + 1, of: fresh.items.length, total: item.total, max: item.max, error: item.error, flag: item.flag });
    }
  } finally { busy = false; }
}
