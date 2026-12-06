import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideCard, createCardGate, createRoutingLog, DELEGATION_NOTE, LOCAL_MODEL } from '../core/chat/card-gate.mjs';
import { defaultConfig } from '../core/engines/engine-roles.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { route, classify, gruntLabel, cloudFlag, LOCAL, CLAUDE, CODEX } from '../core/engines/router.mjs';
import { OpenCodeRunner } from '../core/engines/runners/opencode.mjs';

// ---- synthetic fixtures: a fake Board (projects, cards, start/update calls recorded) and a fake broker probe
const PROJECT = { id: 'p1', name: 'Synthetic', defaultAgent: 'claude' };
const CARDS = {
  grunt: { id: 'aaaaaaaa-0001', title: 'Add unit test scaffolding for parseVram', agentType: 'claude' },
  judgment: { id: 'bbbbbbbb-0002', title: 'Debug why the deploy fails intermittently', agentType: 'claude' },
  plain: { id: 'cccccccc-0003', title: 'Make the home page nicer', agentType: 'claude' },
  picked: { id: 'dddddddd-0004', title: 'Add unit test scaffolding for gpu.mjs', agentType: 'codex' }, // The user chose Codex on the card
  flagged: { id: 'eeeeeeee-0005', title: '[cloud] Add boilerplate tests for the importer', agentType: 'claude' },
  local: { id: 'ffffffff-0006', title: 'Debug the race condition in the queue', agentType: 'opencode' },
};
function fixture({ brokerUp = true, updateFails = false } = {}) {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), 'card-gate-'));
  const board = async (name, args) => {
    calls.push([name, args]);
    if (name === 'board_projects') return JSON.stringify([PROJECT]);
    if (name === 'board_list_cards') return JSON.stringify(Object.values(CARDS).map((c) => ({ ...c })));
    if (name === 'board_update_card') { if (updateFails) throw new Error('boom'); return '{}'; }
    if (name === 'board_start_card') return JSON.stringify({ id: args.card, status: 'started' });
    throw new Error(`unexpected ${name}`);
  };
  const log = createRoutingLog(join(dir, 'routing.jsonl'));
  const gate = createCardGate({ board, probeBroker: async () => brokerUp, log, roles: () => defaultConfig() }); // the built-in table: never the user's saved settings (since 2026-11-17 the gate reads those by default)
  const started = () => calls.filter(([n]) => n === 'board_start_card');
  const agentSet = () => calls.filter(([n]) => n === 'board_update_card').map(([, a]) => a.agentType);
  return { gate, log, calls, started, agentSet, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('grunt card goes to the orchestrator (claude), never the local model; the decision is a card event and the owner is told it may use ask-local', async () => {
  const f = fixture();
  const r = await f.gate.start({ card: CARDS.grunt.id });
  assert.equal(r.refused, false); assert.equal(r.runner, 'claude');
  assert.deepEqual(f.agentSet(), []); // already on claude: nothing to switch
  assert.equal(f.started().length, 1);
  const line = 'orchestrator → claude/default (job: test scaffolding; the local model helps and owns no cards, so orchestrator owns this card and may delegate)';
  assert.ok(r.text.startsWith(line)); assert.ok(r.text.includes(DELEGATION_NOTE)); assert.ok(!r.text.includes(LOCAL_MODEL));
  const events = JSON.parse(await f.gate.events({ card: CARDS.grunt.id }, '[{"type":"agent.started"}]'));
  assert.equal(events[0].type, 'agent.started');
  assert.equal(events.at(-1).message, line); assert.equal(events.at(-1).runner, 'claude'); assert.equal(events.at(-1).role, 'orchestrator');
  f.done();
});

test('the delegation note names ask-local, requires verifying its output, and invents no other route', () => {
  assert.match(DELEGATION_NOTE, /ask-local/); assert.match(DELEGATION_NOTE, /must verify its output/); assert.match(DELEGATION_NOTE, /untrusted/); assert.match(DELEGATION_NOTE, /do not look for another route/);
});

test('a saved table that still gives the local model jobs does not move a card onto it, and a card the user marked #student needs an explicit private run', async () => {
  const cfg = JSON.parse(JSON.stringify(defaultConfig()));
  Object.assign(cfg.roles.find((r) => r.name === 'local helper'), { name: 'coder', jobs: ['boilerplate', 'test scaffolding', 'renames'] });
  const dir = mkdtempSync(join(tmpdir(), 'card-gate-')), calls = [];
  const board = async (name, args) => {
    calls.push([name, args]);
    if (name === 'board_projects') return JSON.stringify([PROJECT]);
    if (name === 'board_list_cards') return JSON.stringify([...Object.values(CARDS), { id: 'stud0001-0007', title: 'Summarize the submissions #student', agentType: 'claude' }]);
    return '{}';
  };
  const gate = createCardGate({ board, probeBroker: async () => true, log: createRoutingLog(join(dir, 'r.jsonl')), roles: () => cfg });
  const r = await gate.start({ card: CARDS.grunt.id });
  assert.equal(r.runner, 'claude'); assert.match(r.text, /\(the coder role runs on it\)/);
  assert.equal(calls.filter(([n, a]) => n === 'board_update_card' && a.agentType === 'opencode').length, 0);
  const s = await gate.start({ card: 'stud0001' });
  assert.equal(s.refused, true); assert.match(s.text, /explicit private run/);
  assert.equal((await gate.start({ card: 'stud0001', privateRun: true })).runner, 'opencode');
  rmSync(dir, { recursive: true, force: true });
});

test('judgment card stays on its cloud agent, with the reason; the agent is not touched', async () => {
  const f = fixture();
  const r = await f.gate.start({ card: CARDS.judgment.id });
  assert.equal(r.runner, 'claude'); assert.match(r.text, /default card → claude\/default \(no role takes this work \(it looks hard: debug/);
  assert.deepEqual(f.agentSet(), []); assert.equal(f.started().length, 1);
  const plain = await f.gate.start({ card: CARDS.plain.id }); // not recognisably any role's work: the card default (its own agent), never guessed local
  assert.equal(plain.runner, 'claude'); assert.match(plain.text, /default card → claude\/default \(no role takes this work\)/);
  f.done();
});

test('a paginated project list is traversed without treating its marker as a card', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'card-gate-pages-'));
  const calls = [];
  const target = { id: 'target00-0001', title: 'Show objective task trees', agentType: 'claude' };
  const board = async (name, args) => {
    calls.push([name, args]);
    if (name === 'board_projects') return JSON.stringify([PROJECT, { id: 'p2', name: 'Neon', defaultAgent: 'claude' }]);
    if (name === 'board_list_cards' && args.project === 'p1' && !args.offset) return JSON.stringify([{ id: 'other00-0001', title: 'Other' }, { more: true, nextOffset: 1 }]);
    if (name === 'board_list_cards' && args.project === 'p1' && args.offset === 1) return JSON.stringify([{ id: 'other00-0002', title: 'Other too' }]);
    if (name === 'board_list_cards' && args.project === 'p2') return JSON.stringify([target]);
    if (name === 'board_start_card') return JSON.stringify({ id: args.card, status: 'started' });
    throw new Error(`unexpected ${name}`);
  };
  const gate = createCardGate({ board, probeBroker: async () => true, log: createRoutingLog(join(dir, 'routing.jsonl')), roles: () => defaultConfig() });
  try {
    const result = await gate.start({ card: 'target00' });
    assert.equal(result.refused, false);
    assert.ok(calls.some(([name, args]) => name === 'board_list_cards' && args.project === 'p1' && args.offset === 1));
    assert.ok(calls.some(([name, args]) => name === 'board_start_card' && args.card === target.id));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a card id prefix finds the card; an unknown card is refused, not guessed', async () => {
  const f = fixture();
  assert.equal((await f.gate.start({ card: 'aaaaaaaa' })).runner, 'claude');
  const none = await f.gate.start({ card: 'zzzzzzzz' });
  assert.equal(none.refused, true); assert.match(none.text, /could not find card/);
  assert.equal(f.started().length, 1);
  f.done();
});

test('overrides win: agent on the call, agent picked on the card, and the cloud flag (call or card text)', async () => {
  const f = fixture();
  const a = await f.gate.start({ card: CARDS.grunt.id, agent: 'codex' }); // grunt text, but the user named codex
  assert.equal(a.runner, 'codex'); assert.match(a.text, /explicit pick: codex/);
  const b = await f.gate.start({ card: CARDS.picked.id }); // card carries codex, which differs from the project default
  assert.equal(b.runner, 'codex'); assert.match(b.text, /agent picked on the card: codex/);
  const c = await f.gate.start({ card: CARDS.grunt.id, cloud: true });
  assert.equal(c.runner, 'claude'); assert.match(c.text, /cloud flag/);
  const d = await f.gate.start({ card: CARDS.flagged.id }); // [cloud] in the title
  assert.equal(d.runner, 'claude'); assert.match(d.text, /cloud flag/);
  assert.ok(!f.agentSet().includes('opencode'));
  // an explicit local model pick wins over a judgment-looking card
  const e = await f.gate.start({ card: CARDS.judgment.id, agent: 'opencode' });
  assert.equal(e.runner, 'opencode'); assert.match(e.text, /explicit pick: local model/);
  f.done();
});

test('broker down: visible refusal on the card, nothing started, no cloud fallback', async () => {
  const f = fixture({ brokerUp: false });
  const r = await f.gate.start({ card: CARDS.grunt.id, agent: 'opencode' }); // an explicit pick of the local model
  assert.equal(r.refused, true); assert.match(r.text, /local model broker is unreachable/); assert.match(r.text, /not sent to a cloud agent/);
  assert.equal(f.started().length, 0); assert.deepEqual(f.agentSet(), []);
  const events = JSON.parse(await f.gate.events({ card: CARDS.grunt.id }, '[]'));
  assert.equal(events.length, 1); assert.equal(events[0].refused, true); assert.match(events[0].message, /refused: the local model broker is unreachable/);
  // a card already set to opencode is refused the same way, never silently re-routed
  assert.equal((await f.gate.start({ card: CARDS.local.id })).refused, true);
  assert.equal(f.started().length, 0);
  // grunt, judgment and cloud-flagged cards do not need the broker, so they still start
  assert.equal((await f.gate.start({ card: CARDS.grunt.id })).refused, false);
  assert.equal((await f.gate.start({ card: CARDS.judgment.id })).refused, false);
  assert.equal((await f.gate.start({ card: CARDS.grunt.id, cloud: true })).refused, false);
  f.done();
});

test('if the card cannot be switched to the chosen agent it is not started', async () => {
  const f = fixture({ updateFails: true });
  const r = await f.gate.start({ card: CARDS.grunt.id, agent: 'codex' });
  assert.equal(r.refused, true); assert.match(r.text, /could not set the card's agent to codex/);
  assert.equal(f.started().length, 0);
  f.done();
});

test('decideCard is pure: default-agent-less projects and bad agents', () => {
  assert.equal(decideCard({ card: { title: 'rename the helper functions', agentType: 'claude' }, project: {} }).runner, 'claude');
  assert.equal(decideCard({ card: { title: 'x', agentType: 'claude' }, agent: 'gpt' }).refuse, true);
  const hard = decideCard({ card: { title: 'draft', description: 'security review of the auth flow', agentType: 'codex' }, project: { defaultAgent: 'codex' } });
  assert.equal(hard.kind, 'default'); assert.equal(hard.runner, 'codex'); assert.match(hard.reason, /no role takes this work \(it looks hard/);
});

test('through the gateway: board_start_card is gated, takes agent/cloud, and board_card_events shows the decision', async () => {
  const f = fixture();
  const upstream = { url: 'x', tools: [{ name: 'board_start_card', description: 'Start', inputSchema: { type: 'object', properties: { card: { type: 'string' } } } }, { name: 'board_card_events', description: 'Events', inputSchema: { type: 'object', properties: { card: { type: 'string' } } } }] };
  const g = createGateway({ devices: { known: () => [] }, ha: null, asks: null, home: '/home/x', upstreams: { board: upstream }, boardInChats: true, cardGate: f.gate });
  const props = g.list().find((t) => t.name === 'board_start_card').inputSchema.properties;
  assert.ok(props.agent && props.cloud);
  const caller = { user: 'owner', class: 'cloud' };
  const out = await g.call('board_start_card', { card: CARDS.grunt.id }, caller);
  assert.match(out.text, /orchestrator → claude\/default \(job: /); assert.ok(props.private, 'a private run can be asked for');
  assert.equal(f.started().length, 1);
  await assert.rejects(() => g.call('board_start_card', { card: CARDS.judgment.id, agent: 'nope' }, caller), /unknown agent/);
  f.done();
});

test('through the gateway with the broker down: the tool errors visibly and no card is started', async () => {
  const f = fixture({ brokerUp: false });
  const upstream = { url: 'x', tools: [{ name: 'board_start_card', description: 'Start', inputSchema: { type: 'object', properties: {} } }] };
  const g = createGateway({ devices: { known: () => [] }, ha: null, asks: null, home: '/home/x', upstreams: { board: upstream }, boardInChats: true, cardGate: f.gate });
  await assert.rejects(() => g.call('board_start_card', { card: CARDS.grunt.id, agent: 'opencode' }, { user: 'owner', class: 'cloud' }), /local model broker is unreachable/);
  assert.equal(f.started().length, 0);
  f.done();
});

// ---- chat/runner selection (router.mjs)
const idle = { paused: false, lanes: [{ id: '27b', running: [], waiting: 0 }] };
const chat = (o = {}) => ({ text: 'write unit tests for gpu.mjs', usage: {}, queue: idle, available: {}, ...o });

test('chat: grunt no longer goes to the local model by keyword (it is a helper), judgment goes cloud', () => {
  const g = route(chat());
  assert.ok([CLAUDE, CODEX].includes(g.runner)); assert.match(g.reason, /^default chat → (claude|codex)\/default \(no role takes this work/);
  const j = route(chat({ text: 'debug why the websocket drops' }));
  assert.ok([CLAUDE, CODEX].includes(j.runner));
  assert.equal(classify('first-pass review of this diff'), 'grunt'); assert.equal(gruntLabel('first-pass review of this diff'), 'first-pass review');
});

test('chat: an explicit engine pick and the cloud flag both beat the grunt rule', () => {
  assert.equal(route(chat({ want: CODEX })).runner, CODEX);
  const c = route(chat({ text: '/cloud write unit tests for gpu.mjs' }));
  assert.ok([CLAUDE, CODEX].includes(c.runner)); assert.match(c.reason, /asked for the cloud/);
  assert.equal(cloudFlag('please use claude for this'), true); assert.equal(cloudFlag('the cloudy sky'), false);
  assert.ok([CLAUDE, CODEX].includes(route(chat({ text: 'write unit tests [cloud]', brokerUp: false })).runner)); // flag also lets it through when the broker is down
});

test('chat: broker down gives a visible refusal and no cloud run; unknown broker state is not a refusal', () => {
  const stu = '#student summarize the submissions for the rubric'; // the local model is reached by itself only for student data
  const r = route(chat({ text: stu, brokerUp: false }));
  assert.equal(r.runner, undefined); assert.equal(r.refused, true); assert.match(r.error, /unreachable/); assert.match(r.error, /no cloud engine was used/);
  assert.match(route(chat({ text: stu, available: { [LOCAL]: false } })).error, /not available/);
  assert.equal(route(chat({ text: stu, brokerUp: null })).runner, LOCAL);
  assert.ok([CLAUDE, CODEX].includes(route(chat({ brokerUp: false })).runner), 'grunt no longer depends on the broker');
  // judgment work is unaffected by the broker
  assert.ok(route(chat({ text: 'debug why the websocket drops', brokerUp: false })).runner);
});

// ---- the runner the gate picks really is OpenCode on local/deep
test('the local runner defaults to local/deep and is local class', () => {
  const r = new OpenCodeRunner();
  assert.equal(r.model, LOCAL_MODEL); assert.equal(r.klass, 'local');
});
