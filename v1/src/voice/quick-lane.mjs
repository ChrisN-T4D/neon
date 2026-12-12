import { classifyTier } from './tiers.mjs';
import { createReplies } from './replies.mjs';
import { createHome, renderAssist } from './home.mjs';
import { createSearch, formatResults } from './search.mjs';
import { streamChat } from './llm.mjs';

// The quick lane for spoken questions. Code picks the tier (tiers.mjs), each tier loads only what it needs,
// and anything that needs memory, notes, reminders, the phone or several steps is handed to the full agent.
// It yields the same events as an engine runner: text_delta, error, done, plus a `handoff` event that tells
// the session manager to run the ordinary agent instead.

const VOICE_RULES = [
  'You are speaking out loud through the owner\'s phone.',
  'Reply in one to three short, plain sentences. No lists, no markdown, no emoji, no web addresses, no symbols read out.',
  'Say numbers and units the way a person would say them.',
].join(' ');

const CHAT_TOOL_RULES = [
  'If you do not know a fact, or it may have changed since you learned it, call web_search before answering.',
  'If the request needs the owner\'s memory, notes, reminders, timers, alarms, calendar, phone, files, or several steps, call hand_off and say nothing else.',
].join(' ');

const HOME_TOOL_RULES = [
  'You control the owner\'s house with the tools you have.',
  'To find a device or read a state, call homeassistant__GetLiveContext with a name, area or domain filter. To act, call the other tools.',
  'After acting, confirm in one short sentence naming what changed. If nothing matches or a tool fails, say so plainly.',
  'Never say something was done unless a tool reported it.',
].join(' ');

const HISTORY_TURNS = 6;
const HISTORY_CHARS = 400;
const MAX_ROUNDS = 3;

function clip(text, n) {
  const s = String(text || '').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function historyMessages(history) {
  const turns = (Array.isArray(history) ? history : [])
    .filter((e) => (e.role === 'user' || e.role === 'assistant') && String(e.text || '').trim())
    .slice(-HISTORY_TURNS);
  return turns.map((e) => ({ role: e.role, content: clip(e.text, HISTORY_CHARS) }));
}

function speakTime(now, tz) {
  const opts = tz ? { timeZone: tz } : {};
  return {
    time: new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', ...opts }).format(now),
    date: new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...opts }).format(now),
  };
}

export function createQuickLane({
  localModel = {},
  voice = {},
  homeUrl = '',
  getToken = () => null,
  getSoul = () => '',
  fetchFn = fetch,
  nowFn = () => new Date(),
  tz = undefined,
  replies = createReplies(),
  log = () => {},
} = {}) {
  const enabled = voice.quick !== false && Boolean(localModel.baseUrl);
  const home = createHome({
    url: voice.homeUrl || homeUrl,
    getToken,
    agentId: voice.assistAgent || undefined,
    weatherEntity: voice.weatherEntity || undefined,
    tools: Array.isArray(voice.homeTools) && voice.homeTools.length ? voice.homeTools : undefined,
    fetchFn,
  });
  const search = createSearch({ url: voice.searchUrl, fetchFn });
  const model = voice.model || localModel.model || 'strata';

  const systemFor = (...extra) => [String(getSoul() || '').trim().slice(0, 2500), VOICE_RULES, ...extra].filter(Boolean).join('\n\n');
  const timeLine = () => `Local time: ${nowFn().toLocaleString('en-US', tz ? { timeZone: tz } : undefined)}.`;

  // Streams one model answer, passing text through and collecting it. Returns { text, calls }.
  async function* answer({ messages, tools = null, signal, maxTokens = 300, buffer = false }) {
    let text = '';
    let calls = null;
    for await (const piece of streamChat({ baseUrl: localModel.baseUrl, model, messages, tools, maxTokens, signal, fetchFn })) {
      if (piece.type === 'text') {
        text += piece.text;
        if (!buffer) yield { type: 'text_delta', text: piece.text };
      } else if (piece.type === 'tool_calls') {
        calls = piece.calls;
      }
    }
    return { text, calls };
  }

  // The model with a few tools. `buffer` holds the words back until the end so a claim can be checked first.
  async function* withTools({ messages, tools, run, signal, buffer = false }) {
    const convo = [...messages];
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const last = round === MAX_ROUNDS - 1;
      const result = yield* answer({ messages: convo, tools: last ? null : tools, signal, buffer });
      if (!result.calls) return { text: result.text, handoff: false };
      convo.push({
        role: 'assistant',
        content: result.text || '',
        tool_calls: result.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
      });
      for (const c of result.calls) {
        const out = await run(c);
        if (out.handoff) return { text: '', handoff: true, reason: out.reason };
        convo.push({ role: 'tool', tool_call_id: c.id, content: out.text });
      }
    }
    return { text: '', handoff: false };
  }

  async function* timeTier(text) {
    const { time, date } = speakTime(nowFn(), tz);
    const wantsDate = /\b(date|day|today)\b/i.test(text);
    yield { type: 'text_delta', text: wantsDate ? replies.say('date', { date }) || `Today is ${date}.` : replies.say('time', { time }) || `It is ${time}.` };
  }

  async function* homeTier({ text, reason, history, signal }) {
    let result;
    try {
      result = await home.assist(text);
    } catch (err) {
      yield { type: 'text_delta', text: replies.say('unreachable') || 'Home Assistant did not answer.' };
      log({ tier: 'home', note: `assist failed: ${err.code || err.message}` });
      return;
    }
    if (result.kind === 'action' || result.kind === 'answer' || result.kind === 'unverified' || result.kind === 'error') {
      yield { type: 'text_delta', text: renderAssist(result, replies) };
      return;
    }

    // Assist did not understand the sentence, or could not tell which device. A model with a few house tools can try.
    let defs = [];
    try { defs = await home.toolDefs(); } catch { defs = []; }
    if (!defs.length) {
      yield { type: 'text_delta', text: renderAssist(result, replies) };
      return;
    }
    const isCommand = reason === 'home_command';
    const messages = [
      { role: 'system', content: systemFor(HOME_TOOL_RULES) },
      ...historyMessages(history),
      { role: 'user', content: `${timeLine()}\n\n${text}` },
    ];
    let acted = false;
    const run = async (call) => {
      try {
        const out = await home.callTool(call.name, call.args);
        if (!out.isError && !/GetLiveContext$/.test(call.name)) acted = true;
        return { text: out.text || (out.isError ? 'The tool failed.' : 'Done.') };
      } catch (err) {
        return { text: `The tool failed: ${err.message}` };
      }
    };
    const outcome = yield* withTools({ messages, tools: defs, run, signal, buffer: true });
    const said = outcome.text.trim();
    if (isCommand && !acted) {
      // A spoken "done" with no tool call behind it would be a lie.
      yield { type: 'text_delta', text: replies.say('failed', { failed: 'That' }) || 'That did not work.' };
    } else if (said) {
      yield { type: 'text_delta', text: said };
    } else {
      yield { type: 'text_delta', text: renderAssist(result, replies) };
    }
  }

  async function* weatherTier({ text, history, signal }) {
    let data;
    try {
      data = await home.weather();
    } catch (err) {
      log({ tier: 'weather', note: `weather failed: ${err.code || err.message}` });
      yield { type: 'text_delta', text: replies.say('weather_unreachable') || 'I could not get the weather just now.' };
      return;
    }
    const messages = [
      { role: 'system', content: systemFor('Answer weather questions from the data you are given, and nothing else. Say temperatures as whole numbers with the word degrees.') },
      ...historyMessages(history),
      { role: 'user', content: `${timeLine()}\n\nWeather at home:\n${JSON.stringify(data)}\n\nQuestion: ${text}` },
    ];
    yield* answer({ messages, signal, maxTokens: 160 });
  }

  async function* factsTier({ text, history, signal, allowWeb }) {
    let found = null;
    let searchNote = '';
    if (allowWeb && search.enabled) {
      try {
        found = await search.search(text, { recent: /\b(latest|news|today|tonight|currently|current|this week)\b/i.test(text) });
      } catch (err) {
        log({ tier: 'facts', note: `search failed: ${err.code || err.message}` });
        searchNote = 'Web search failed just now, so you only have what you already know. If the answer may have changed, say you could not check.';
      }
    } else if (allowWeb) {
      searchNote = 'Web search is not set up. If the answer may have changed, say you could not check.';
    } else {
      searchNote = 'This is a private conversation, so there is no web search. If the answer may have changed, say you could not check.';
    }
    const user = found
      ? `${timeLine()}\n\nSearch results:\n${formatResults(found)}\n\nQuestion: ${text}\n\nAnswer from these results. If they do not answer the question, say so plainly.`
      : `${timeLine()}\n\nQuestion: ${text}`;
    const messages = [
      { role: 'system', content: systemFor(searchNote) },
      ...historyMessages(history),
      { role: 'user', content: user },
    ];
    yield* answer({ messages, signal, maxTokens: 220 });
  }

  async function* chatTier({ text, history, signal, allowWeb }) {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'hand_off',
          description: 'Pass the request to the full assistant, which has memory, notes, reminders, timers, the phone and files.',
          parameters: { type: 'object', properties: { reason: { type: 'string' } } },
        },
      },
    ];
    if (allowWeb && search.enabled) {
      tools.unshift({
        type: 'function',
        function: {
          name: 'web_search',
          description: 'Search the web for current facts. Returns a few short results.',
          parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        },
      });
    }
    const messages = [
      { role: 'system', content: systemFor(CHAT_TOOL_RULES) },
      ...historyMessages(history),
      { role: 'user', content: `${timeLine()}\n\n${text}` },
    ];
    const run = async (call) => {
      if (call.name === 'hand_off') return { handoff: true, reason: String(call.args?.reason || 'model asked') };
      if (call.name === 'web_search') {
        try {
          return { text: formatResults(await search.search(String(call.args?.query || text))) };
        } catch (err) {
          return { text: `Search failed: ${err.message}` };
        }
      }
      return { text: `${call.name} is not available.` };
    };
    const outcome = yield* withTools({ messages, tools, run, signal });
    if (outcome.handoff) yield { type: 'handoff', reason: outcome.reason || 'model asked' };
  }

  /**
   * Starts one spoken turn. Returns { events, cancel } like an engine runner. `events` ends with `done`, or with
   * `handoff` first when the full agent should take the turn instead.
   */
  function start({ text, history = [], allowWeb = true }) {
    const ctrl = new AbortController();
    const t0 = Date.now();
    const verdict = classifyTier(text);

    async function* events() {
      let spoke = '';
      let handedOff = false;
      let failure = null;
      try {
        const args = { text, history, allowWeb, signal: ctrl.signal, reason: verdict.reason };
        let inner;
        switch (verdict.tier) {
          case 'time': inner = timeTier(text); break;
          case 'home': inner = homeTier(args); break;
          case 'weather': inner = weatherTier(args); break;
          case 'facts': inner = factsTier(args); break;
          case 'chat': inner = chatTier(args); break;
          default: inner = null;
        }
        if (!inner) {
          handedOff = true;
          yield { type: 'handoff', reason: verdict.reason };
        } else {
          for await (const ev of inner) {
            if (ev.type === 'handoff') { handedOff = true; yield ev; break; }
            if (ev.type === 'text_delta') spoke += ev.text;
            yield ev;
          }
        }
      } catch (err) {
        failure = ctrl.signal.aborted ? 'cancelled' : err.message || String(err);
        if (!ctrl.signal.aborted) yield { type: 'error', message: failure };
      } finally {
        log({ tier: verdict.tier, reason: verdict.reason, ms: Date.now() - t0, handoff: handedOff, error: failure, chars: spoke.length });
      }
      if (!handedOff && !failure) yield { type: 'done', text: spoke };
    }

    return { events: events(), cancel: () => ctrl.abort(), tier: verdict.tier, reason: verdict.reason };
  }

  return { enabled, start, classify: classifyTier, home, search };
}
