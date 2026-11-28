// Routes: devices. Pairing (POST /node/pair, the one device route with no token) and Settings > Devices (signed-in owner only).
// Returns NEXT when the request is not one of these, so the next group is tried.
import { NEXT } from './next.mjs';
import { neonVersion, versionState } from '../../version.mjs';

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

export async function devicesRoutes({ pairing, phonePair, phoneStatus, nodes, pcInstallerStore, apkStore, json, body }, { req, res, parts, who }) {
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
  const view = () => ({
    devices: nodes.registry.list().map((n) => {
      const p = nodes.presence.get(n.id);
      return { id: n.id, platform: n.platform, builtin: BUILTIN.has(n.id), online: nodes.online(n.id), lastSeen: n.lastSeen, hostname: n.hostname, version: n.version, versionState: versionState(n.version), caps: n.caps ?? [], createdAt: n.createdAt,
        presence: p && Date.now() - p.at < 90000 ? { idleSeconds: p.idleSeconds, app: p.app } : null };
    }),
    neonVersion: neonVersion(), // one version for Neon, its phone app and gateway, and the PC tray and node
    pending: pairing?.pending() ?? [],
    phone: !!phonePair,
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
