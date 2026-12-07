// Local AI engines on this device (Ollama, LM Studio, a llama.cpp server), offered to Neon as lanes beside the lab broker's.
// The node only ever talks to them on 127.0.0.1, so nothing on the device is opened to the network: Neon reaches them through the
// node's own outbound link. Finding them is always on (`engines` reports what is up, with models and load); RUNNING a job on one
// (`engine_chat`) needs the device's own consent in its config, per engine:
//   "engines": { "ollama": { "offer": true, "concurrency": 1 }, "lmstudio": { "offer": false }, "llamacpp": { "port": 8081 } }
// Each offered engine is a lane with a fixed number of jobs at once (default 1); a job past that is refused as busy, never queued here
// (Neon or the broker does the queueing).
import { CFG, refuse, exec } from '../lib/base.mjs';
import { loadSettings, engineWindow } from '../lib/settings.mjs';
import { getPresence } from './presence.mjs';

export const KINDS = {
  ollama: { label: 'Ollama', port: 11434 },
  lmstudio: { label: 'LM Studio', port: 1234 },
  llamacpp: { label: 'llama.cpp', port: 8080 },
};
const MAX_BODY = 2_000_000, MAX_MESSAGES = 200;
const running = new Map(); // engine id -> jobs this node is running on it now

const modelRunning = new Map(); // `${engine id}\n${model}` -> jobs on that model now (for the slot list)
// The device's own settings (settings.json) give the defaults; a key set under `engines` in config.json still wins.
const conf = (id) => { const c = (CFG.engines ?? {})[id]; let s = {}; try { s = loadSettings().value.engines?.[id] ?? {}; } catch {} return { ...s, ...(c && typeof c === 'object' ? c : {}) }; };
const portOf = (id) => { const p = Number(conf(id).port); return Number.isInteger(p) && p > 0 && p < 65536 ? p : KINDS[id].port; };
const lanes = (id) => { const n = Number(conf(id).concurrency); return Number.isInteger(n) && n >= 1 && n <= 8 ? n : 1; };
const base = (id) => `http://127.0.0.1:${portOf(id)}`;

async function getJson(url, fetchImpl, ms = 2500) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

// What each kind says about itself. Every probe is best effort: an engine that is not running is reported down, not an error.
async function probe(id, fetchImpl) {
  const b = base(id), out = { up: false, models: [], loaded: [], slots: null };
  try {
    if (id === 'ollama') {
      out.models = ((await getJson(`${b}/api/tags`, fetchImpl)).models ?? []).map((m) => String(m.name ?? m.model)).filter(Boolean);
      out.up = true;
      try { out.loaded = ((await getJson(`${b}/api/ps`, fetchImpl)).models ?? []).map((m) => String(m.name ?? m.model)).filter(Boolean); } catch {}
    } else {
      out.models = ((await getJson(`${b}/v1/models`, fetchImpl)).data ?? []).map((m) => String(m.id)).filter(Boolean);
      out.up = true;
      if (id === 'llamacpp') {
        try {
          const s = await getJson(`${b}/slots`, fetchImpl);
          if (Array.isArray(s)) out.slots = { total: s.length, busy: s.filter((x) => x.is_processing || x.state === 1).length };
        } catch {} // /slots is off unless the server was started with --slots
        out.loaded = out.models; // a llama.cpp server holds the model it was started with
      }
    }
  } catch { out.up = false; }
  out.models = out.models.slice(0, 100); out.loaded = out.loaded.slice(0, 20);
  return out;
}

export async function engines({ fetchImpl = fetch } = {}) {
  const ids = Object.keys(KINDS);
  const found = await Promise.all(ids.map((id) => probe(id, fetchImpl)));
  return ids.map((id, i) => ({
    id, label: KINDS[id].label, port: portOf(id), ...found[i],
    offered: conf(id).offer === true, concurrency: lanes(id), running: running.get(id) ?? 0,
  }));
}

// One chat completion (OpenAI style, not streamed) on an offered engine. Returns the reply text and the usage counts.
export async function engineChat(a = {}, { fetchImpl = fetch } = {}) {
  const id = a.engine;
  if (!Object.hasOwn(KINDS, id)) refuse(`unknown engine '${id}' (known: ${Object.keys(KINDS).join(', ')})`);
  if (conf(id).offer !== true) refuse(`${KINDS[id].label} is not offered by this device (its config does not set engines.${id}.offer)`);
  if (typeof a.model !== 'string' || !a.model || a.model.length > 200) refuse('model must be a model name');
  if (!Array.isArray(a.messages) || !a.messages.length || a.messages.length > MAX_MESSAGES) refuse(`messages must be 1-${MAX_MESSAGES} chat messages`);
  const body = { model: a.model, stream: false,
    messages: a.messages.map((m) => ({ role: ['system', 'user', 'assistant'].includes(m?.role) ? m.role : refuse('a message role must be system, user or assistant'), content: String(m.content ?? '') })) };
  if (Number.isFinite(a.max_tokens)) body.max_tokens = Math.max(1, Math.min(Math.trunc(a.max_tokens), 32768));
  if (Number.isFinite(a.temperature)) body.temperature = Math.max(0, Math.min(a.temperature, 2));
  const json = JSON.stringify(body);
  if (json.length > MAX_BODY) refuse(`the request is over ${MAX_BODY} characters`);
  const now = running.get(id) ?? 0;
  if (now >= lanes(id)) refuse(`busy: ${KINDS[id].label} is running ${now} of ${lanes(id)} jobs on this device`);
  running.set(id, now + 1); const mk = `${id}\n${a.model}`; modelRunning.set(mk, (modelRunning.get(mk) ?? 0) + 1);
  const t0 = Date.now();
  try {
    const timeout = Math.min(Number(a.timeout) || 300, 900);
    let r;
    try { r = await fetchImpl(`${base(id)}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: json, signal: AbortSignal.timeout(timeout * 1000) }); }
    catch (e) { throw new Error(e.name === 'TimeoutError' ? `${KINDS[id].label} did not answer within ${timeout}s` : `${KINDS[id].label} is not reachable on port ${portOf(id)} (${e.message})`); }
    const text = await r.text();
    if (!r.ok) throw new Error(`${KINDS[id].label} answered ${r.status}: ${text.slice(0, 300)}`);
    let j; try { j = JSON.parse(text); } catch { throw new Error(`${KINDS[id].label} sent something that is not JSON`); }
    const choice = j.choices?.[0] ?? {};
    return { engine: id, model: j.model ?? a.model, content: String(choice.message?.content ?? ''), finish: choice.finish_reason ?? null,
      usage: j.usage ? { prompt: j.usage.prompt_tokens ?? null, completion: j.usage.completion_tokens ?? null } : null, ms: Date.now() - t0 };
  } finally { running.set(id, Math.max(0, (running.get(id) ?? 1) - 1)); modelRunning.set(mk, Math.max(0, (modelRunning.get(mk) ?? 1) - 1)); }
}

// GPU memory, when this device has an NVIDIA card (best effort: no card, no driver or a slow answer is simply "no vram").
export async function gpuVram({ run = exec } = {}) {
  try {
    const out = (await run('nvidia-smi', ['--query-gpu=name,memory.used,memory.total', '--format=csv,noheader,nounits'], { timeout: 4 })).stdout ?? '';
    const [name, used, total] = out.split('\n')[0].split(',').map((x) => x.trim());
    const usedMiB = Number(used), totalMiB = Number(total);
    return name && Number.isFinite(usedMiB) && Number.isFinite(totalMiB) && totalMiB > 0 ? { name: name.slice(0, 60), usedMiB, totalMiB } : null;
  } catch { return null; }
}

// What this node serves, for Neon's model slots: one entry per model on each engine that is up AND offered AND inside its open hours.
// Sent to Neon (POST /node/event {type:'models'}). An engine that is not offered, or not running, is not reported at all.
export async function modelReport({ fetchImpl = fetch, run = exec, idleSeconds = getPresence()?.idleSeconds ?? null, now = new Date() } = {}) {
  const found = (await engines({ fetchImpl })).filter((e) => e.up && e.offered && engineWindow(e.id, { now, idleSeconds, s: { engines: { [e.id]: conf(e.id) } } }).open);
  if (!found.length) return [];
  const vram = await gpuVram({ run });
  return found.flatMap((e) => e.models.slice(0, 40).map((m) => ({ id: m, engine: e.id, endpoint: `${e.label} :${e.port}`, concurrency: e.concurrency, running: modelRunning.get(`${e.id}\n${m}`) ?? 0, loaded: e.loaded.includes(m), ...(vram ? { vram } : {}) })));
}

export const offersEngines = () => Object.keys(KINDS).some((id) => conf(id).offer === true);
