import { connect } from 'node:net';
// Health checks a job can run. Each returns { ok, detail } and never throws. They only look; nothing here changes anything.
const T = 8000;
export const KINDS = ['http', 'tcp', 'device', 'ask'];
export function validateTarget(kind, target) {
  const bad = (m) => { throw Object.assign(new Error(m), { tool: true }); };
  if (kind === 'http') { let u; try { u = new URL(target); } catch { bad('http target must be a URL'); } if (u.username || u.password) bad('no credentials in the URL'); if (!/^https?:$/.test(u.protocol)) bad('http or https only'); }
  else if (kind === 'tcp') { if (!/^[A-Za-z0-9.-]{1,100}:\d{1,5}$/.test(target)) bad('tcp target looks like host:port'); }
  else if (kind === 'device') { if (!/^[a-z0-9-]{1,40}$/i.test(target)) bad('device target is a device id such as neon'); }
  else if (kind === 'ask') { if (!String(target).trim() || String(target).length > 2000) bad('ask target is the question for Neon (up to 2000 characters)'); }
  else bad(`kind must be one of ${KINDS.join(', ')}`);
}
export async function runCheck(kind, target, { deviceStatus } = {}) {
  try {
    if (kind === 'http') {
      const r = await fetch(target, { signal: AbortSignal.timeout(T), redirect: 'follow' });
      return r.status < 400 ? { ok: true, detail: `HTTP ${r.status}` } : { ok: false, detail: `HTTP ${r.status}` };
    }
    if (kind === 'tcp') {
      const [host, port] = [target.slice(0, target.lastIndexOf(':')), Number(target.slice(target.lastIndexOf(':') + 1))];
      return await new Promise((ok) => { const s = connect({ host, port, timeout: T }); s.once('connect', () => { s.destroy(); ok({ ok: true, detail: 'port open' }); }); s.once('timeout', () => { s.destroy(); ok({ ok: false, detail: 'timed out' }); }); s.once('error', (e) => ok({ ok: false, detail: e.code ?? e.message })); });
    }
    if (kind === 'device') {
      if (!deviceStatus) return { ok: false, detail: 'device checks are not available' };
      const t = String(await deviceStatus(target));
      try { const d = JSON.parse(t)[target] ?? Object.values(JSON.parse(t))[0]; const failed = (d.probes ?? []).filter((p) => !p.ok).map((p) => p.probe); return { ok: d.overall === 'up', detail: d.overall === 'up' ? 'up' : `${d.overall}${failed.length ? ` (${failed.join(', ')} failing)` : ''}` }; }
      catch { return { ok: false, detail: `unreadable status: ${t.replace(/\s+/g, ' ').slice(0, 120)}` }; }
    }
    return { ok: false, detail: `unknown kind ${kind}` };
  } catch (e) { return { ok: false, detail: String(e.message ?? e).slice(0, 200) }; }
}
