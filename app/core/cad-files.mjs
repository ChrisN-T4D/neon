// The CAD module's page side: the Stage's CAD tab lists the parts on the PC, shows their parameters, rebuilds one with new values and
// streams its STL/STEP/preview back for the 3D viewer. Same PC, folder and validation as the cad_build tool (gateway/tools/cad.mjs).
import { CAD_NAME, CAD_VAL, CAD_KEY } from './gateway/tools/cad.mjs';

const err = (m, status) => Object.assign(new Error(m), { status });
export function validateCadOverrides(set) {
  if (!set || typeof set !== 'object' || Array.isArray(set)) throw err('set must be an object', 400);
  const keys = Object.keys(set); if (keys.length > 20) throw err('at most 20 param overrides', 400);
  for (const k of keys) { if (!CAD_KEY.test(k)) throw err(`param name '${k}' is not a plain identifier`, 400); if (!CAD_VAL.test(String(set[k]))) throw err(`param value for '${k}' must be a number, true/false or a short plain word`, 400); }
  return keys;
}

// cad: { device, dir } from the module's settings. -> null when the module is off or not set up.
export function createCadFiles({ devices, cad }) {
  if (!cad?.device || !cad?.dir || !/^[a-z0-9][a-z0-9-]{0,30}$/.test(cad.device) || !/^[A-Za-z]:\\[A-Za-z0-9 _.\\-]{1,200}$/.test(cad.dir)) return null;
  const DEV = cad.device, DIR = cad.dir, q = (s) => `'${s}'`;
  const run = (cmd, timeout = 120) => { if (!devices.known().includes(DEV)) throw err(`${DEV} is not connected`, 503); return devices.nodeOp(DEV, 'run', { cmd, cwd: DIR, timeout }, (timeout + 15) * 1000); };
  const tool = async (argv) => {
    const r = await run(`& ${q(`${DIR}\\.venv\\Scripts\\python.exe`)} ${q(`${DIR}\\cadtool.py`)} ${argv.map(q).join(' ')}`);
    let j; try { j = JSON.parse((r.stdout || '').trim()); } catch { throw err((r.stderr || r.stdout || 'CadQuery returned invalid JSON').slice(0, 400), 502); }
    if (!j.ok) throw Object.assign(err(j.error || 'CadQuery failed', 422), { detail: j });
    return j;
  };
  const part = (p) => { if (!CAD_NAME.test(p ?? '')) throw err('part must be a simple name: letters, digits, - and _', 400); return p; };
  const FILES = { stl: ['model.stl', 'model/stl'], step: ['model.step', 'model/step'], preview: ['preview.png', 'image/png'] };
  return {
    list: () => tool(['list']),
    params: (p) => tool(['params', part(p)]),
    build: (p, set = {}) => { const argv = ['build', part(p)]; for (const k of validateCadOverrides(set)) argv.push('--set', `${k}=${String(set[k])}`); return tool(argv); },
    // The node's output is capped, so the file comes back in 75 KB base64 chunks: no file server on the PC, nothing exposed.
    async file(p, kind) {
      part(p); const [name, mime] = FILES[kind] ?? []; if (!name) throw err('file must be stl, step or preview', 400);
      const path = q(`${DIR}\\out\\${p}\\${name}`), size = await run(`(Get-Item ${path}).Length`, 30);
      const total = Number(String(size.stdout || '').trim()); if (!Number.isSafeInteger(total) || total < 0 || total > 200 * 1024 * 1024) throw err('CAD file size is unavailable or too large', 502);
      const chunks = [];
      for (let offset = 0; offset < total; offset += 75000) {
        const count = Math.min(75000, total - offset);
        const r = await run(`$s=[IO.File]::OpenRead(${path});$s.Seek(${offset},0)>$null;$b=New-Object byte[] ${count};$n=$s.Read($b,0,${count});$s.Dispose();[Convert]::ToBase64String($b,0,$n)`, 30);
        const b64 = String(r.stdout || '').trim(); if (!/^[A-Za-z0-9+/=]*$/.test(b64)) throw err('invalid CAD file chunk', 502); chunks.push(Buffer.from(b64, 'base64'));
      }
      const out = Buffer.concat(chunks); if (out.length !== total) throw err('CAD file changed while downloading', 502);
      return { data: out, mime, filename: `${p}.${kind === 'preview' ? 'png' : kind}` };
    },
  };
}
