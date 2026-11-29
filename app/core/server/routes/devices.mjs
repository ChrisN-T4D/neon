// Routes: devices. Pairing (POST /node/pair, the one device route with no token) and Settings > Devices (signed-in owner only).
// Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';
import { neonVersion, versionState } from '../../version.mjs';
import { nodeBundle } from '../../../devices/node-bundle.mjs';

// Neon's own containers are devices too, but they are paired by ./neon setup and cannot be removed here.
const BUILTIN = new Set(['workspace', 'sandbox', 'sandbox-net']);

export async function pairRoutes({ pairing, json, body }, { req, res, url }) {
  if (!(url.pathname === '/node/pair' && req.method === 'POST')) return NEXT;
  if (!pairing) return json(res, 404, { error: 'pairing is not set up' });
  try {
    const b = await body(req, 4000);
    const r = pairing.redeem({ code: b?.code, hostname: b?.hostname, version: b?.version });
    return json(res, 200, { id: r.id, token: r.token, platform: r.platform });
  } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 300) }); }
}

// The gateway takes lowercase letters, digits and hyphens (1-31, starting with a letter or digit): make any name fit instead of refusing it.
export const phoneName = (raw) => String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 31).replace(/-+$/, '') || 'phone';

// Settings > Devices > Update. A paired node that offers 'update' updates itself (devices/agents/node/ops/update.mjs): Linux and macOS take
// Neon's node files and restart under their service, Windows runs the installer from downloads/ silently. A node from before that needs one
// update by hand; Neon's own containers update with Neon; a phone can only be asked (Android never installs an app silently).
const UPDATE_WAIT = 10 * 60 * 1000;
const updateLogs = new WeakMap(); // per node hub: id -> { to, at, error } for the updates started here
const logFor = (nodes) => { let m = updateLogs.get(nodes); if (!m) updateLogs.set(nodes, (m = new Map())); return m; };
export function updateInfo(n, online, log, now = Date.now()) {
  if (BUILTIN.has(n.id)) return { how: 'with-neon' };
  const st = versionState(n.version);
  if (st === 'same' || st === 'newer') return { how: 'none' };
  const u = log.get(n.id);
  if (u && !u.error && u.to !== n.version && now - u.at < UPDATE_WAIT) return { how: 'updating', to: u.to, since: u.at };
  if (!(n.caps ?? []).includes('update')) return { how: 'by-hand' };
  if (!online) return { how: 'offline' };
  return { how: 'button', ...(u?.error ? { error: u.error } : {}) };
}

export async function devicesRoutes({ pairing, phonePair, phoneStatus, phoneNotify, nodes, pcInstallerStore, apkStore, json, body }, { req, res, parts, who }) {
  if (!(parts[0] === 'settings' && parts[1] === 'devices')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
  if (!nodes) return json(res, 404, { error: 'devices are not set up' });
  // Connected phones and their app versions, from the phone gateway (null when there is no gateway or it did not answer).
  const phonesView = async () => {
    const st = phoneStatus ? await phoneStatus().catch(() => null) : null;
    if (!st) return phoneStatus ? { known: false } : null;
    return { known: true, gatewayVersion: st.gatewayVersion, gatewayState: versionState(st.gatewayVersion),
      list: st.phones.slice(0, 20).map((p) => ({ name: String(p.device ?? '').slice(0, 40), version: String(p.app_version ?? '').slice(0, 20) || null,
        versionState: versionState(String(p.app_version ?? '')), lastSeenSeconds: Number.isFinite(p.last_seen_s) ? p.last_seen_s : null })) };
  };
  const log = logFor(nodes);
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const updateDevice = async (id) => {
    const n = nodes.registry.list().find((x) => x.id === id);
    if (!n) throw fail(404, `no device called '${id}'`);
    if (BUILTIN.has(id)) throw fail(400, `${id} is one of Neon's own containers: it updates with Neon`);
    const v = neonVersion();
    if (versionState(n.version) === 'same') return { id, already: true };
    if (!(n.caps ?? []).includes('update')) throw fail(409, `${id} runs a node from before Neon could update devices: update it by hand once`);
    if (!nodes.online(id)) throw fail(409, `${id} is offline`);
    let args;
    if (n.platform === 'windows') {
      const i = pcInstallerStore?.info();
      if (!i?.available) throw fail(409, 'this Neon has no Windows installer to send: put neon-pc-setup.exe in downloads/');
      args = { version: v, installer: { sha256: i.sha256, size: i.size } };
    } else {
      const b = nodeBundle();
      if (b.version !== v) throw fail(409, `the node files in this Neon are ${b.version}, not ${v}`);
      args = { version: v, sha256: b.sha256 };
    }
    log.set(id, { to: v, at: Date.now() });
    try { return { id, ...(await nodes.call(id, 'update', args, { timeoutMs: n.platform === 'windows' ? 16 * 60000 : 120000 })) }; }
    catch (e) { const error = String(e.message || e).slice(0, 300); log.set(id, { to: v, at: Date.now(), error }); throw fail(502, `${id}: ${error}`); }
  };
  const notice = () => ({ title: 'Neon update', text: `Neon ${neonVersion()} is ready for this phone. Open the Neon app, tap ⚙ > Neon settings > Devices, then Update this app.` });
  const view = () => ({
    devices: nodes.registry.list().map((n) => {
      const p = nodes.presence.get(n.id), online = nodes.online(n.id);
      return { id: n.id, platform: n.platform, builtin: BUILTIN.has(n.id), online, lastSeen: n.lastSeen, hostname: n.hostname, version: n.version, versionState: versionState(n.version), update: updateInfo(n, online, log), caps: n.caps ?? [], createdAt: n.createdAt,
        presence: p && Date.now() - p.at < 90000 ? { idleSeconds: p.idleSeconds, app: p.app } : null };
    }),
    neonVersion: neonVersion(), // one version for Neon, its phone app and gateway, and the PC tray and node
    pending: pairing?.pending() ?? [],
    phone: !!phonePair,
    phoneNotice: !!phoneNotify,
    phoneApp: apkStore?.info() ?? { available: false },
    pcInstaller: pcInstallerStore?.info() ?? { available: false },
  });
  try {
    if (!parts[2] && req.method === 'GET') return json(res, 200, { ...view(), phones: await phonesView() });
    if (parts[2] === 'pair' && req.method === 'POST') { // a one-time code for a new device; shown once, here
      if (!pairing) return json(res, 404, { error: 'pairing is not set up' });
      const b = await body(req, 2000); return json(res, 200, { ...pairing.create({ name: b?.name, platform: b?.platform }), ...view() });
    }
    if (parts[2] === 'phone-pair' && req.method === 'POST') { // the phone pairs with its own gateway (modules/phone); Neon only asks it for a code
      if (!phonePair) return json(res, 404, { error: 'the Phone module is off' });
      const b = await body(req, 2000); return json(res, 200, { phone: await phonePair(phoneName(b?.name)) });
    }
    if (parts[2] === 'update-all' && req.method === 'POST') { // every device that can update itself, at once; outdated phones get a notice
      const ids = view().devices.filter((d) => d.update.how === 'button').map((d) => d.id);
      const results = (await Promise.allSettled(ids.map(updateDevice))).map((r, i) => (r.status === 'fulfilled' ? { id: ids[i], ok: true } : { id: ids[i], ok: false, error: r.reason.message }));
      const ph = await phonesView(); let phonesNotified = 0;
      if (phoneNotify && ph?.known && ph.list.some((p) => p.versionState === 'older' || p.versionState === 'unknown')) { try { await phoneNotify(notice()); phonesNotified = 1; } catch { /* said below */ } }
      return json(res, 200, { results, phonesNotified, ...view(), phones: ph });
    }
    if (parts[2] === 'phone-update-notice' && req.method === 'POST') { // the phone cannot be updated from here: ask it, with a notification
      if (!phoneNotify) return json(res, 404, { error: 'Neon cannot reach the phone gateway' });
      await phoneNotify(notice()); return json(res, 200, { notified: true });
    }
    if (parts[2] && parts[3] === 'update' && req.method === 'POST') { const r = await updateDevice(decodeURIComponent(parts[2])); return json(res, 200, { result: r, ...view(), phones: await phonesView() }); }
    if (parts[2] === 'pending' && parts[3] && req.method === 'DELETE') { pairing?.cancel(decodeURIComponent(parts[3])); return json(res, 200, view()); }
    if (parts[2] && !parts[3] && req.method === 'DELETE') { // remove a paired device: its token stops working and its connection drops
      const id = decodeURIComponent(parts[2]);
      if (BUILTIN.has(id)) return json(res, 400, { error: `${id} is one of Neon's own containers; it is managed by ./neon setup` });
      if (!nodes.registry.list().some((n) => n.id === id)) return json(res, 404, { error: `no device called '${id}'` });
      nodes.registry.remove(id); nodes.disconnect(id); return json(res, 200, view());
    }
  } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 500) }); }
  return json(res, 404, { error: 'not found' });
}
