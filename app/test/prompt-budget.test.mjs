import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatManager } from '../core/chat/manager.mjs';
import { PROMPT_BUDGETS as B, boundedSection, boundCatchUp, promptMeasurements } from '../core/chat/prompt-budget.mjs';

const words = (n, seed) => Array.from({ length: n }, (_, i) => `w${(i * 7 + seed) % 97}`).join(' ');

test('boundedSection leaves short text alone and marks what it cuts', () => {
  assert.equal(boundedSection('short', 100, 'brief'), 'short');
  const out = boundedSection('x'.repeat(5000), 300, 'brief');
  assert.ok(out.length <= 300); assert.match(out, /brief cut: \d+ characters omitted/);
});

test('boundCatchUp: a short history passes through untouched, with no marker', () => {
  const r = boundCatchUp([{ who: 'The user', text: 'hello' }, { who: 'Neon (Claude)', text: 'hi' }]);
  assert.equal(r.text, 'The user: hello\nNeon (Claude): hi'); assert.equal(r.omitted, 0); assert.equal(r.shown, 2);
});

test('boundCatchUp: a long history is bounded, marked, and keeps the newest messages in full', () => {
  const entries = Array.from({ length: 100 }, (_, i) => ({ who: i % 2 ? 'Neon (Claude)' : 'The user', text: `message ${i} ${words(150, i)}` }));
  const r = boundCatchUp(entries);
  const lines = r.text.split('\n');
  assert.match(lines[0], /^\[\d+ earlier messages omitted/); assert.equal(r.omitted, 100 - r.shown);
  assert.ok(r.shown <= B.catchUpMessages); assert.ok(r.chars <= B.catchUpTotalChars + 200 + B.keepLast * (B.catchUpMessageChars + 60));
  for (const i of [97, 98, 99]) assert.ok(r.text.includes(`message ${i} `), `message ${i} is kept`);
  assert.ok(!r.text.includes('message 0 '), 'the oldest is omitted');
  assert.match(r.text, /more characters omitted\]/, 'a single long message is cut with a marker');
});

test('boundCatchUp: repeats of newer messages are dropped and counted; the newest turns are never deduplicated away', () => {
  const ask = 'Please re-run the build and show me the failing test output.';
  const entries = [{ who: 'The user', text: ask }, { who: 'Neon (Claude)', text: 'older reply' }, { who: 'The user', text: ask }, { who: 'Neon (Claude)', text: 'a' }, { who: 'The user', text: 'b' }, { who: 'Neon (Claude)', text: ask }];
  const r = boundCatchUp(entries, { ...B, keepLast: 2 }); // tail = [b, ask]; both earlier asks repeat the tail's last message
  assert.equal(r.repeated, 2); assert.equal(r.text.split(ask).length - 1, 1, 'the ask appears once');
  assert.match(r.text, /2 earlier messages omitted \(2 of them repeats/); assert.match(r.text, /Neon \(Claude\): older reply/); assert.match(r.text, /The user: b\nNeon \(Claude\): [^\n]*re-run/);
});

test('promptMeasurements adds sections up and estimates tokens from characters', () => {
  const m = promptMeasurements({ a: 'x'.repeat(400), b: 40 });
  assert.equal(m.chars, 440); assert.equal(m.tokens, 110); assert.deepEqual(m.sections.a, { chars: 400, tokens: 100 });
});

// A manager over fake engines: records what each start() received; history is synthetic.
function setup({ presence, sessions, brief } = {}) {
  const starts = [], log = []; let seq = 0;
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const factory = (id) => () => ({ id, klass: 'cloud', supportsSteer: true, start: (o) => { starts.push({ runner: id, ...o }); return { id: 'r', steer() {}, cancel() {}, events: (async function* () {
    yield { v: 1, type: 'run.started', data: { runner: id, thread: o.resume ?? `${id}-thread` } }; yield { v: 1, type: 'run.finished', data: { reason: 'done' } }; })() }; } });
  const dir = mkdtempSync(join(tmpdir(), 'pb-'));
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { 'claude-code': factory('claude-code'), codex: factory('codex') }, runnerInfo: [{ id: 'claude-code', label: 'Claude', klass: 'cloud', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', ok: true }],
    defaultRunner: 'claude-code', persona: 'PERSONA-IDENTITY-TEXT', dir, cwd: dir, brief: async () => ({ text: 'b', openQuestions: [] }), presence: () => presence ?? null, sessions: () => sessions ?? null });
  const settle = async () => { for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 5)); };
  const inject = (n, from, tag = 'm') => { for (let i = 0; i < n; i++) { const user = i % 2 === 0; publish('main', { v: 1, type: 'message', segment: mgr.seg.id, dataClass: 'normal', actor: user ? { kind: 'user', id: 'owner' } : { kind: 'agent', id: from }, data: { role: user ? 'user' : 'assistant', text: `${tag}${i} ${words(220, i)}` } }); } };
  return { mgr, starts, inject, settle, dir };
}

test('a turn after a long history gets a bounded, marked catch-up; the current message, system text and newest turns survive', async () => {
  const { mgr, starts, inject, settle, dir } = setup();
  await mgr.send('first'); await settle();
  inject(80, 'codex');
  const current = `Current request: ${words(900, 11)}`; // long, and must arrive whole
  await mgr.send(current, { runner: 'codex' }); await settle();
  const s = starts.at(-1);
  assert.ok(s.prompt.endsWith(current), 'the current message is whole and last');
  assert.ok(s.systemPrompt.startsWith('PERSONA-IDENTITY-TEXT'), 'the persona is intact');
  assert.match(s.prompt, /\d+ earlier messages omitted/);
  for (const i of [77, 78, 79]) assert.ok(s.prompt.includes(`m${i} `), `message m${i} (one of the last few) is kept`);
  assert.ok(!s.prompt.includes('m0 '), 'the oldest message is left out');
  const catchUpPart = s.prompt.slice(0, s.prompt.length - current.length);
  assert.ok(catchUpPart.length < 6000, `catch-up is bounded (${catchUpPart.length} chars)`);
  // the per-turn measurement: one line per turn, sizes only
  const rows = readFileSync(join(dir, 'prompt-size.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 2); const last = rows.at(-1);
  assert.equal(last.runner, 'codex'); assert.equal(last.chars, s.prompt.length + s.systemPrompt.length);
  assert.ok(last.catchUpOmitted > 0); assert.equal(last.sections.currentMessage.chars, current.length);
  assert.ok(!JSON.stringify(rows).includes('w0 w7'), 'no message text is recorded');
});

test('the presence and sessions notes in the time line are bounded and marked; the clock and gap are not', async () => {
  const { mgr, starts, settle } = setup({ presence: `The user is at ${words(400, 2)}`, sessions: `Other coding sessions: ${words(400, 4)}` });
  await mgr.send('hello'); await settle();
  const sp = starts[0].systemPrompt;
  assert.match(sp, /presence cut: \d+ characters omitted/); assert.match(sp, /sessions note cut: \d+ characters omitted/);
  assert.match(sp, /Time: it is .*first conversation/); assert.ok(sp.length < 21 + 900 + B.presence + B.sessionsNote + 200);
});
