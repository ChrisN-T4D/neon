// Settings > Add-ons: install an add-on by clicking (start the containers it runs in, save the switch and the few values it needs, restart Neon),
// turn one off, and say what is really running. Neon itself never touches Docker: containers are started by the host helper, which only runs
// the fixed actions it was started with (see engines/host-helper.mjs).
import { existsSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { checkConfig as defaultCheck } from '../config/index.mjs';
import { GUIDES, SIDELOAD } from './guides.mjs';
import { statusOf } from './status.mjs';

// The values an add-on cannot work without, and where they are saved (the overlay is addons.json, shaped like neon.json).
// Secrets are not here: tokens go through Settings > Tokens, never through this form.
export const FIELDS = Object.freeze({
  homeAssistant: [{ key: 'url', label: 'Home Assistant address', kind: 'url', placeholder: 'http://homeassistant.local:8123', path: ['homeAssistant', 'url'] }],
  nextcloud: [
    { key: 'url', label: 'Nextcloud address (the WebDAV base)', kind: 'url', placeholder: 'https://cloud.example.com/remote.php/dav/files/you', path: ['nextcloud', 'url'] },
    { key: 'user', label: 'Nextcloud user name', kind: 'text', placeholder: 'you', path: ['nextcloud', 'user'] }],
  rental: [{ key: 'url', label: 'Rental app address', kind: 'url', placeholder: 'http://192.168.1.20:8181/landlord', path: ['modules', 'rental', 'url'] }],
  cad: [
    { key: 'device', label: 'The PC that runs CadQuery', kind: 'device', path: ['modules', 'cad', 'device'] },
    { key: 'dir', label: 'CAD folder on that PC', kind: 'winpath', placeholder: 'C:\\Users\\you\\cad', path: ['modules', 'cad', 'dir'] }],
});

// Modules that can be pointed at a service you already run, from their own Settings tab: the one value, and the mode it implies.
export const EXTERNAL = Object.freeze({
  maintenance: [{ key: 'url', label: 'Maintenance channel address', kind: 'url', placeholder: 'https://maintenance.example.com', path: ['modules', 'maintenance', 'url'] }],
  moneyMatters: [{ key: 'url', label: 'Money Matters address', kind: 'url', placeholder: 'https://money.example.com', path: ['modules', 'moneyMatters', 'url'] }],
  writing: [{ key: 'url', label: 'Writing workbench address', kind: 'url', placeholder: 'http://192.168.1.20:8790', path: ['modules', 'writing', 'url'] }],
  phone: [{ key: 'url', label: 'Phone gateway address', kind: 'url', placeholder: 'https://phone.example.com', path: ['modules', 'phone', 'url'] }],
  memory: [
    { key: 'memqUrl', label: 'memq address (takes proposals, keeps the notes)', kind: 'url', placeholder: 'http://192.168.1.10:8951', path: ['modules', 'memory', 'memqUrl'] },
    { key: 'qmdUrl', label: 'qmd address (search)', kind: 'url', placeholder: 'http://192.168.1.10:8995/mcp', path: ['modules', 'memory', 'qmdUrl'] }],
});
// Choosing "run it with Neon" puts these back, so addresses left over from an existing service cannot point a bundled install at something else.
const BUNDLED = Object.freeze({ memory: { memqUrl: 'http://memq:8951', qmdUrl: 'http://qmd:8995/mcp', curatorUrl: null } });

const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const lines = (text) => String(text ?? '').split('\n').map((l) => l.trim()).filter((l) => NAME.test(l));
const get = (obj, path) => path.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
const put = (obj, path, value) => { let o = obj; for (const k of path.slice(0, -1)) o = o[k] = (o[k] && typeof o[k] === 'object' ? o[k] : {}); o[path.at(-1)] = value; };

// probes: { <id>: async () => ({ ok, detail }) } (see probes.mjs); hooks: { <id>: { ensure() } } run before an install is saved; tokenHas(name): is a token saved (never its value);
// devices(): the paired devices ([{ id, online }]); apk(): what the phone app download is ({ available, ... }) or null.
export function createAddonControl({ catalog, modules = [], config, file, helper = null, checkConfig = defaultCheck, setupOf = () => [], problemsOf = () => [], email = null, probes = {}, hooks = {}, tokenHas = () => false, devices = () => [], apk = () => null, signin = null, probeTtlMs = 60_000, probeLimitMs = 15_000, now = () => Date.now() } = {}) {
  if (!catalog || !config || !file) throw new Error('catalog, config and file are required');
  const moduleOf = (id) => modules.find((m) => m.id === id) ?? null;
  const label = (id) => catalog[id]?.label ?? id;
  // A module runs in containers unless it was pointed at services you already have ("external").
  const readOverlay = () => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; } catch { return {}; } };
  // The mode you last chose (saved, maybe not applied yet) beats the one Neon started with.
  const modeOf = (id, over = readOverlay()) => over.modules?.[id]?.mode ?? config.modules?.[id]?.mode ?? 'bundled';
  const containersOf = (id, mode = modeOf(id)) => {
    const services = moduleOf(id)?.compose?.services;
    return Array.isArray(services) && services.length && mode !== 'external' ? services : [];
  };
  const writeOverlay = (value) => {
    checkConfig(value, file);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file);
  };
  const ask = async (action) => (helper ? await helper({ action }) : null);

  // What each add-on's live test last said. A test reaches out to the service (Home Assistant, Railway, the vault...), so it runs when asked
  // (opening the page, Check again, Test connection), never on every list request, and a result is trusted for a minute.
  const seen = new Map();
  const fresh = (id) => { const r = seen.get(id); return r && now() - r.at < probeTtlMs ? { ok: r.ok, detail: r.detail } : null; };
  const flying = new Map(); // a test already on its way is shared, so two open pages do not both call the service
  function runProbe(id) {
    if (flying.has(id)) return flying.get(id);
    const job = (async () => {
      let timer, r;
      try {
        const x = await Promise.race([probes[id](), new Promise((_, no) => { timer = setTimeout(() => no(new Error('it did not answer in time')), probeLimitMs); })]);
        r = { ok: !!x.ok, detail: String(x.detail ?? '').slice(0, 400) };
      } catch (e) { r = { ok: false, detail: `The test could not run: ${String(e.message || e).slice(0, 200)}` }; }
      finally { clearTimeout(timer); }
      seen.set(id, { ...r, at: now() });
      return r;
    })().finally(() => flying.delete(id));
    flying.set(id, job);
    return job;
  }

  // Which of the compose files' services exist and which are running. null = the helper did not answer (not started, or no socket here).
  async function stack() {
    const [defined, running] = helper ? await Promise.all([ask('services'), ask('running')]) : [null, null];
    return { helper: !!defined?.ok, defined: defined?.ok ? new Set(lines(defined.output)) : null, running: running?.ok ? new Set(lines(running.output)) : null };
  }

  async function list() {
    const st = await stack(), over = readOverlay();
    return {
      helper: st.helper,
      stack: st.defined ? { defined: [...st.defined], running: st.running ? [...st.running] : null } : null, // what this installation's Compose files actually define
      addons: Object.entries(catalog).map(([id, a]) => {
        const services = containersOf(id), saved = over.addons?.[id];
        const containers = services.length ? {
          services,
          missing: st.defined ? services.filter((s) => !st.defined.has(s)) : [],
          stopped: st.running ? services.filter((s) => (!st.defined || st.defined.has(s)) && !st.running.has(s)) : [],
          known: !!st.defined,
        } : null;
        const guide = GUIDES[id] ?? null;
        const enabled = !!config.addons?.[id], pendingRestart = typeof saved === 'boolean' && saved !== enabled;
        const missing = enabled ? setupOf(id) : [];
        const status = statusOf({ enabled, pendingRestart, missing, containers, problems: enabled ? problemsOf(id) : [],
          requiresOff: enabled ? (a.requires ?? []).filter((r) => !config.addons?.[r]).map(label) : [], hasProbe: !!probes[id], probe: fresh(id) });
        return {
          id, label: a.label, description: a.note, requires: a.requires ?? [],
          enabled, status,
          guide: guide ? { ...guide, tokens: undefined, sideload: guide.apk ? SIDELOAD : undefined } : null,
          tokens: (guide?.tokens ?? []).map((t) => ({ name: t.name, label: t.label, existingOnly: !!t.existingOnly, saved: !!tokenHas(t.name) })),
          mode: EXTERNAL[id] ? modeOf(id, over) : null,
          existing: EXTERNAL[id] ? EXTERNAL[id].map(({ key, label: l, kind, placeholder, path }) => ({ key, label: l, kind, placeholder, value: String(get(over, path) ?? get(config, path) ?? '') })) : null,
          canTest: !!probes[id],
          devices: id === 'cad' ? devices() : undefined,
          apk: guide?.apk ? apk() : undefined,
          signin: id === 'moneyMatters' && signin ? signin.status() : undefined, // Neon's own sign-in to Money Matters (not a token: an OAuth grant)
          email: id === 'gmail' && email ? email.status() : undefined, // the connected Gmail accounts, what each is allowed, and the redirect address to register at Google
          pendingRestart,
          containers,
          setup: { missing }, // switched on but nothing behind it yet (an address, a token file)
          fields: (FIELDS[id] ?? []).map(({ key, label: l, kind, placeholder, path }) => ({ key, label: l, kind, placeholder, value: String(get(over, path) ?? get(config, path) ?? '') })),
        };
      }),
    };
  }

  function checkValues(fields, values) {
    const out = {}; const over = readOverlay();
    for (const f of fields) {
      const raw = values?.[f.key];
      let v = typeof raw === 'string' ? raw.trim() : '';
      if (!v) v = String(get(over, f.path) ?? get(config, f.path) ?? '');
      if (!v) throw fail(400, `${f.label} is needed.`, { field: f.key });
      if (v.length > 300 || /[\u0000-\u001f]/.test(v)) throw fail(400, `${f.label} is not valid.`, { field: f.key });
      if (f.kind === 'device') {
        if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(v)) throw fail(400, `${f.label} must be one of your paired devices.`, { field: f.key });
        if (!devices().some((d) => d.id === v)) throw fail(400, `${v} is not a paired device. Pair the PC in Settings > Devices first.`, { field: f.key });
      }
      if (f.kind === 'winpath' && !/^[A-Za-z]:\\[A-Za-z0-9 _.\\-]{1,200}$/.test(v)) throw fail(400, `${f.label} must be a Windows folder like ${f.placeholder} (letters, digits, spaces and . _ - only).`, { field: f.key });
      if (f.kind === 'url') {
        let u; try { u = new URL(v); } catch { throw fail(400, `${f.label} must be a web address like ${f.placeholder}.`, { field: f.key }); }
        if (!/^https?:$/.test(u.protocol)) throw fail(400, `${f.label} must be a web address (http or https) like ${f.placeholder}.`, { field: f.key });
        if (u.username || u.password) throw fail(400, `${f.label} must not have a user name or password in it; credentials go in Settings > Tokens.`, { field: f.key });
        v = u.pathname === '/' && !u.search && !u.hash ? u.href.replace(/\/$/, '') : u.href;
      }
      out[f.key] = v;
    }
    return out;
  }

  async function install(id, values = {}) {
    seen.delete(id);
    if (!Object.hasOwn(catalog, id)) throw fail(404, 'no such add-on');
    const off = (catalog[id].requires ?? []).filter((r) => !config.addons?.[r]);
    if (off.length) throw fail(409, `${label(id)} needs ${off.map(label).join(' and ')} first. Install that, then come back.`, { needs: off });
    const clean = checkValues(FIELDS[id] ?? [], values), steps = [];
    // Install is "run it with Neon" (its containers). A module that can also point at a service you already run goes back to bundled mode here.
    const services = containersOf(id, EXTERNAL[id] ? 'bundled' : modeOf(id));
    if (services.length) {
      const st = await stack();
      if (!st.helper) throw fail(503, 'The host helper is not answering, so Neon cannot start containers from here. Run ./neon setup on the host (it installs the helper), or start them yourself with ./neon addons.', { code: 'no-helper' });
      const missing = services.filter((s) => !st.defined.has(s));
      if (missing.length) throw fail(409, `${label(id)} runs in containers (${services.join(', ')}) that this installation's Compose files do not define yet (missing: ${missing.join(', ')}). Add them to the Compose files, then click Install again.`, { code: 'no-containers', missing });
      if (moduleOf(id)?.compose?.secrets) { // the tokens its containers and Neon share, made once and never replaced
        const p = await ask(`prepare-addon-${id}`);
        if (!p?.ok) throw fail(502, `Could not make the tokens ${label(id)} needs: ${/not allowed/.test(String(p?.error)) ? 'the host helper is out of date (restart it: systemctl --user restart neon-compose-helper)' : String(p?.error ?? p?.output ?? 'no answer').slice(0, 200)}`, { code: 'prepare-failed' });
        steps.push(`Tokens ready (${String(p.output ?? '').trim() || 'ok'}).`);
      }
      const r = await ask(`install-addon-${id}`);
      if (!r?.ok) throw fail(502, `Starting the containers failed: ${String(r?.error ?? r?.output ?? 'no answer').trim().split('\n').slice(-3).join(' ').slice(0, 300)}`, { code: 'start-failed' });
      steps.push(`Started ${services.join(', ')}.`);
    }
    if (hooks[id]?.ensure) { const made = await hooks[id].ensure(); if (made) steps.push('Set up the railway-api credential (a pointer to the saved token).'); }
    const over = readOverlay(); over.addons = { ...(over.addons ?? {}), [id]: true };
    for (const f of FIELDS[id] ?? []) put(over, f.path, clean[f.key]);
    if (EXTERNAL[id]) over.modules = { ...(over.modules ?? {}), [id]: { ...(over.modules?.[id] ?? {}), mode: 'bundled', ...(BUNDLED[id] ?? {}) } };
    writeOverlay(over);
    steps.push(`Switched ${label(id)} on.`);
    return { ok: true, id, steps };
  }

  // Point a module at a service you already run (no containers of ours): switched on, mode external, with the address.
  async function connect(id, values = {}) {
    seen.delete(id);
    const fields = EXTERNAL[id];
    if (!fields) throw fail(404, 'that add-on cannot be pointed at an existing service from here');
    const clean = checkValues(fields, values), over = readOverlay();
    over.addons = { ...(over.addons ?? {}), [id]: true };
    for (const f of fields) put(over, f.path, clean[f.key]);
    over.modules = { ...(over.modules ?? {}), [id]: { ...(over.modules?.[id] ?? {}), mode: 'external' } };
    writeOverlay(over);
    return { ok: true, id, steps: [`Saved the address and switched ${label(id)} on, pointing at it.`] };
  }

  async function disable(id) {
    seen.delete(id);
    if (!Object.hasOwn(catalog, id)) throw fail(404, 'no such add-on');
    // Anything that needs this one goes off with it, or it would be switched on and unable to work.
    const off = new Set([id]);
    for (let grew = true; grew;) { grew = false; for (const [k, a] of Object.entries(catalog)) if (!off.has(k) && (a.requires ?? []).some((r) => off.has(r))) { off.add(k); grew = true; } }
    const over = readOverlay(); over.addons = { ...(over.addons ?? {}) };
    for (const k of off) over.addons[k] = false;
    writeOverlay(over);
    return { ok: true, id, off: [...off], steps: [`Switched ${[...off].map(label).join(', ')} off. Any containers it started keep running; stop them with ./neon down if you do not want them.`] };
  }

  // "Test connection": the add-on's probe, run against what is saved now. Plain words either way; a probe that crashes says so instead of hanging the page.
  async function test(id) {
    if (!Object.hasOwn(catalog, id)) throw fail(404, 'no such add-on');
    if (!probes[id]) throw fail(404, `there is no connection test for ${label(id)}`);
    return runProbe(id);
  }

  // Run the live tests that the list is waiting on (the ones whose add-on is on and not blocked by something simpler) and return the list again.
  // force: test again even where a result is still fresh (the "Check again" button).
  async function health({ force = false } = {}) {
    const first = await list();
    const targets = first.addons.filter((a) => a.enabled && probes[a.id] && (a.status.state === 'checking' || (force && (a.status.state === 'connected' || a.status.fix === 'test'))));
    await Promise.all(targets.map((a) => runProbe(a.id)));
    return targets.length ? list() : first;
  }

  // Neon reads its configuration once, at start, so a switch takes effect after a restart. The helper answers first and restarts after.
  async function restart() {
    if (!helper) return { started: false, reason: 'no helper' };
    const r = await ask('restart-neon');
    return r?.ok ? { started: true } : { started: false, reason: String(r?.error ?? 'the host helper is not answering').slice(0, 200) };
  }

  return { list, health, install, connect, test, disable, restart };
}
