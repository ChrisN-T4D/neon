import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { randomBytes } from 'node:crypto';

// Thin gateway tools over the Room organizer module (modules/roomorg/roomorg.py, behavior in its room-organizer skill). roomorg.py is THE engine: every tool
// here builds an argv for one of its commands, runs it, and hands back what it printed. Nothing is reimplemented. Arguments go to the child as an
// argv array (never through a shell), and option values use the --opt=value form so a value that starts with "-" cannot become an option.
//
// Photos stay local. see_photo.py takes 30-60 s and the command runner cuts off at 30 s, so a photo run is started in the background (photoStart)
// and its output file is polled (photoResult). Photos are only accepted from the organizer's own photos folder.
export const DEFAULT_DIR = new URL('../../../modules/roomorg/', import.meta.url).pathname; // roomorg.py and see_photo.py ship in the module
const PHOTO_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i;
const JOB = /^photo-[a-z0-9]{6,40}$/;
const STATES = ['new', 'photographed', 'interviewed', 'planned', 'in progress', 'tidy'];
// Commands the generic `roomorg_cmd` tool may run. Inventory-reading commands (item-list, where, due, export) are NOT here: they go through the
// gated reader below. Commands with a dedicated tool are not repeated.
const GENERIC = new Set(['room-add', 'room-set', 'spot-add', 'history-add', 'task-add', 'task-list', 'task-done', 'session-add', 'pick-method', 'profile-get']);

const fail = (m) => { throw Object.assign(new Error(m), { tool: true }); };
const str = (v, name, max = 2000) => { if (typeof v !== 'string' || !v.length || v.length > max) fail(`${name} must be a non-empty string up to ${max} characters`); return v; };
const opt = (v, name, max = 2000) => (v === undefined || v === null ? undefined : str(v, name, max));
const int = (v, name) => { if (v === undefined || v === null) return undefined; if (!Number.isSafeInteger(v)) fail(`${name} must be an integer`); return v; };

// db and jobsDir hold the house data (Neon's data folder); photoDirs are the only folders photos are read from; vision is the local model for see_photo.py.
export function createRoomOrg({ dir = DEFAULT_DIR, db = process.env.ROOMORG_DB, python = 'python3', photoDirs, jobsDir, vision = null, timeoutMs = 25000, now = () => Date.now() } = {}) {
  const script = join(dir, 'roomorg.py'), seePhoto = join(dir, 'see_photo.py');
  const store = db ?? join(dir, 'data', 'house.db');
  const jobs = jobsDir ?? join(dirname(store), 'jobs');
  const photos = (photoDirs ?? [join(dir, 'photos')]).map((d) => { try { return realpathSync(d); } catch { return d; } });
  const env = () => ({ ...process.env, ...(db ? { ROOMORG_DB: db } : {}), ...(vision?.url ? { ROOMORG_VISION_URL: vision.url } : {}), ...(vision?.model ? { ROOMORG_VISION_MODEL: vision.model } : {}) });

  // Run one roomorg.py command. opts: { name: value } becomes --name=value (true -> bare flag); pos: positional values, after `--`.
  const run = (cmd, { opts = {}, pos = [], raw = [], stdin } = {}) => new Promise((resolve, reject) => {
    const argv = [script, cmd, ...raw];
    for (const [k, v] of Object.entries(opts)) { if (v === undefined || v === null || v === false) continue; argv.push(v === true ? `--${k}` : `--${k}=${v}`); }
    if (pos.length) argv.push('--', ...pos.map(String));
    const child = execFile(python, argv, { env: env(), timeout: timeoutMs, maxBuffer: 4_000_000, cwd: dir }, (err, stdout, stderr) => {
      if (err) {
        let msg = String(stderr || '').trim(); try { msg = JSON.parse(msg).error ?? msg; } catch {}
        return reject(Object.assign(new Error(`roomorg ${cmd}: ${err.killed ? `timed out after ${timeoutMs / 1000}s` : msg || err.message}`), { tool: true }));
      }
      const t = stdout.trim();
      if (t.startsWith('{') || t.startsWith('[')) { try { return resolve(JSON.parse(t)); } catch {} }
      resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
  });
  const text = (x) => (typeof x === 'string' ? x : JSON.stringify(x, null, 1));

  // ---- photo runs (background)
  const photoPath = (p) => {
    str(p, 'photo', 1000); if (!p.startsWith('/')) fail('photo must be an absolute path inside the room organizer photos folder');
    let real; try { real = realpathSync(p); } catch { fail(`no such photo: ${p}`); }
    if (!photos.some((d) => real === d || real.startsWith(d + sep))) fail(`photos are only read from ${photos.join(' or ')}; save the photo there first (house photos never go to a cloud engine)`);
    if (!statSync(real).isFile() || !PHOTO_EXT.test(real)) fail('photo must be an image file (jpg, png, webp, gif or bmp)');
    return real;
  };
  const photoStart = async ({ photo, hint }) => {
    const real = photoPath(photo); const h = opt(hint, 'hint', 300) ?? '';
    const id = `photo-${now().toString(36)}${randomBytes(3).toString('hex')}`;
    mkdirSync(jobs, { recursive: true });
    const outFile = join(jobs, `${id}.json`), errFile = join(jobs, `${id}.err`), exitFile = join(jobs, `${id}.exit`);
    writeFileSync(outFile, ''); // exists before the shell starts, so an immediate poll sees "running", not "unknown"
    // The exit code is written after the run so a poll can tell "still running" from "finished with nothing". Values are positional parameters, never interpolated.
    const child = spawn('sh', ['-c', '"$1" "$2" "$3" --hint="$4" >"$5" 2>"$6"; echo $? >"$7"', 'sh', python, seePhoto, real, h, outFile, errFile, exitFile], { cwd: dir, env: env(), detached: true, stdio: 'ignore' });
    child.on('error', () => {}); child.unref();
    return { job: id, started: new Date(now()).toISOString(), note: 'The photo is being read by the local vision model; this takes 30-60 seconds (longer if the model has to load). Poll roomorg_photo_result with this job id every 20-30 seconds. The photo itself never leaves this machine.' };
  };
  const photoResult = async ({ job }) => {
    if (!JOB.test(String(job))) fail('job must be an id from roomorg_photo_start');
    const outFile = join(jobs, `${job}.json`), exitFile = join(jobs, `${job}.exit`), errFile = join(jobs, `${job}.err`);
    if (!existsSync(join(jobs, `${job}.exit`)) && !existsSync(outFile)) fail(`unknown photo job ${job}`);
    const started = parseInt(job.slice(6, job.length - 6), 36);
    const code = existsSync(exitFile) ? readFileSync(exitFile, 'utf8').trim() : '';
    if (code === '') {
      const secs = Math.round((now() - started) / 1000);
      return { status: secs > 600 ? 'stalled' : 'running', seconds: secs, note: secs > 600 ? 'No result after 10 minutes. Tell the owner the vision model did not answer; do not guess the items.' : 'Not finished yet. Ask again in 20-30 seconds.' };
    }
    const raw = existsSync(outFile) ? readFileSync(outFile, 'utf8').trim() : '';
    let result = null; try { result = JSON.parse(raw); } catch {}
    const errTail = existsSync(errFile) ? readFileSync(errFile, 'utf8').trim().slice(-500) : '';
    if (code === '0' && result?.ok) return { status: 'done', result, note: 'A draft, not a fact: show it back in short chunks, mark what is unsure, and fix things with roomorg_item_update. Save with roomorg_items_import (pass the same photo path).' };
    return { status: 'failed', exit: Number(code), result, output: result ? undefined : raw.slice(0, 1000), stderr: errTail || undefined, note: 'The photo run did not produce a usable list. Say so plainly; do not invent items.' };
  };

  // ---- tools. `gated` ones return inventory text, so for a cloud engine they show the owner a card first (SKILL.md: a cloud engine sees only export text the owner approved).
  const room = { type: 'string', description: 'Room name exactly as in roomorg_status (for example "garage" or "kitchen/dining room").' };
  const itemFields = {
    name: { type: 'string' }, spot: { type: 'string', description: 'Shelf, floor, box, counter... Created if new.' }, kind: { type: 'string' }, qty: { type: 'integer' },
    mobility: { type: 'string', enum: ['permanent', 'semi-movable', 'movable'] }, disposition: { type: 'string', enum: ['keep', 'relocate', 'donate', 'trash', 'buy', 'undecided'] },
    expires: { type: 'string', description: 'YYYY-MM-DD' }, check_by: { type: 'string', description: 'YYYY-MM-DD' }, confidence: { type: 'string', enum: ['guess', 'high', 'medium', 'low', 'confirmed'] }, note: { type: 'string' },
  };
  const itemOpts = (a, keys) => Object.fromEntries(keys.map((k) => [k.replace('_', '-'), k === 'qty' ? int(a[k], k) : opt(a[k], k)]));
  const tools = [
    { name: 'roomorg_status', description: 'Room organizer: where things stand. Call this first in any organizing, tidying or decluttering conversation (and read room-organizer/SKILL.md, see lab_map projects). Lists every room with floor, size, state (new, photographed, interviewed, planned, in progress, tidy), goal, approach, counts and the last session. With room: just that room.',
      properties: { room: { ...room, description: 'Optional: one room.' } }, required: [], audit: (a) => a.room ?? 'all',
      run: (a) => run('status', { opts: { room: opt(a.room, 'room', 200) } }) },
    { name: 'roomorg_next_question', description: 'Room organizer: the next interview question to ask. Without room: house questions then the nine method questions. With room: the frame questions for that room. Ask only that one question in plain words, then save the answer (roomorg_profile_set; for room_goal use roomorg_cmd room-set). Skipped questions are not returned again.',
      properties: { room: { ...room, description: 'Optional: ask about one room instead of the house.' } }, required: [], audit: (a) => a.room ?? 'house',
      run: (a) => run('next-question', { opts: { room: opt(a.room, 'room', 200) } }) },
    { name: 'roomorg_profile_set', description: 'Room organizer: save an answer (house-wide, or for one room with room). For q1..q9 the value must be one of the choice keys from roomorg_next_question; any question can be saved as "skipped" when the owner says later or not sure.',
      properties: { key: { type: 'string' }, value: { type: 'string' }, room: { ...room, description: 'Optional: save for this room only.' } }, required: ['key', 'value'], audit: (a) => `${a.key}${a.room ? ` @${a.room}` : ''}`,
      run: (a) => run('profile-set', { opts: { room: opt(a.room, 'room', 200) }, pos: [str(a.key, 'key', 80), str(a.value, 'value', 4000)] }) },
    { name: 'roomorg_room_state', description: `Room organizer: set a room's state (${STATES.join(', ')}).`,
      properties: { room, state: { type: 'string', enum: STATES } }, required: ['room', 'state'], audit: (a) => `${a.room} -> ${a.state}`,
      run: (a) => run('room-state', { pos: [str(a.room, 'room', 200), str(a.state, 'state', 40)] }) },
    { name: 'roomorg_item_add', description: 'Room organizer: add one item to a room (the spot is created if new). A guess stays "guess" until the owner confirms it.',
      properties: { room, ...itemFields, consumable: { type: 'boolean' } }, required: ['room', 'name'], audit: (a) => `add in ${a.room}`,
      run: (a) => run('item-add', { opts: { ...itemOpts(a, ['spot', 'kind', 'qty', 'mobility', 'disposition', 'expires', 'check_by', 'confidence', 'note']), consumable: a.consumable === true }, pos: [str(a.room, 'room', 200), str(a.name, 'name', 300)] }) },
    { name: 'roomorg_item_update', description: 'Room organizer: correct or move an item by id (corrections stick: follow with roomorg_item_confirm).',
      properties: { id: { type: 'integer' }, ...itemFields }, required: ['id'], audit: (a) => `update #${a.id}`,
      run: (a) => run('item-update', { opts: itemOpts(a, ['name', 'kind', 'qty', 'mobility', 'disposition', 'expires', 'check_by', 'confidence', 'note', 'spot']), pos: [String(int(a.id, 'id') ?? fail('id is required'))] }) },
    { name: 'roomorg_item_confirm', description: 'Room organizer: mark an item as confirmed by the owner.',
      properties: { id: { type: 'integer' } }, required: ['id'], audit: (a) => `confirm #${a.id}`,
      run: (a) => run('confirm', { pos: [String(int(a.id, 'id') ?? fail('id is required'))] }) },
    { name: 'roomorg_items_import', description: 'Room organizer: save the items from a photo draft (the items array from roomorg_photo_result) into a room, after the owner has seen the draft. Pass the same photo path.',
      properties: { room, photo: { type: 'string', description: 'The photo path used for the run.' }, items: { type: 'array', items: { type: 'object' } } }, required: ['room', 'items'], audit: (a) => `import ${Array.isArray(a.items) ? a.items.length : 0} into ${a.room}`,
      run: (a) => { if (!Array.isArray(a.items) || !a.items.length || a.items.length > 300 || a.items.some((i) => !i || typeof i.name !== 'string' || !i.name)) fail('items must be 1-300 objects that each have a name');
        return run('items-import', { opts: { photo: opt(a.photo, 'photo', 1000) }, pos: [str(a.room, 'room', 200)], stdin: JSON.stringify(a.items) }); } },
    { name: 'roomorg_item_list', gated: true, description: 'Room organizer: read inventory text. Modes: list (filter by room, spot, mobility, disposition, unsure), where (find an item by words), due (items expiring within due_days). For a cloud engine this shows the owner an approval card first; the private model reads directly.',
      properties: { room, spot: { type: 'string' }, mobility: { type: 'string' }, disposition: { type: 'string' }, unsure: { type: 'boolean' }, where: { type: 'string' }, due_days: { type: 'integer' } }, required: [], audit: (a) => a.where ? 'where' : a.due_days !== undefined ? 'due' : `list ${a.room ?? 'all'}`,
      run: (a) => a.where ? run('where', { pos: [str(a.where, 'where', 200)] })
        : a.due_days !== undefined ? run('due', { opts: { days: int(a.due_days, 'due_days') } })
        : run('item-list', { opts: { room: opt(a.room, 'room', 200), spot: opt(a.spot, 'spot', 200), mobility: opt(a.mobility, 'mobility', 40), disposition: opt(a.disposition, 'disposition', 40), unsure: a.unsure === true } }) },
    { name: 'roomorg_export', gated: true, description: 'Room organizer: the text inventory of one room (markdown). This is the ONLY form of a room that a cloud engine may see, and only after the owner approves; a cloud call shows him a card first, the private model reads directly. Never attach photos.',
      properties: { room }, required: ['room'], audit: (a) => a.room, run: (a) => run('export', { pos: [str(a.room, 'room', 200)] }) },
    { name: 'roomorg_photo_start', description: 'Room organizer: have the LOCAL vision model read one house photo and draft an inventory. Takes 30-60 s, so it runs in the background: this returns a job id at once; then poll roomorg_photo_result. The photo must already be in room-organizer/photos in the workspace (never attach house photos in chat). Hint: what and where it is ("back door supply pile").',
      properties: { photo: { type: 'string', description: 'Absolute path of an image inside room-organizer/photos.' }, hint: { type: 'string' } }, required: ['photo'], audit: () => 'photo run', run: photoStart },
    { name: 'roomorg_photo_result', description: 'Room organizer: poll a photo run. status running (ask again in 20-30 s), done (result.items is a draft inventory), failed or stalled (say so, do not invent items).',
      properties: { job: { type: 'string' } }, required: ['job'], audit: (a) => String(a.job), run: photoResult },
    { name: 'roomorg_cmd', description: `Room organizer: any other roomorg.py command. command is one of ${[...GENERIC].join(', ')}; args is the argument list exactly as roomorg.py takes it, for example command "room-set", args ["garage", "--goal", "find the tools fast"] or command "task-add", args ["garage", "sort the bench", "--effort-min", "10"]. Option values may start with "-" only in the --opt=value form.`,
      properties: { command: { type: 'string', enum: [...GENERIC] }, args: { type: 'array', items: { type: 'string' } } }, required: ['command'], audit: (a) => String(a.command),
      run: (a) => { if (!GENERIC.has(a.command)) fail(`roomorg_cmd runs only: ${[...GENERIC].join(', ')}`); const args = a.args ?? []; if (!Array.isArray(args) || args.length > 30 || args.some((x) => typeof x !== 'string' || x.length > 4000)) fail('args must be up to 30 strings');
        return run(a.command, { raw: args }); } },
  ];
  return { tools: tools.map((t) => ({ ...t, run: async (a) => text(await t.run(a ?? {})) })), run, photoStart, photoResult, dir, store, jobs };
}
