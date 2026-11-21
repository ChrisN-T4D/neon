// The CAD module: CadQuery on a paired PC (modules/cad has cadtool.py and its README). Part scripts are written with write_file into
// <dir>\parts\<name>.py; these two tools build them and report back. Arguments are validated so nothing reaches PowerShell unquoted.
// Which PC and which folder come from the module's settings: neon.json modules.cad = { device, dir }.
import { addon, config } from '../../config/index.mjs';
import { redact } from '../../policy/policy.mjs';
import { bad } from '../util.mjs';

export const CAD_NAME = /^[A-Za-z0-9_-]{1,60}$/;
export const CAD_VAL = /^[A-Za-z0-9_.-]{1,40}$/;
export const CAD_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;

export function register({ add, devices, vision, log, cad = addon('cad') ? config.modules?.cad ?? null : null }) {
  if (!cad?.device || !cad?.dir) return; // the module is off, or not set up yet
  const CAD_DEV = cad.device, CAD_DIR = cad.dir;
  // The folder is put inside single quotes in a PowerShell command, so it may only hold plain path characters.
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(CAD_DEV) || !/^[A-Za-z]:\\[A-Za-z0-9 _.\\-]{1,200}$/.test(CAD_DIR)) { console.log('cad: modules.cad needs device (a device name) and dir (like C:\\Users\\you\\cad)'); return; }
  const cadNode = () => { devices.known().includes(CAD_DEV) || bad(`${CAD_DEV} is not paired as a node, so CAD is not available`); };
  const cadRun = async (argv, timeout) => { const q = (s) => `'${s}'`; const cmd = `& ${q(`${CAD_DIR}\\.venv\\Scripts\\python.exe`)} ${q(`${CAD_DIR}\\cadtool.py`)} ${argv.map(q).join(' ')}`; return devices.nodeOp(CAD_DEV, 'run', { cmd, cwd: CAD_DIR, timeout }, (timeout + 15) * 1000); };
  add('cad_build', `Build a CadQuery part on the PC and get a JSON report: ok/error (with the failing script line), validity, solid count, volume, bounding box, holes/bosses (cylindrical faces with diameter and centers), warnings, and the files written (STL, STEP, preview PNG). First write the script with write_file to ${CAD_DIR}\\parts\\<name>.py. The script must leave the finished shape in a variable named result; cq (cadquery) and math are already imported; use param("width", 40) for numbers that should be adjustable. action build: build it (set overrides params without editing: {"width": 60}). params: list the adjustable numbers. list: show the part scripts and their last build. Units are mm. Check the report against what was asked (sizes, hole diameters, one solid, valid) before saying a part is done.`,
    { action: { type: 'string', enum: ['build', 'params', 'list'] }, part: { type: 'string', description: 'Part name (letters, digits, - _), the file name without .py' }, set: { type: 'object', description: 'Param overrides for build, e.g. {"width": 60, "hole_d": 6}' }, preview: { type: 'boolean', description: 'Also render the preview PNG (default true)' } }, ['action'],
    async (a, caller) => {
      cadNode(); const argv = [a.action];
      if (!['build', 'params', 'list'].includes(a.action)) bad('action must be build, params or list');
      if (a.action !== 'list') { CAD_NAME.test(a.part ?? '') || bad('part must be a simple name: letters, digits, - and _ (up to 60)'); argv.push(a.part); }
      if (a.action === 'build') {
        const set = a.set ?? {}; const ks = Object.keys(set); ks.length <= 20 || bad('at most 20 param overrides');
        for (const k of ks) { CAD_KEY.test(k) || bad(`param name '${k}' is not a plain identifier`); const v = String(set[k]); CAD_VAL.test(v) || bad(`param value for '${k}' must be a number, true/false or a short plain word`); argv.push('--set', `${k}=${v}`); }
        if (a.preview === false) argv.push('--no-preview');
      }
      const r = await cadRun(argv, 120); log(caller, 'cad_build', 'cad', `${a.action} ${a.part ?? ''}`, r.code ? `exit ${r.code}` : 'ok');
      return { text: redact(`${r.code ? `[exit ${r.code}]\n` : ''}${(r.stdout || '').trim() || r.stderr || '(no output)'}`).slice(0, 20000) };
    });
  add('cad_look', 'Look at the last preview render of a CadQuery part (three views: iso, top, front) and get it DESCRIBED by the local vision model; the image never leaves this machine. Build the part first with cad_build. Optional question: what to check, e.g. "are the two holes centered on the plate?".',
    { part: { type: 'string' }, question: { type: 'string' } }, ['part'],
    async (a, caller) => {
      cadNode(); if (!vision) bad('the local vision model is not configured'); CAD_NAME.test(a.part ?? '') || bad('part must be a simple name: letters, digits, - and _');
      const f = `${CAD_DIR}\\out\\${a.part}\\preview.png`;
      const r = await devices.nodeOp(CAD_DEV, 'run', { cmd: `if (Test-Path '${f}') { [Convert]::ToBase64String([IO.File]::ReadAllBytes('${f}')) } else { 'NOFILE' }`, timeout: 30 }, 45000);
      const out = (r.stdout || '').trim(); if (out === 'NOFILE') bad(`no preview for '${a.part}' yet; run cad_build first`);
      const m = /^[A-Za-z0-9+\/=]{2000,}$/.exec(out); if (!m) bad(`no image came back: ${(r.stderr || out).slice(0, 200)}`);
      const q = String(a.question ?? '').slice(0, 400) || 'This is a 3-view render (isometric, top, front) of a CAD part. Describe its overall shape, the holes and features, and anything that looks wrong or unfinished.';
      const text = await vision(m[0], q); log(caller, 'cad_look', 'cad', a.part, 'ok'); return { text: redact(text) };
    });
}
