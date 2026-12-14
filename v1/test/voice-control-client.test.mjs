import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../web/voice-control.js', import.meta.url), 'utf8');

class FakeEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } }

function env({ fetchImpl, app = false, listen = null, polish = null } = {}) {
  const calls = { submit: 0, stop: 0, change: [], inputs: 0, scrolled: [], fetched: [], spoken: [] };
  const form = { requestSubmit() { calls.submit += 1; } };
  const ta = { value: '', closest: (s) => (s === 'form' ? form : null), dispatchEvent(e) { if (e.type === 'input') calls.inputs += 1; }, offsetParent: {} };
  const mk = (value, disabled = false) => ({ value, disabled });
  const select = { value: 'auto', options: [mk('auto'), mk('strata'), mk('engine:claude'), mk('engine:codex', true)], dispatchEvent(e) { calls.change.push([e.type, this.value]); }, offsetParent: {} };
  const stop = { hidden: false, click() { calls.stop += 1; }, offsetParent: {} };
  const reply = (head, rest) => ({ querySelector: (s) => (s === '.neon-m' ? { textContent: head } : s === '.neon-detail-body' ? { textContent: rest } : null) });
  const blocks = [reply('Old answer.', ''), reply('  The bird feeder is stuck.  ', ' It needs a new sensor. ')];
  const log = {
    scrollHeight: 2000, clientHeight: 500, offsetParent: {},
    querySelectorAll: (s) => (s === '.neon-mw' ? blocks : []),
    scrollBy: (o) => calls.scrolled.push(['by', o.top]),
    scrollTo: (o) => calls.scrolled.push(['to', o.top]),
  };
  const byEl = { 'textarea.neon-ta': [ta], 'select.neon-pick': [select], 'button.neon-stop': [stop], '.neon-log': [log] };
  const listeners = {};
  const ctx = {
    document: { readyState: 'complete', querySelectorAll: (s) => byEl[s] || [], addEventListener() {}, scrollingElement: log, documentElement: log },
    location: { hash: '' },
    Event: FakeEvent,
    setTimeout: (fn) => { fn(); return 0; },
    localStorage: { getItem: (k) => (k === 'neon.voice.listen' ? listen : k === 'neon.dictation.polish' ? polish : null) },
    fetch: async (path, opts) => { calls.fetched.push([path, opts?.body ? JSON.parse(opts.body) : null]); return fetchImpl(path, opts ? JSON.parse(opts.body || 'null') : null); },
    EventSource: class { constructor(url) { this.url = url; ctx.__es = this; } addEventListener(n, fn) { listeners[n] = fn; } },
    speechSynthesis: { cancel() {}, speak(u) { calls.spoken.push(u.text); } },
    SpeechSynthesisUtterance: class { constructor(t) { this.text = t; } },
    console,
  };
  if (app) ctx.NeonApp = {};
  vm.runInNewContext(src, ctx);
  return { vc: ctx.NeonVoiceControl, ctx, calls, ta, form, select, listeners };
}

const json = (obj) => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => obj });
const noAudio = { ok: false, status: 503, headers: { get: () => 'application/json' }, json: async () => ({ ok: false }) };

test('open a tab or a project', async () => {
  const { vc, ctx } = env();
  assert.equal(await vc.run({ action: 'nav', view: 'money' }), true);
  assert.equal(ctx.location.hash, '#/money');
  await vc.run({ action: 'project', id: 'class tools' });
  assert.equal(ctx.location.hash, '#/projects?p=class%20tools');
  assert.equal(await vc.run({ action: 'nav', view: '../x' }), false);
});

test('engine pick sets the same value the dropdown would, and refuses a choice that is not there', async () => {
  const { vc, select, calls } = env();
  await vc.run({ action: 'pick', runner: 'claude', explicit: true, private: false });
  assert.equal(select.value, 'engine:claude');
  await vc.run({ action: 'pick', runner: 'strata', explicit: false, private: true });
  assert.equal(select.value, 'strata');
  await vc.run({ action: 'pick', runner: 'auto', explicit: false, private: false });
  assert.equal(select.value, 'auto');
  assert.equal(calls.change.length, 3);
  assert.equal(await vc.run({ action: 'pick', runner: 'codex', explicit: true }), false); // disabled in the list
  assert.equal(await vc.run({ action: 'pick', runner: 'ghost', explicit: true }), false);
});

test('send only submits a box that has words; clear empties it; stop presses Stop only while it shows', async () => {
  const { vc, ta, calls } = env();
  assert.equal(await vc.run({ action: 'send' }), false);
  ta.value = 'hello';
  assert.equal(await vc.run({ action: 'send' }), true);
  assert.equal(calls.submit, 1);
  await vc.run({ action: 'clear' });
  assert.equal(ta.value, '');
  assert.equal(await vc.run({ action: 'cancel' }), true);
  assert.equal(calls.stop, 1);
});

test('a hidden Stop button is left alone', async () => {
  const { vc, ctx, calls } = env();
  ctx.document.querySelectorAll('button.neon-stop')[0].hidden = true;
  assert.equal(await vc.run({ action: 'cancel' }), false);
  assert.equal(calls.stop, 0);
});

test('scroll pages by 80% of the view, or jumps to the ends', async () => {
  const { vc, calls } = env();
  await vc.run({ action: 'scroll', dir: 'down' });
  await vc.run({ action: 'scroll', dir: 'up' });
  await vc.run({ action: 'scroll', dir: 'top' });
  await vc.run({ action: 'scroll', dir: 'bottom' });
  assert.deepEqual(calls.scrolled, [['by', 400], ['by', -400], ['to', 0], ['to', 2000]]);
});

test('new chat sends /new through the normal box and puts a draft back', async () => {
  const { vc, ta, calls } = env();
  ta.value = 'half a thought';
  const form = ta.closest('form');
  form.requestSubmit = () => { calls.submit += 1; assert.equal(ta.value, '/new'); ta.value = ''; }; // the send path clears it on success
  assert.equal(await vc.run({ action: 'new_chat' }), true);
  assert.equal(ta.value, 'half a thought');
});

test('read that again speaks the last reply head; read the rest speaks its detail', async () => {
  const { vc, calls } = env({ fetchImpl: async () => noAudio });
  await vc.run({ action: 'read_last' });
  await vc.run({ action: 'read_rest' });
  assert.deepEqual(calls.spoken, ['The bird feeder is stuck.', 'It needs a new sensor.']);
});

test('web mic: a spoken command is run and the words do not stay in the box', async () => {
  const notes = [];
  const { vc, ta, ctx } = env({ fetchImpl: async (path, body) => json(path === '/api/voice/command' && body.text === 'open chat' ? { handled: true, reply: 'Opening Chat.', ui: { action: 'nav', view: 'chat' } } : { handled: false }) });
  ta.value = 'open chat';
  const out = await vc.finishDictation({ ta, base: '', heard: 'open chat', note: (m) => notes.push(m) });
  assert.equal(out.handled, true);
  assert.equal(ta.value, '');
  assert.equal(ctx.location.hash, '#/chat');
  assert.deepEqual(notes, ['Opening Chat.']);
});

test('web mic: a command keeps what was already typed before the mic opened', async () => {
  const { vc, ta } = env({ fetchImpl: async () => json({ handled: true, reply: 'Cleared.', ui: { action: 'scroll', dir: 'down' } }) });
  ta.value = 'my draft scroll down';
  await vc.finishDictation({ ta, base: 'my draft ', heard: 'scroll down' });
  assert.equal(ta.value, 'my draft ');
});

test('web mic: dictation is cleaned by rules at once, then polished by the local model only for longer text, and only if untouched', async () => {
  const long = 'i went to the store and i bought some bread and then i went home because it was getting late in the day';
  const reqs = [];
  const { vc, ta } = env({ fetchImpl: async (path, body) => {
    reqs.push([path, body]);
    if (path === '/api/voice/command') return json({ handled: false });
    return json(body.polish ? { text: 'POLISHED', rulesText: 'RULES', polished: true } : { text: 'RULES', rulesText: 'RULES', polished: false });
  }, polish: 'on' });
  ta.value = long;
  await vc.finishDictation({ ta, base: '', heard: long });
  assert.equal(ta.value, 'POLISHED');
  assert.deepEqual(reqs.map(([p, b]) => [p, Boolean(b.polish)]), [['/api/voice/command', false], ['/api/voice/clean', false], ['/api/voice/clean', true]]);

  // Short text: rules only, the model is never asked.
  reqs.length = 0;
  ta.value = 'hello there';
  await vc.finishDictation({ ta, base: '', heard: 'hello there' });
  assert.equal(ta.value, 'RULES');
  assert.equal(reqs.some(([, b]) => b?.polish), false);
});

test('web mic: the model grammar pass is off unless switched on', async () => {
  const long = 'i went to the store and i bought some bread and then i went home because it was getting late in the day';
  const reqs = [];
  const { vc, ta } = env({ fetchImpl: async (path, body) => { reqs.push([path, body]); return path === '/api/voice/command' ? json({ handled: false }) : json({ text: 'RULES', rulesText: 'RULES', polished: false }); } });
  ta.value = long;
  await vc.finishDictation({ ta, base: '', heard: long });
  assert.equal(ta.value, 'RULES');
  assert.equal(reqs.some(([, b]) => b?.polish), false);
});

test('web mic: text edited while the model was thinking is never overwritten', async () => {
  const long = 'one two three four five six seven eight nine ten eleven twelve thirteen';
  const { vc, ta } = env({ fetchImpl: async (path, body) => {
    if (path === '/api/voice/command') return json({ handled: false });
    if (body.polish) { ta.value = 'RULES and my own edit'; return json({ text: 'POLISHED', polished: true }); }
    return json({ text: 'RULES', polished: false });
  }, polish: 'on' });
  ta.value = long;
  await vc.finishDictation({ ta, base: '', heard: long });
  assert.equal(ta.value, 'RULES and my own edit');
});

test('web mic: if the server is away the words stay as spoken', async () => {
  const { vc, ta } = env({ fetchImpl: async () => { throw new Error('offline'); } });
  ta.value = 'keep me';
  await vc.finishDictation({ ta, base: '', heard: 'keep me' });
  assert.equal(ta.value, 'keep me');
});

test('a read-back that waits for confirm is spoken aloud', async () => {
  const { vc, calls } = env({ fetchImpl: async (path) => (path === '/api/voice/command' ? json({ handled: true, reply: 'railway up. Say confirm to approve it, or cancel.', ask: true }) : noAudio) });
  const out = await vc.command('approve');
  assert.equal(out.handled, true);
  assert.deepEqual(calls.spoken, ['railway up. Say confirm to approve it, or cancel.']);
});

test('phone commands: only pages inside the Neon app listen, unless told otherwise', () => {
  assert.equal(env().ctx.__es, undefined);
  const inApp = env({ app: true });
  assert.equal(inApp.ctx.__es.url, '/api/events');
  assert.ok(inApp.listeners['ui.command']);
  assert.ok(env({ listen: 'all' }).ctx.__es);
});

test('phone commands: an event runs the page action; junk is ignored', async () => {
  const { ctx, listeners } = env({ app: true });
  listeners['ui.command']({ data: JSON.stringify({ action: 'nav', view: 'projects', scopeId: 'voice' }) });
  await Promise.resolve();
  assert.equal(ctx.location.hash, '#/projects');
  listeners['ui.command']({ data: 'not json' });
});

test('web mic: a command attempt in the wrong form keeps the words, cleans them and shows the right form', async () => {
  const notes = [];
  const hint = 'That did not match a command. To start a job, say: start a job in Neon to fix the tab bar.';
  const { vc, ta, calls } = env({ fetchImpl: async (path) => json(path === '/api/voice/command' ? { handled: false, hint, sure: true } : { text: 'Start a job fix the tab bar.' }) });
  ta.value = 'start a job fix the tab bar';
  const out = await vc.finishDictation({ ta, base: '', heard: 'start a job fix the tab bar', note: (m) => notes.push(m) });
  assert.equal(out.handled, false);
  assert.equal(out.hint, hint);
  assert.equal(ta.value, 'Start a job fix the tab bar.'); // cleaned like any dictation, never sent or wiped
  assert.deepEqual(notes, [hint]);
  assert.equal(calls.spoken.length, 0);
  assert.equal(calls.submit, 0);
});

test('web mic: the hint stays on screen after the optional model grammar pass', async () => {
  const notes = [];
  const hint = 'That did not match a command. To scroll, say: scroll up, scroll down, go to the top, or go to the bottom.';
  const long = 'scroll to the left of the page a few times so that i can see the whole thing without the sidebar in the way';
  const { vc, ta } = env({ polish: 'on', fetchImpl: async (path, body) => json(path === '/api/voice/command' ? { handled: false, hint } : { text: 'Scroll.', polished: Boolean(body?.polish) }) });
  ta.value = long;
  await vc.finishDictation({ ta, base: '', heard: long, note: (m) => notes.push(m) });
  assert.equal(notes.at(-1), hint);
});
