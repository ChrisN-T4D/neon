// The intake set (core/pipeline/intake-labels.mjs) on a made-up chat log: only the owner's own plain messages are picked,
// spread over the whole log; labels survive a re-pick; the decider check reports agreement, the costly misses and the rest;
// and Settings > Intake's routes are for the signed-in owner only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIntakeLabels, eligible, fingerprint } from '../core/pipeline/intake-labels.mjs';
import { createSessionServer } from '../core/server/server.mjs';

const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await f()) return true; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timed out'); };
const msg = (i, text, extra = {}) => ({ v: 1, id: `e${i}`, at: new Date(Date.UTC(2026, 10, 1) + i * 3600e3).toISOString(), workspace: 'chat', type: 'message', actor: { kind: 'user', id: 'owner' }, dataClass: 'normal', data: { role: 'user', text }, ...extra });
function log(t, n = 300) {
  const dir = mkdtempSync(join(tmpdir(), 'intake-labels-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lines = [];
  for (let i = 0; i < n; i += 1) {
    lines.push(msg(i, `message number ${i}`));
    lines.push({ ...msg(i, `a reply to ${i}`), actor: { kind: 'agent', id: 'codex' }, data: { role: 'assistant', text: `a reply to ${i}` } });
  }
  lines.push(msg(n, 'about a student paper', { dataClass: 'student' }), msg(n + 1, 'private thing', { dataClass: 'private' }), msg(n + 2, 'from the board', { actor: { kind: 'user', id: 'board' } }),
    msg(n + 3, '/job build it'), msg(n + 4, '[Scheduled] water the plants'), msg(n + 5, 'ok'), msg(n + 6, 'with a file', { data: { role: 'user', text: 'with a file', attachments: ['a1'] } }), msg(n + 7, 'message number 5'));
  const chatLog = join(dir, 'main.jsonl'); writeFileSync(chatLog, `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
  return { dir, chatLog, file: join(dir, 'labels.json') };
}

test('only the owner\'s own plain messages can be picked', () => {
  assert.deepEqual(eligible(msg(1, '  check the dog door  ')), { at: msg(1, '').at, text: 'check the dog door' });
  for (const e of [msg(1, 'x', { dataClass: 'student' }), msg(1, 'hello there', { dataClass: 'private' }), msg(1, 'hello there', { actor: { kind: 'user', id: 'board' } }), msg(1, '/fix the header'),
    msg(1, '[Scheduled] water'), msg(1, 'ok'), msg(1, 'x'.repeat(2001)), { ...msg(1, 'hi there'), data: { role: 'assistant', text: 'hi there' } }, msg(1, 'look', { data: { role: 'user', text: 'look', attachments: ['a'] } })])
    assert.equal(eligible(e), null, JSON.stringify(e).slice(0, 80));
  assert.equal(fingerprint('hello'), createHash('sha256').update('hello').digest('hex').slice(0, 12), 'the shadow log\'s fingerprint');
});

test('a sample is spread over the whole log; labels survive picking more', async (t) => {
  const L = log(t), labels = createIntakeLabels({ chatLog: L.chatLog, file: L.file });
  let v = await labels.sample({ size: 60 });
  assert.equal(v.items.length, 60); assert.equal(new Set(v.items.map((i) => i.id)).size, 60);
  assert.ok(v.items.every((i) => /^message number \d+$/.test(i.text)), 'nothing excluded got in');
  const nums = v.items.map((i) => Number(i.text.split(' ').at(-1)));
  assert.ok(nums[0] < 10 && nums.at(-1) > 280, `spread over the log: ${nums[0]}…${nums.at(-1)}`);
  assert.ok(v.items.find((i) => i.text === 'message number 5') ? v.items.find((i) => i.text === 'message number 5').at === msg(307, '').at : true, 'a repeated text counts once, at its latest time');
  v = labels.label(v.items[0].id, 'job'); v = labels.label(v.items[1].id, 'skip');
  assert.deepEqual([v.counts.job, v.counts.skip, v.unlabelled], [1, 1, 58]);
  const kept = [v.items[0].id, v.items[1].id];
  v = await labels.sample({ size: 80 });
  assert.equal(v.items.length, 80); assert.ok(kept.every((id) => v.items.find((i) => i.id === id)?.label), 'labelled ones are kept');
  const again = createIntakeLabels({ chatLog: L.chatLog, file: L.file }).get();
  assert.equal(again.items.length, 80); assert.equal(again.counts.job, 1, 'kept on disk');
  assert.throws(() => labels.label(v.items[2].id, 'maybe'), (e) => e.status === 400);
  assert.throws(() => labels.label('nope', 'chat'), (e) => e.status === 404);
  assert.throws(() => labels.check(), (e) => e.status === 409, 'no decider, no check');
});

test('the check: agreement, per lane, the costly misses, unsure and failed answers', async (t) => {
  const L = log(t, 40), calls = [];
  const answers = { 0: 'chat', 1: 'chat', 2: 'job', 3: 'brainstorm', 4: 'ask', 5: 'fix', 6: 'chat', 7: 'ERR' };
  const decide = async (text) => { calls.push(text); const a = answers[Number(text.split(' ').at(-1))]; return a === 'ERR' ? { ok: false, error: 'timed out', ms: 60000 } : { ok: true, decision: { lane: a ?? 'chat', consult: null, build: false, confidence: 0.8, why: `said ${a}` }, ms: 2000 }; };
  const labels = createIntakeLabels({ chatLog: L.chatLog, file: L.file, decide });
  let v = await labels.sample({ size: 40 });
  assert.throws(() => labels.check(), (e) => e.status === 400, 'nothing labelled yet');
  const id = (n) => v.items.find((i) => i.text === `message number ${n}`).id;
  for (const [n, l] of [[0, 'chat'], [1, 'job'], [2, 'chat'], [3, 'brainstorm'], [4, 'fix'], [5, 'fix'], [6, 'job'], [7, 'chat'], [8, 'skip']]) v = labels.label(id(n), l);
  v = labels.check(); assert.equal(v.check.running, true); assert.equal(v.check.total, 8);
  await until(() => !labels.get().check.running);
  v = labels.get();
  assert.equal(calls.length, 8, 'skipped messages are not checked'); assert.ok(!calls.includes('message number 8'));
  const r = v.results;
  assert.deepEqual({ checked: r.checked, valid: r.valid, right: r.right, invalid: r.invalid, unsure: r.unsure, chatToWork: r.chatToWork, workToChat: r.workToChat, medianMs: r.medianMs },
    { checked: 8, valid: 7, right: 3, invalid: 1, unsure: 1, chatToWork: 1, workToChat: 2, medianMs: 2000 });
  assert.deepEqual(r.per, { chat: { n: 2, right: 1 }, brainstorm: { n: 1, right: 1 }, fix: { n: 2, right: 1 }, job: { n: 2, right: 0 } });
  assert.deepEqual(r.misses.map((m) => [m.label, m.lane]).sort(), [['chat', 'job'], ['fix', 'ask'], ['job', 'chat'], ['job', 'chat']]);
  assert.equal(v.items.find((i) => i.text === 'message number 7').decision.error, 'timed out');
});

test('Settings > Intake routes: read, pick, label, check; the signed-in owner only', async (t) => {
  const L = log(t, 30);
  const intakeLabels = createIntakeLabels({ chatLog: L.chatLog, file: L.file, decide: async () => ({ ok: true, decision: { lane: 'chat', consult: null, build: false, confidence: 1, why: 'x' }, ms: 5 }) });
  const srv = createSessionServer({ dir: L.dir, tokens: { 'ui-1': { user: 'owner', kind: 'ui' }, op: { user: 'operator', kind: 'operator', scope: 'pipeline' } }, pipeline: { keys: { resolve: () => undefined }, toolDefs: () => [], submit: async () => '', intakeLabels } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (token, method, path, b) => { const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); return { status: r.status, body: await r.json() }; };
  assert.equal((await call('ui-1', 'GET', '/pipeline/intake/labels')).body.items.length, 0);
  const picked = await call('ui-1', 'POST', '/pipeline/intake/labels/sample', { size: 10 });
  assert.equal(picked.body.items.length, 10);
  const first = picked.body.items[0].id;
  assert.equal((await call('ui-1', 'PUT', `/pipeline/intake/labels/${first}`, { label: 'chat' })).body.counts.chat, 1);
  assert.equal((await call('ui-1', 'PUT', `/pipeline/intake/labels/${first}`, { label: 'nope' })).status, 400);
  const started = await call('ui-1', 'POST', '/pipeline/intake/labels/check');
  assert.equal(started.status, 202);
  await until(async () => !(await call('ui-1', 'GET', '/pipeline/intake/labels')).body.check.running);
  assert.equal((await call('ui-1', 'GET', '/pipeline/intake/labels')).body.results.right, 1);
  assert.equal((await call('op', 'GET', '/pipeline/intake/labels')).status, 403, 'the operator key never sees the messages');
  assert.equal((await call('nobody', 'GET', '/pipeline/intake/labels')).status, 401);
});
