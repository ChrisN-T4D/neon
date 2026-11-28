// Qwen Code on OpenRouter, set up from Settings > Engines instead of Qwen's own menu (`./neon login qwen` > Third-party Providers >
// OpenRouter). Runs in the engines container, which holds Qwen's sign-in. It writes the same settings Qwen's menu writes, in Qwen's own
// ~/.qwen/settings.json, so the menu and this button see one setup:
//   modelProviders.openai: [{ id, name, baseUrl: OpenRouter, envKey: OPENROUTER_API_KEY }]   the model entry (other entries are kept)
//   env.OPENROUTER_API_KEY                                                                  the key (Qwen reads it from here at start)
//   security.auth.selectedType: "openai", model.name, model.baseUrl                          the selection
// Everything else in the file is left as it is. The key is never returned: the state says which provider and model, nothing more.
import { readFileSync, writeFileSync, renameSync, mkdirSync, chmodSync } from 'node:fs';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_ENV_KEY = 'OPENROUTER_API_KEY';
export const OPENROUTER_KEY = /^sk-or-[A-Za-z0-9_-]{16,200}$/;
export const OPENROUTER_MODEL = /^[A-Za-z0-9][A-Za-z0-9._/:-]{1,150}$/;

const fileOf = (home) => `${home}/.qwen/settings.json`;
const isOpenRouter = (url) => String(url ?? '').replace(/\/+$/, '') === OPENROUTER_BASE_URL;
function read(home) {
  let text;
  try { text = readFileSync(fileOf(home), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  try { const s = JSON.parse(text); return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; }
  catch { throw new Error("Qwen's settings file (~/.qwen/settings.json in the engines container) is not plain JSON, so Neon will not rewrite it. Use ./neon login qwen instead."); }
}
function write(home, s) {
  mkdirSync(`${home}/.qwen`, { recursive: true, mode: 0o700 });
  const tmp = `${fileOf(home)}.neon-${process.pid}`; // written whole, then moved into place: Qwen never reads half a file
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 }); renameSync(tmp, fileOf(home)); chmodSync(fileOf(home), 0o600);
}

export function openRouterState(home) {
  let s; try { s = read(home); } catch { return { provider: null }; }
  const on = isOpenRouter(s.model?.baseUrl) && s.security?.auth?.selectedType === 'openai' && typeof s.env?.[OPENROUTER_ENV_KEY] === 'string' && !!s.env[OPENROUTER_ENV_KEY];
  return on ? { provider: 'openrouter', model: String(s.model?.name ?? '') } : { provider: null };
}

// keepKey: change the model only, with the key already saved here (Settings sends no key then).
export function connectOpenRouter(home, { apiKey, model, name, keepKey = false } = {}) {
  apiKey = String(apiKey ?? '').trim(); model = String(model ?? '').trim();
  if (keepKey && !apiKey) { const saved = read(home).env?.[OPENROUTER_ENV_KEY]; if (typeof saved === 'string') apiKey = saved; if (!apiKey) throw new Error('No OpenRouter key is saved yet; paste one.'); }
  if (!OPENROUTER_KEY.test(apiKey)) throw new Error('That does not look like an OpenRouter key (they start with sk-or-).');
  if (!OPENROUTER_MODEL.test(model)) throw new Error('Pick a model.');
  const s = read(home);
  const others = (Array.isArray(s.modelProviders?.openai) ? s.modelProviders.openai : []).filter((m) => !isOpenRouter(m?.baseUrl));
  const label = typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : model;
  s.modelProviders = { ...(s.modelProviders ?? {}), openai: [{ id: model, name: label, baseUrl: OPENROUTER_BASE_URL, envKey: OPENROUTER_ENV_KEY }, ...others] };
  s.env = { ...(s.env ?? {}), [OPENROUTER_ENV_KEY]: apiKey };
  s.security = { ...(s.security ?? {}), auth: { ...(s.security?.auth ?? {}), selectedType: 'openai' } };
  s.model = { ...(s.model ?? {}), name: model, baseUrl: OPENROUTER_BASE_URL };
  write(home, s);
  return openRouterState(home);
}

export function disconnectOpenRouter(home) {
  const s = read(home);
  if (!Object.keys(s).length) return openRouterState(home);
  if (s.env) delete s.env[OPENROUTER_ENV_KEY];
  if (Array.isArray(s.modelProviders?.openai)) s.modelProviders.openai = s.modelProviders.openai.filter((m) => !isOpenRouter(m?.baseUrl));
  if (isOpenRouter(s.model?.baseUrl)) { // the selection was OpenRouter's: clear it, so Qwen is plainly "not signed in" instead of pointing at a removed model
    delete s.model.name; delete s.model.baseUrl;
    if (s.security?.auth?.selectedType === 'openai') delete s.security.auth.selectedType;
  }
  write(home, s);
  return openRouterState(home);
}
