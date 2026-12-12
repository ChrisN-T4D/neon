import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyTier } from '../src/voice/tiers.mjs';
import { createReplies, verbFor } from '../src/voice/replies.mjs';
import { interpretAssist, renderAssist, actionFromSpeech } from '../src/voice/home.mjs';
import { createQuickLane } from '../src/voice/quick-lane.mjs';
import { createNeonApp } from '../src/server.mjs';

const FAKE_OPENCODE = fileURLToPath(new URL('./fixtures/fake-opencode.mjs', import.meta.url));
const DEFAULT_REPLIES = fileURLToPath(new URL('../config/home-replies.default.json', import.meta.url));

// ---------- which lane a sentence takes ----------

test('code picks the lane for each kind of spoken sentence', () => {
  const cases = {
    time: ['what time is it', "what's the date today", 'what day is it'],
    home: ['turn on the kitchen lights', 'turn off the lights', 'lock the front door', 'is the garage door open',
      'set the thermostat to 70', 'pause the music', 'what is the temperature in the kitchen', 'dim the living room lights to 30 percent'],
    weather: ["what's the weather", 'will it rain tomorrow', 'how cold is it outside'],
    facts: ['who won the game last night', 'what is the capital of France', "what's the latest news", 'how many ounces in a cup'],
    chat: ['hello', 'thanks', 'tell me a joke', 'what do you think about pizza', 'what is 15 times 12'],
    agent: ['remind me to call mom at 5', 'set a timer for ten minutes', "what's on my calendar", 'write a summary of my notes', ''],
  };
  for (const [tier, sentences] of Object.entries(cases)) {
    for (const s of sentences) assert.equal(classifyTier(s).tier, tier, `"${s}" should be ${tier}`);
  }
  assert.equal(classifyTier('please '.repeat(30)).tier, 'agent', 'a long request is not a quick one');
});

// ---------- the editable canned lines ----------

function withReplyFiles(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-replies-'));
  try { return run(path.join(dir, 'override.json')); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('canned lines fill in names, rotate, and an edited file wins without a restart', () => {
  withReplyFiles((overrideFile) => {
    let n = 0;
    const replies = createReplies({ defaultFile: DEFAULT_REPLIES, overrideFile, rand: () => (n++ % 3) / 3 });
    const first = replies.say('on', { name: 'the kitchen lights', is: 'are' });
    const second = replies.say('on', { name: 'the kitchen lights', is: 'are' });
    assert.match(first, /kitchen lights/);
    assert.notEqual(first, second, 'the same line is not said twice in a row');
    assert.ok(!/[{}]/.test(first + second), 'every placeholder is filled');

    fs.writeFileSync(overrideFile, JSON.stringify({ on: ['Lights up, {name}.'] }));
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(overrideFile, future, future);
    assert.equal(replies.say('on', { name: 'porch' }), 'Lights up, porch.');
    assert.ok(replies.say('off', { name: 'porch', is: 'is' }), 'lines not overridden still come from the default file');
    assert.equal(replies.say('no_such_key'), '');
  });
});

test('"is" or "are" follows the name', () => {
  assert.equal(verbFor('the garage door'), 'is');
  assert.equal(verbFor('kitchen lights'), 'are');
  assert.equal(verbFor('the porch light and the fan'), 'are');
  assert.equal(verbFor('3 things'), 'are');
  assert.equal(verbFor('the living room fan'), 'is');
  assert.equal(verbFor('the glass'), 'is');
});

// ---------- reading Home Assistant's answers ----------

const assistJson = (response_type, speech, data = {}) => ({ response: { response_type, speech: { plain: { speech } }, data } });

test('an Assist answer becomes Neon\'s own words, and a failure is never reported as done', () => {
  const replies = createReplies({ defaultFile: DEFAULT_REPLIES, overrideFile: '/nonexistent/x.json', rand: () => 0 });

  const on = interpretAssist(assistJson('action_done', 'Turned on the lights', { success: [{ name: 'Kitchen lights', type: 'entity' }], failed: [] }));
  assert.equal(on.kind, 'action');
  assert.equal(renderAssist(on, replies), 'Kitchen lights are on.');

  const partial = interpretAssist(assistJson('action_done', 'Turned off the lights', {
    success: [{ name: 'Porch light' }], failed: [{ name: 'Garage light' }],
  }));
  assert.match(renderAssist(partial, replies), /Porch light is off\. Done, except Garage light did not answer\./);

  const allFailed = interpretAssist(assistJson('action_done', 'Turned on the lights', { success: [], failed: [{ name: 'Garage light' }] }));
  assert.match(renderAssist(allFailed, replies), /Garage light did not answer/);
  assert.ok(!/\bon\b/i.test(renderAssist(allFailed, replies)));

  const many = interpretAssist(assistJson('action_done', 'Turned off the lights', {
    success: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }], failed: [],
  }));
  assert.match(renderAssist(many, replies), /4 things/);

  // A bare "No" with no device behind it is not trusted; one that names the device is.
  assert.equal(interpretAssist(assistJson('query_answer', 'No', { success: [], failed: [] })).kind, 'unverified');
  assert.match(renderAssist(interpretAssist(assistJson('query_answer', 'No')), replies), /^Home Assistant says no, but .* not sure\.$/);
  const named = interpretAssist(assistJson('query_answer', 'No, closed', { success: [{ name: 'Dog door', type: 'entity' }], failed: [] }));
  assert.equal(named.kind, 'answer');
  assert.equal(renderAssist(named, replies), 'No, closed');
  assert.equal(interpretAssist(assistJson('error', 'Sorry, that could mean more than one thing. Please be more specific.', { code: 'no_intent_match' })).kind, 'ambiguous');
  assert.equal(interpretAssist(assistJson('error', "Sorry, I couldn't understand that", { code: 'no_valid_targets' })).kind, 'nomatch');
  assert.equal(interpretAssist(assistJson('error', 'Sorry, I am not aware of any device called that', { code: 'no_valid_targets' })).kind, 'not_found');
  assert.equal(interpretAssist({}).kind, 'error');

  assert.deepEqual(actionFromSpeech('Brightness set to 50%'), { key: 'set', value: '50%' });
  assert.equal(actionFromSpeech('Something unexpected'), null);
});

// ---------- the lane, with stand-ins for Home Assistant, the search, and the model ----------

const sse = (...chunks) => new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
const say = (...parts) => sse(...parts.map((content) => ({ choices: [{ delta: { content } }] })), { choices: [{ delta: {}, finish_reason: 'stop' }] });
const callTool = (name, args) => sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** A fetch that answers by URL, records each request, and takes the model's answers from a queue. */
function stand({ assist = null, modelAnswers = [], search = null, weather = null, tools = null, toolResult = null, assistDown = false } = {}) {
  const calls = [];
  const models = [...modelAnswers];
  const fetchFn = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (url.endsWith('/chat/completions')) {
      const next = models.shift();
      if (!next) throw new Error('the model was called more often than the test expected');
      return typeof next === 'function' ? next(body) : next;
    }
    if (url.includes('/api/conversation/process')) {
      if (assistDown) throw new Error('connect ECONNREFUSED');
      return json(assist);
    }
    if (url.includes('/api/states/')) return json(weather?.state || { state: 'sunny', attributes: { temperature: 60, temperature_unit: '°F' } });
    if (url.includes('get_forecasts')) return json({ service_response: { 'weather.home': { forecast: weather?.forecast || [{ datetime: '2026-12-12', condition: 'rainy', temperature: 50, templow: 40, precipitation: 0.4 }] } } });
    if (url.includes('/api/mcp/assist')) {
      const rpc = JSON.parse(init.body);
      if (rpc.method === 'tools/list') return json({ result: { tools: tools || [] } });
      return json({ result: toolResult || { content: [{ type: 'text', text: 'ok' }] } });
    }
    if (url.includes('/search')) {
      if (search === 'fail') throw new Error('search down');
      return json({ results: search || [{ title: 'Result one', content: 'The answer is 42.', url: 'https://example.com/1' }] });
    }
    throw new Error(`unexpected request ${url}`);
  };
  return { fetchFn, calls, modelCalls: () => calls.filter((c) => c.url.endsWith('/chat/completions')) };
}

function lane(fake, extra = {}) {
  const logs = [];
  const l = createQuickLane({
    localModel: { baseUrl: 'http://model.test/v1', model: 'strata' },
    voice: { searchUrl: 'http://search.test', ...(extra.voice || {}) },
    homeUrl: 'http://ha.test',
    getToken: () => 'test-token',
    getSoul: () => 'You are Neon.',
    replies: createReplies({ defaultFile: DEFAULT_REPLIES, overrideFile: '/nonexistent/x.json', rand: () => 0 }),
    fetchFn: fake.fetchFn,
    nowFn: () => new Date('2026-12-11T21:58:00Z'),
    tz: 'America/Chicago',
    log: (entry) => logs.push(entry),
  });
  return { lane: l, logs };
}

async function run(l, text, opts = {}) {
  const handle = l.start({ text, history: [], allowWeb: true, ...opts });
  const out = { text: '', handoff: null, error: null, done: false, events: [] };
  for await (const ev of handle.events) {
    out.events.push(ev);
    if (ev.type === 'text_delta') out.text += ev.text;
    else if (ev.type === 'handoff') out.handoff = ev.reason;
    else if (ev.type === 'error') out.error = ev.message;
    else if (ev.type === 'done') out.done = true;
  }
  return out;
}

test('the clock answers from the machine, with no model and no network', async () => {
  const fake = stand();
  const { lane: l } = lane(fake);
  const time = await run(l, 'what time is it');
  assert.equal(time.text, 'It is 3:58 PM.');
  const date = await run(l, "what's the date today");
  assert.equal(date.text, 'Today is Friday, December 11.');
  assert.equal(fake.calls.length, 0);
  assert.ok(time.done && date.done);
});

test('a home command goes to Home Assistant and is answered in Neon\'s canned words, with no model', async () => {
  const fake = stand({ assist: assistJson('action_done', 'Turned on the lights', { success: [{ name: 'Kitchen lights' }], failed: [] }) });
  const { lane: l, logs } = lane(fake);
  const out = await run(l, 'turn on the kitchen lights');
  assert.equal(out.text, 'Kitchen lights are on.');
  assert.equal(fake.modelCalls().length, 0);
  assert.deepEqual(fake.calls.map((c) => c.body?.text).filter(Boolean), ['turn on the kitchen lights']);
  assert.equal(logs[0].tier, 'home');
  assert.equal(logs[0].handoff, false);
});

test('when Home Assistant cannot be reached the answer says so and never claims success', async () => {
  const { lane: l } = lane(stand({ assistDown: true }));
  const out = await run(l, 'turn on the kitchen lights');
  assert.match(out.text, /Home Assistant did not answer|could not reach the house/);
  assert.ok(!/\bis on\b|\bare on\b|Turned on/.test(out.text));
});

test('a sentence Assist cannot match gets the model with the house tools, and a command still needs a tool to have worked', async () => {
  const noMatch = assistJson('error', "Sorry, I couldn't understand that", { code: 'no_valid_targets' });
  const tools = [{ name: 'intent__HassTurnOn', description: 'x', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } }, { name: 'danger__DeleteEverything', inputSchema: { type: 'object' } }];

  // The model uses a tool, then words the result.
  let fake = stand({ assist: noMatch, tools, modelAnswers: [callTool('intent__HassTurnOn', { name: 'porch light' }), say('Porch light is on.')] });
  let l = lane(fake).lane;
  let out = await run(l, 'switch the porch light on please');
  assert.equal(out.text, 'Porch light is on.');
  const sentTools = fake.modelCalls()[0].body.tools.map((t) => t.function.name);
  assert.ok(sentTools.includes('intent__HassTurnOn'));
  assert.ok(!sentTools.includes('danger__DeleteEverything'), 'only allowed tools reach the model');
  assert.equal(fake.modelCalls()[0].body.chat_template_kwargs.enable_thinking, false);

  // The model claims success without calling anything: the answer is the canned failure instead.
  fake = stand({ assist: noMatch, tools, modelAnswers: [say('Done, the porch light is on.')] });
  l = lane(fake).lane;
  out = await run(l, 'switch the porch light on please');
  assert.ok(!/porch light is on/i.test(out.text), `must not repeat an unperformed action, got: ${out.text}`);
  assert.match(out.text, /did not work|did not answer/);
});

test('a hollow Yes/No from Assist is spoken with a caveat, quickly, with no model call', async () => {
  const hollow = assistJson('query_answer', 'No', { success: [], failed: [] });
  const tools = [{ name: 'homeassistant__GetLiveContext', description: 'state', inputSchema: { type: 'object' } }];
  const fake = stand({ assist: hollow, tools });
  const out = await run(lane(fake).lane, 'is the front door locked');
  assert.match(out.text, /Home Assistant says no, but it did not match a particular device, so I am not sure/);
  assert.equal(fake.modelCalls().length, 0);
});

test('weather is read from Home Assistant and worded by one short model call', async () => {
  const fake = stand({ modelAnswers: [say('Sixty degrees and sunny. ', 'Rain tomorrow.')] });
  const { lane: l } = lane(fake);
  const out = await run(l, "what's the weather");
  assert.equal(out.text, 'Sixty degrees and sunny. Rain tomorrow.');
  const prompt = JSON.stringify(fake.modelCalls()[0].body.messages);
  assert.match(prompt, /rainy/);
  assert.equal(fake.modelCalls().length, 1);
});

test('a question about the world searches first, then answers from the results', async () => {
  const fake = stand({ modelAnswers: [say('It is forty two.')] });
  const { lane: l } = lane(fake);
  const out = await run(l, 'what is the answer to everything these days');
  assert.equal(out.text, 'It is forty two.');
  assert.ok(fake.calls.some((c) => c.url.includes('/search')), 'the search ran');
  assert.match(JSON.stringify(fake.modelCalls()[0].body.messages), /The answer is 42/);
});

test('a private turn never searches the web and the model is told why', async () => {
  const fake = stand({ modelAnswers: [say('I think it is forty two.')] });
  const { lane: l } = lane(fake);
  await run(l, 'who is the president', { allowWeb: false });
  assert.ok(!fake.calls.some((c) => c.url.includes('/search')));
  assert.match(JSON.stringify(fake.modelCalls()[0].body.messages), /private conversation/i);
});

test('a search that fails still gets an honest answer', async () => {
  const fake = stand({ search: 'fail', modelAnswers: [say('I could not check.')] });
  const { lane: l } = lane(fake);
  const out = await run(l, 'who is the president');
  assert.equal(out.text, 'I could not check.');
  assert.match(JSON.stringify(fake.modelCalls()[0].body.messages), /search failed/i);
});

test('chat can search, and can pass the request on to the full assistant', async () => {
  let fake = stand({ modelAnswers: [callTool('web_search', { query: 'quick fact' }), say('Here is the fact.')] });
  let l = lane(fake).lane;
  let out = await run(l, 'tell me what you know about quick facts please');
  assert.equal(out.text, 'Here is the fact.');
  assert.ok(fake.calls.some((c) => c.url.includes('/search')));

  fake = stand({ modelAnswers: [callTool('hand_off', { reason: 'needs memory' })] });
  l = lane(fake).lane;
  out = await run(l, 'hello there');
  assert.equal(out.handoff, 'needs memory');
  assert.equal(out.text, '');
  assert.ok(!out.done, 'a handed-off turn does not report itself finished');
});

test('requests that need tools go straight to the agent without touching the model', async () => {
  const fake = stand();
  const { lane: l, logs } = lane(fake);
  const out = await run(l, 'remind me to call mom at five');
  assert.ok(out.handoff);
  assert.equal(fake.calls.length, 0);
  assert.equal(logs[0].handoff, true);
});

test('a model that is down ends the turn with an error instead of silence', async () => {
  const fake = stand({ modelAnswers: [new Response('boom', { status: 500 })] });
  const { lane: l } = lane(fake);
  const out = await run(l, "what's the weather");
  assert.ok(out.error);
  assert.equal(out.text, '');
});

// ---------- the session: lane first, agent when the lane steps aside ----------

async function withApp(quickLane, run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-quick-test-'));
  const configDir = path.join(tmp, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(configDir, name), JSON.stringify(value));
  write('neon.json', {
    port: 0,
    host: '127.0.0.1',
    owner: { user: 'owner', name: 'Owner' },
    localModel: { label: 'Local Model', baseUrl: 'http://127.0.0.1:9/v1', model: 'local-default' },
    defaults: { frontierPreference: ['claude'], localEngine: 'opencode' },
    auth: { enabled: false },
  });
  write('engines.json', {
    engines: {
      claude: { id: 'claude', label: 'Claude Code', driver: 'claude', bin: '/bin/true', tier: 'frontier', enabled: true },
      opencode: { id: 'opencode', label: 'OpenCode (Local)', driver: 'opencode', bin: FAKE_OPENCODE, tier: 'local', enabled: true, model: 'local/default' },
    },
  });
  write('projects.json', { projects: [] });
  write('mcps.json', { servers: {}, pages: {} });
  const app = createNeonApp({ configDir, dataDir: path.join(tmp, 'data'), port: 0, host: '127.0.0.1', oidc: null });
  app.sessionHub.quickLane = quickLane;
  try {
    await run(app.sessionHub.get('main'));
  } finally {
    app.sessionHub.get('main').cancelActive();
    await app.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** A lane that plays back scripted events and records what it was asked. */
function scriptedLane(scripts) {
  const asked = [];
  return {
    asked,
    enabled: true,
    start(args) {
      asked.push(args);
      const script = scripts.shift() || [];
      async function* events() { for (const ev of script) yield ev; }
      return { events: events(), cancel() {}, tier: 'test', reason: 'test' };
    },
  };
}

const voiceTurn = (session, text, onEvent) => session.send(text, { pageOverride: 'voice', mode: 'direct_action', onEvent });

test('a spoken question the lane answers never starts the agent, and the agent catches up on it later', async () => {
  const fake = scriptedLane([[{ type: 'text_delta', text: 'It is ' }, { type: 'text_delta', text: '3:58 PM.' }, { type: 'done', text: 'It is 3:58 PM.' }]]);
  await withApp(fake, async (session) => {
    const seen = [];
    const result = await voiceTurn(session, 'what time is it', (ev) => seen.push(ev));
    assert.equal(result.assistantEvent.text, 'It is 3:58 PM.');
    assert.equal(result.assistantEvent.lane, 'quick');
    assert.deepEqual(seen.map((e) => e.type), ['run_start', 'text', 'text', 'done']);
    assert.equal(seen[0].lane, 'quick');
    assert.deepEqual(session.state.seg.threads, {}, 'no agent thread was started');
    assert.equal(session.state.seg.turns, 0);
    assert.equal(session.state.seg.seen.opencode, undefined, 'the agent has not seen this turn, so it catches up later');
    assert.equal(session.activeRun, null);
  });
});

test('a handoff from the lane re-runs the same question on the agent', async () => {
  const fake = scriptedLane([[{ type: 'handoff', reason: 'needs memory' }]]);
  await withApp(fake, async (session) => {
    const seen = [];
    const result = await voiceTurn(session, 'what time is it', (ev) => seen.push(ev));
    const starts = seen.filter((e) => e.type === 'run_start');
    assert.equal(starts.length, 2);
    assert.equal(starts[0].lane, 'quick');
    assert.equal(starts[1].reason, 'voice_handoff');
    assert.equal(starts[1].lane, undefined);
    assert.equal(result.assistantEvent.text, 'answer');
    assert.equal(result.assistantEvent.lane, undefined);
    assert.equal(fake.asked.length, 1, 'the lane is not asked twice');
    assert.equal(seen.filter((e) => e.type === 'done').length, 1);
    assert.ok(session.state.seg.threads.opencode, 'the agent turn is recorded as the engine thread');
  });
});

test('a lane that fails before saying anything falls back to the agent', async () => {
  const fake = scriptedLane([[{ type: 'error', message: 'The local model answered 500' }]]);
  await withApp(fake, async (session) => {
    const result = await voiceTurn(session, 'what is the weather like', () => {});
    assert.equal(result.assistantEvent.text, 'answer');
    assert.equal(result.assistantEvent.error, null);
  });
});

test('a lane that fails after speaking keeps what was said', async () => {
  const fake = scriptedLane([[{ type: 'text_delta', text: 'Partial answer.' }, { type: 'error', message: 'cut off' }]]);
  await withApp(fake, async (session) => {
    const result = await voiceTurn(session, 'what is the weather like', () => {});
    assert.equal(result.assistantEvent.text, 'Partial answer.');
    assert.equal(fake.asked.length, 1);
  });
});

test('private turns give the lane no web search, and only non-private history when search is allowed', async () => {
  const fake = scriptedLane([
    [{ type: 'text_delta', text: 'First.' }, { type: 'done' }],
    [{ type: 'text_delta', text: 'Second.' }, { type: 'done' }],
    [{ type: 'text_delta', text: 'Third.' }, { type: 'done' }],
  ]);
  await withApp(fake, async (session) => {
    await voiceTurn(session, 'first open question', () => {});
    assert.equal(fake.asked[0].allowWeb, true);

    session.setPreferences({ localOnly: true });
    await voiceTurn(session, 'a private question', () => {});
    assert.equal(fake.asked[1].allowWeb, false);
    assert.ok(fake.asked[1].history.some((h) => h.text === 'first open question'), 'a private turn may see earlier turns');

    session.setPreferences({ localOnly: false });
    await voiceTurn(session, 'another open question', () => {});
    assert.equal(fake.asked[2].allowWeb, true);
    const texts = fake.asked[2].history.map((h) => h.text);
    assert.ok(texts.includes('first open question'));
    assert.ok(!texts.includes('a private question'), 'private turns stay out of a lane that may search the web');
    assert.ok(!texts.includes('Second.'));
  });
});

test('chat and text turns never use the lane', async () => {
  const fake = scriptedLane([]);
  await withApp(fake, async (session) => {
    const result = await session.send('what time is it', { mode: 'plan_first' });
    assert.equal(result.assistantEvent.text, 'answer');
    assert.equal(fake.asked.length, 0);
  });
});
