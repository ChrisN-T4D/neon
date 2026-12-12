import { verbFor } from './replies.mjs';

// Home Assistant for the quick lane: its own sentence matcher (Assist), weather, and a small tool set for
// sentences Assist cannot match. Nothing here calls a model.

const DEFAULT_TOOLS = [
  'intent__HassTurnOn',
  'intent__HassTurnOff',
  'intent__HassSetPosition',
  'climate__HassClimateSetTemperature',
  'fan__HassFanSetSpeed',
  'media_player__HassMediaPause',
  'media_player__HassMediaUnpause',
  'media_player__HassSetVolume',
  'vacuum__HassVacuumStart',
  'vacuum__HassVacuumReturnToBase',
  'homeassistant__GetLiveContext',
];

const TOOL_RESULT_CHARS = 3500;

function compactSchema(schema) {
  if (Array.isArray(schema)) return schema.map(compactSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'description' || k === 'title') continue;
    if (k === 'enum' && Array.isArray(v) && v.length > 8) continue;
    out[k] = compactSchema(v);
  }
  return out;
}

// What Assist said, in terms the lane can use. `kind` is one of:
//   action    something was done (success / failed name lists say what)
//   answer    a state question about a named device: Assist's own words are the answer
//   unverified a bare Yes/No with no device behind it (a "front door" that is a contact sensor, not a lock, still gets a
//             hollow "No" to "is it locked"); spoken with a caveat, never as a plain fact
//   ambiguous more than one thing matched
//   not_found no device or area by that name
//   nomatch   the sentence was not understood
//   error     Home Assistant failed
export function interpretAssist(json) {
  const r = json?.response;
  if (!r || typeof r !== 'object') return { kind: 'error', speech: '' };
  const speech = String(r.speech?.plain?.speech || '').trim();
  const data = r.data || {};
  const names = (list) => (Array.isArray(list) ? list.map((x) => String(x?.name || x?.id || '').trim()).filter(Boolean) : []);
  const success = names(data.success);
  const failed = names(data.failed);
  const targets = Array.isArray(data.targets) ? data.targets : [];
  const base = { speech, success, failed, targets, code: data.code || null };

  if (r.response_type === 'error') {
    if (/more than one|be more specific/i.test(speech)) return { ...base, kind: 'ambiguous' };
    if (data.code === 'no_valid_targets' && /not aware|couldn.?t find|no (device|area|floor|entity)/i.test(speech)) return { ...base, kind: 'not_found' };
    if (data.code === 'failed_to_handle' || data.code === 'unknown') return { ...base, kind: 'error' };
    return { ...base, kind: 'nomatch' };
  }
  if (r.response_type === 'query_answer') {
    if (!success.length && /^(yes|no)\b[.!]?$/i.test(speech)) return { ...base, kind: 'unverified' };
    return { ...base, kind: 'answer' };
  }
  return { ...base, kind: 'action' };
}

// "Turned on the lights" -> on, "Brightness set to 50%" -> set 50%. Returns null when the wording is not one it knows,
// and the caller then speaks Assist's own sentence rather than guess.
export function actionFromSpeech(speech) {
  const s = String(speech || '').trim();
  if (/^(turned|turning|switched) on\b/i.test(s)) return { key: 'on' };
  if (/^(turned|turning|switched) off\b/i.test(s)) return { key: 'off' };
  if (/^(opened|opening)\b/i.test(s)) return { key: 'open' };
  if (/^(closed|closing)\b/i.test(s)) return { key: 'close' };
  if (/^locked\b/i.test(s)) return { key: 'lock' };
  if (/^unlocked\b/i.test(s)) return { key: 'unlock' };
  const set = s.match(/\bset to (.+?)\.?$/i) || s.match(/^(?:brightness|temperature|position|volume|color|colour) (?:set )?(?:to )?(.+?)\.?$/i);
  if (set) return { key: 'set', value: set[1].trim() };
  return null;
}

/** Turns an interpreted Assist result into the words Neon speaks. Never says "done" for something that failed. */
export function renderAssist(result, replies) {
  const say = (key, vars) => replies.say(key, vars) || result.speech || '';
  switch (result.kind) {
    case 'answer':
      return result.speech || say('failed', { failed: 'Home Assistant' });
    case 'ambiguous':
      return say('ambiguous');
    case 'not_found':
      return say('not_found');
    case 'nomatch':
      return say('not_found');
    case 'unverified':
      return say('unsure', { answer: (result.speech || 'no').replace(/[.!]+$/, '').toLowerCase() });
    case 'error':
      return say('failed', { failed: 'That' });
    case 'action': {
      const failed = result.failed.slice(0, 2).join(' and ');
      if (result.failed.length && !result.success.length) return say('failed', { failed });
      const action = actionFromSpeech(result.speech);
      if (!action || !result.success.length) return result.speech || say('failed', { failed: 'That' });
      const area = result.targets.length === 1 && result.targets[0]?.type === 'area' ? String(result.targets[0].name || '') : '';
      let name;
      if (result.success.length > 2) name = area ? `${area} (${result.success.length} things)` : `${result.success.length} things`;
      else name = result.success.join(' and ');
      const line = say(action.key, { name, is: verbFor(result.success.length > 2 ? '3 things' : name), value: action.value || '', count: result.success.length });
      if (result.failed.length) return `${line} ${say('partial', { failed })}`.trim();
      return line;
    }
    default:
      return result.speech || '';
  }
}

export function createHome({
  url,
  getToken,
  agentId = 'conversation.home_assistant',
  weatherEntity = 'weather.home',
  tools = DEFAULT_TOOLS,
  fetchFn = fetch,
  timeoutMs = 6000,
} = {}) {
  const base = String(url || '').replace(/\/+$/, '');
  const enabled = Boolean(base);

  async function call(path, { method = 'GET', body, headers = {}, timeout = timeoutMs } = {}) {
    const token = getToken?.();
    if (!token) throw Object.assign(new Error('No Home Assistant token is saved.'), { code: 'no_token' });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetchFn(`${base}${path}`, {
        method,
        signal: ctrl.signal,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (!res.ok) throw Object.assign(new Error(`Home Assistant answered ${res.status}`), { code: 'http', status: res.status });
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async function callJson(path, opts) {
    const text = await call(path, opts);
    try { return JSON.parse(text); } catch { throw Object.assign(new Error('Home Assistant sent something that was not JSON.'), { code: 'bad_json' }); }
  }

  /** Sends one sentence to Assist. */
  async function assist(text) {
    const json = await callJson('/api/conversation/process', { method: 'POST', body: { text, language: 'en', agent_id: agentId } });
    return interpretAssist(json);
  }

  /** Current conditions and a few days of forecast for the spoken weather answer. */
  async function weather() {
    const state = await callJson(`/api/states/${encodeURIComponent(weatherEntity)}`);
    const attrs = state.attributes || {};
    const out = {
      condition: state.state,
      temperature: attrs.temperature,
      unit: attrs.temperature_unit || '',
      windSpeed: attrs.wind_speed,
      windUnit: attrs.wind_speed_unit || '',
      humidity: attrs.humidity,
      forecast: [],
    };
    try {
      const fc = await callJson('/api/services/weather/get_forecasts?return_response', {
        method: 'POST',
        body: { entity_id: weatherEntity, type: 'daily' },
      });
      const days = fc?.service_response?.[weatherEntity]?.forecast;
      if (Array.isArray(days)) {
        out.forecast = days.slice(0, 5).map((d) => ({
          date: d.datetime,
          condition: d.condition,
          high: d.temperature,
          low: d.templow,
          rainChance: d.precipitation_probability ?? null,
          rain: d.precipitation ?? null,
          wind: d.wind_speed ?? null,
        }));
      }
    } catch {
      // Current conditions alone still answer most weather questions.
    }
    return out;
  }

  // The small tool set for sentences Assist does not understand, fetched once and kept.
  let toolCache = null;
  let toolCacheAt = 0;
  async function mcp(method, params) {
    const token = getToken?.();
    if (!token) throw Object.assign(new Error('No Home Assistant token is saved.'), { code: 'no_token' });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchFn(`${base}/api/mcp/assist`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
      });
      if (!res.ok) throw Object.assign(new Error(`Home Assistant answered ${res.status}`), { code: 'http', status: res.status });
      let text = await res.text();
      const sse = text.match(/^data: (.*)$/m);
      if (sse) text = sse[1];
      const json = JSON.parse(text);
      if (json.error) throw new Error(json.error.message || 'Home Assistant tool error');
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Tool definitions in the OpenAI function format, trimmed to the allowed list. */
  async function toolDefs() {
    if (!enabled || !tools?.length) return [];
    if (toolCache && Date.now() - toolCacheAt < 10 * 60_000) return toolCache;
    const result = await mcp('tools/list', {});
    const allowed = new Set(tools);
    toolCache = (result?.tools || [])
      .filter((t) => allowed.has(t.name))
      .map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: String(t.description || '').slice(0, 220),
          parameters: compactSchema(t.inputSchema || { type: 'object', properties: {} }),
        },
      }));
    toolCacheAt = Date.now();
    return toolCache;
  }

  async function callTool(name, args) {
    if (!(tools || []).includes(name)) return { isError: true, text: `${name} is not an allowed Home Assistant tool.` };
    const result = await mcp('tools/call', { name, arguments: args && typeof args === 'object' ? args : {} });
    const text = (result?.content || []).map((c) => c?.text || '').join('\n').trim();
    return { isError: Boolean(result?.isError), text: text.length > TOOL_RESULT_CHARS ? `${text.slice(0, TOOL_RESULT_CHARS)}\n(cut short)` : text };
  }

  return { enabled, assist, weather, toolDefs, callTool, weatherEntity };
}
