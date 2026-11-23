import { connect } from 'node:net';
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { createLoginController } from './agent.mjs';
import { engineAvailability, localAvailability } from './availability.mjs';

export function createEngineControl({ engines = null, home, localModel = null, config = null, configFile = null, addons = {}, board = true, maintenance = false, helperSocket = process.env.NEON_HELPER_SOCKET || '/run/neon-helper/compose.sock', fetchImpl = fetch, agentTimeoutMs = 5000, helperTimeouts = {}, seenFile = null, probeTimeoutMs = 3000 } = {}) {
  let localReady = false;
  const localLogin = createLoginController({ programs: { claude: { bin: '/opt/engines/bin/claude', pre: [] } } });
  const agent = async (path, method = 'GET', value = undefined) => {
    if (!engines) return null;
    try {
      const r = await fetchImpl(`${engines.url.replace(/\/$/, '')}${path}`, { method, signal: AbortSignal.timeout(agentTimeoutMs), headers: { authorization: `Bearer ${engines.token}`, ...(value === undefined ? {} : { 'content-type': 'application/json' }) }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
      return r.ok ? r : null;
    } catch { return null; }
  };
  const helper = (value, timeoutMs = undefined) => new Promise((resolve) => {
    const action = value?.action, ms = timeoutMs ?? helperTimeouts[action] ?? (action === 'status' ? 15000 : /^(install|restart)-/.test(action ?? '') ? 180000 : 15000);
    const s = connect(helperSocket); let data = '', settled = false;
    const finish = (result) => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { s.destroy(); finish({ ok: false, error: 'host helper timed out' }); }, ms);
    s.setEncoding('utf8'); s.on('data', (d) => { data += d; const i = data.indexOf('\n'); if (i >= 0) { try { finish(JSON.parse(data.slice(0, i))); } catch { finish({ ok: false, error: 'bad helper response' }); } s.destroy(); } });
    s.on('error', () => finish(null));
    s.on('close', () => finish({ ok: false, error: 'host helper closed without a reply' }));
    s.on('connect', () => s.write(`${JSON.stringify(value)}\n`));
  });
  // Engines that have been available here at least once; after that a failure reads "unavailable", not "set up".
  const seenMem = new Set();
  const readSeen = () => { if (!seenFile) return seenMem; try { return new Set(JSON.parse(readFileSync(seenFile, 'utf8')).seen ?? []); } catch { return new Set(); } };
  const probeLocal = async () => {
    const base = localModel.baseUrl.replace(/\/$/, ''); let host = base; try { host = new URL(base).host; } catch {}
    try {
      const r = await fetchImpl(`${base}/models`, { signal: AbortSignal.timeout(probeTimeoutMs), headers: localModel.apiKey ? { authorization: `Bearer ${localModel.apiKey}` } : {} });
      if (r.status === 401 || r.status === 403) return { ok: false, error: `${host} refused the key (HTTP ${r.status})` };
      if (!r.ok) return { ok: false, error: `${host} answered HTTP ${r.status}` };
      const j = await r.json().catch(() => null), ids = Array.isArray(j?.data) ? j.data.map((m) => m?.id).filter(Boolean) : [];
      if (ids.length && !ids.includes(localModel.model)) return { ok: false, error: `${host} is up but has no model named ${localModel.model}` };
      return { ok: true };
    } catch { return { ok: false, error: `no answer from ${host}` }; }
  };
  async function status() {
    const lmConfigured = !!(localModel?.baseUrl && localModel?.model);
    const [r, helperStatus, probe] = await Promise.all([agent('/status'), helper({ action: 'status' }), lmConfigured ? probeLocal() : null]);
    const e = r ? await r.json().catch(() => null) : null;
    const claudeInstalled = existsSync('/opt/engines/bin/claude') || existsSync('/usr/local/bin/claude') || existsSync('/usr/bin/claude');
    const claudeSignedIn = existsSync(`${home}/.claude/.credentials.json`) || !!process.env.ANTHROPIC_API_KEY || !!process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const enginesView = { codex: { installed: false, loggedIn: false, ...(e?.codex ?? {}) }, opencode: { installed: false, signedIn: false, ...(e?.opencode ?? {}) } };
    // Claude is the shell's local runner; its credentials must never be read from the engines container.
    enginesView.claude = { installed: claudeInstalled, loggedIn: claudeSignedIn, signedIn: claudeSignedIn };
    const seen = readSeen(), before = seen.size;
    for (const id of ['claude', 'codex', 'opencode']) {
      enginesView[id].availability = engineAvailability(id, enginesView[id], { seen: seen.has(id), agentMissing: !engines, agentDown: !!engines && !e });
      if (enginesView[id].availability.state === 'available') seen.add(id);
    }
    if (seenFile && seen.size !== before) { try { writeFileSync(seenFile, `${JSON.stringify({ seen: [...seen] })}\n`, { mode: 0o600 }); } catch {} }
    if (probe) localReady = !!probe.ok;
    enginesView.localModel = lmConfigured
      ? { installed: true, configured: true, ready: localReady, baseUrl: localModel.baseUrl, model: localModel.model, runner: localModel.runner || 'opencode', hasKey: !!localModel.apiKey, availability: localAvailability(localModel, probe) }
      : { configured: false, runner: localModel?.runner || 'opencode', availability: localAvailability(null) };
    if (board) enginesView.board = { installed: true, signInCommand: './neon login board-claude|board-codex|board-opencode' };
    if (maintenance) enginesView.maintenance = { installed: true, signInCommand: './neon login maint-claude|maint-codex|maint-opencode' };
    return { engines: enginesView, helper: { available: !!helperStatus?.ok, ...(helperStatus?.ok ? {} : { command: './neon setup' }) } };
  }
  const testLocal = async () => { localReady = false;
    if (!localModel?.baseUrl || !localModel?.model) return { ok: false, error: 'local model is not configured' };
    try {
      const r = await fetchImpl(`${localModel.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'content-type': 'application/json', ...(localModel.apiKey ? { authorization: `Bearer ${localModel.apiKey}` } : {}) }, body: JSON.stringify({ model: localModel.model, messages: [{ role: 'user', content: 'Reply with the word ready.' }], max_tokens: 8 }) });
      if (!r.ok) return { ok: false, error: `local model returned HTTP ${r.status}` };
      const j = await r.json(); localReady = true; return { ok: true, reply: String(j.choices?.[0]?.message?.content ?? '').slice(0, 500) };
    } catch { return { ok: false, error: 'local model test failed' }; }
  };
  const saveLocalModel = async (value) => {
    if (!configFile || !config) return { ok: false, error: 'local model settings are managed by ./neon setup; restart is required' };
    const baseUrl = String(value?.baseUrl ?? '').trim(), model = String(value?.model ?? '').trim(), apiKey = typeof value?.apiKey === 'string' && value.apiKey ? value.apiKey : (config.localModel?.apiKey ?? localModel?.apiKey ?? '');
    if (!/^https?:\/\/[^\s]+$/i.test(baseUrl) || !model || model.length > 200) throw new Error('base URL and model are required');
    const runner = value?.runner ?? localModel?.runner ?? 'opencode';
    if (!['opencode', 'direct'].includes(runner)) throw new Error('invalid local runner');
    const saved = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : {};
    saved.localModel = { ...(saved.localModel ?? {}), baseUrl, model, apiKey, runner }; writeFileSync(configFile, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 }); chmodSync(configFile, 0o600);
    config.localModel = { ...(config.localModel ?? {}), baseUrl, model, apiKey }; Object.assign(localModel ?? {}, config.localModel); localReady = false;
    return { ok: true, baseUrl, model, hasKey: !!apiKey, applies: 'after restart (runner config is loaded at startup)' };
  };
  const localEvents = (id) => ({ body: (async function* () { for await (const event of localLogin.events(id)) yield `${JSON.stringify(event)}\n`; })() });
  return { status, testLocal, saveLocalModel,
    startLogin: async (value) => value?.engine === 'claude' ? localLogin.start(value) : (await agent('/login/start', 'POST', value))?.json() ?? null,
    cancelLogin: async (id) => localLogin.get(id) ? { cancelled: localLogin.cancel(id) } : (await agent(`/login/cancel/${encodeURIComponent(id)}`, 'POST', {}))?.json() ?? null,
    events: (id) => localLogin.get(id) ? localEvents(id) : agent(`/login/events/${encodeURIComponent(id)}`), helper,
    // Codex plan usage as the engines container (which holds the sign-in) reports it; throws when that container does not answer.
    codexUsage: async () => { const r = await agent('/usage/codex'); if (!r) throw new Error('the engines container did not answer'); return (await r.json()).usage ?? null; } };
}
