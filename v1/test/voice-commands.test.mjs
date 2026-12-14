import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, nearMiss, normalize, isConfirm, isDecline, engineWord, viewWord } from '../src/voice/commands.mjs';
import { createVoiceControl, matchProjects, DETAIL_MARKER } from '../src/voice/voice-control.mjs';

const type = (t) => parseCommand(t)?.type ?? null;

test('normalize drops punctuation, politeness and a leading Neon', () => {
  assert.equal(normalize('Hey Neon, could you please open the chat tab?'), 'open the chat tab');
  assert.equal(normalize('Stop that, please.'), 'stop that');
});

test('workbenches and projects', () => {
  assert.deepEqual(parseCommand('Go to chat.'), { type: 'nav', view: 'chat' });
  assert.deepEqual(parseCommand('open the Money Matters tab'), { type: 'nav', view: 'money' });
  assert.deepEqual(parseCommand('go home'), { type: 'nav', view: 'home' });
  assert.deepEqual(parseCommand('show me the projects'), { type: 'nav', view: 'projects' });
  assert.deepEqual(parseCommand('Open the Neon project'), { type: 'open_project', name: 'neon' });
  assert.deepEqual(parseCommand('open project class tools'), { type: 'open_project', name: 'class tools' });
  assert.equal(type('open the pod bay doors'), null); // no "project": not ours
  assert.equal(viewWord('the writing tab'), 'write');
});

test('engine pick', () => {
  assert.deepEqual(parseCommand('use Claude'), { type: 'pick', engine: 'claude' });
  assert.deepEqual(parseCommand('switch to codex'), { type: 'pick', engine: 'codex' });
  assert.deepEqual(parseCommand('use the local model'), { type: 'pick', engine: 'private' });
  assert.deepEqual(parseCommand('use open code'), { type: 'pick', engine: 'opencode' });
  assert.deepEqual(parseCommand('let neon choose'), null); // needs a verb
  assert.deepEqual(parseCommand('use auto'), { type: 'pick', engine: 'auto' });
  assert.equal(engineWord('private mode'), 'private');
  assert.equal(type('use the stapler'), null);
  assert.equal(type('switch to chat'), 'nav');
});

test('stop, send, new chat, read, scroll', () => {
  for (const t of ['stop', 'Stop that.', 'cancel', 'Neon, stop talking']) assert.equal(type(t), 'cancel', t);
  for (const t of ['send', 'Send it.', 'send the message']) assert.equal(type(t), 'send', t);
  for (const t of ['new chat', 'start a fresh conversation']) assert.equal(type(t), 'new_chat', t);
  for (const t of ['read that again', 'say that again', 'what did you say', 'repeat that']) assert.equal(type(t), 'read_last', t);
  for (const t of ['read the rest', 'more details', 'give me the details']) assert.equal(type(t), 'read_rest', t);
  assert.deepEqual(parseCommand('scroll down'), { type: 'scroll', dir: 'down' });
  assert.deepEqual(parseCommand('go to the top'), { type: 'scroll', dir: 'top' });
  assert.deepEqual(parseCommand('scroll to the bottom'), { type: 'scroll', dir: 'bottom' });
  for (const t of ['polish that', 'fix the grammar', 'clean that up']) assert.equal(type(t), 'polish', t);
  for (const t of ['clear the box', 'scratch that']) assert.equal(type(t), 'clear', t);
});

test('a real question or task that only contains a command word goes to the assistant', () => {
  for (const t of [
    'Can you stop the bird feeder from opening so often',
    'Send an email to the dean about the grade appeal',
    'What is the best way to cancel a Railway deploy',
    'Open the file notes.md and tell me what is in it',
    'Read the rest of chapter four and summarize it for me please today',
    'I think we should approve the budget before Friday',
    'Please continue',
  ]) assert.equal(type(t), null, t);
});

test('approvals and jobs are recognised', () => {
  assert.equal(type('approve'), 'approve');
  assert.equal(type('approve it'), 'approve');
  assert.equal(type('deny that'), 'deny');
  assert.equal(type("what's waiting"), 'pending');
  assert.equal(type('any approvals'), 'pending');
  const job = parseCommand('Start a job in Neon to fix the tab bar and add a test');
  assert.equal(job.type, 'job');
  assert.equal(job.candidates[0].name, 'Neon');
  assert.equal(job.candidates[0].prompt, 'fix the tab bar and add a test');
  assert.equal(parseCommand('start a codex job in the neon project: fix it').engine, 'codex');
  assert.deepEqual(parseCommand('start a job in neon').candidates, []);
  assert.equal(isConfirm('Yes.'), true);
  assert.equal(isDecline('Never mind'), true);
});

// ---------- the runner ----------

function rig({ pendingApprovals = [], projectList, startJob, clock } = {}) {
  const t = { v: 1000 };
  const log = { approved: [], denied: [], started: [], prefs: [], sent: [], cancelled: 0 };
  const items = new Map(pendingApprovals.map((a) => [a.id, { status: 'pending', createdAt: 1, kind: 'command', ...a }]));
  const session = {
    cancelActive: () => { log.cancelled += 1; return true; },
    setPreferences: (p) => log.prefs.push(p),
    send: async (text) => { log.sent.push(text); },
    recentEvents: () => [{ type: 'user', text: 'hi' }, { type: 'assistant', text: `Short answer.\n${DETAIL_MARKER}\nThe long part.` }],
  };
  const vc = createVoiceControl({
    projects: { list: () => projectList ?? [{ id: 'neon', name: 'Neon' }, { id: 'class-tools', name: 'Class Tools' }, { id: 'neon-docker', name: 'Neon Docker' }] },
    runners: () => [{ id: 'claude', label: 'Claude', klass: 'cloud', ok: true }, { id: 'codex', label: 'Codex', klass: 'cloud', ok: false, reason: 'not signed in' }, { id: 'strata', label: 'Strata', klass: 'local', ok: true }],
    approvals: {
      list: () => [...items.values()],
      get: (id) => items.get(id),
      approve: (id) => { const i = items.get(id); if (!i || i.status !== 'pending') return null; i.status = 'approved'; log.approved.push(id); return i; },
      deny: (id) => { const i = items.get(id); if (!i || i.status !== 'pending') return null; i.status = 'denied'; log.denied.push(id); return i; },
    },
    jobs: { start: startJob ?? ((a) => { log.started.push(a); return { id: 'job-1' }; }) },
    getSession: () => session,
    now: () => t.v,
  });
  return { vc, log, t, items };
}

test('opens things on the page and answers briefly', async () => {
  const { vc } = rig();
  assert.deepEqual(await vc.handle('open chat'), { handled: true, reply: 'Opening Chat.', ui: { action: 'nav', view: 'chat' } });
  const p = await vc.handle('open the class tools project');
  assert.deepEqual(p.ui, { action: 'project', id: 'class-tools', name: 'Class Tools' });
  assert.deepEqual((await vc.handle('open the neon project')).ui, { action: 'project', id: 'neon', name: 'Neon' }); // exact name wins over the longer one
  assert.match((await vc.handle('open the zebra project')).reply, /do not have a project called zebra/);
  assert.equal((await vc.handle('what is the weather')).handled, false);
});

test('engine pick: sends the page the right value, and sets the phone scope itself', async () => {
  const { vc, log } = rig();
  const web = await vc.handle('use Claude', { source: 'web' });
  assert.deepEqual(web.ui, { action: 'pick', runner: 'claude', explicit: true, private: false });
  assert.equal(log.prefs.length, 0); // the page owns its own pick
  const phone = await vc.handle('use the local model', { source: 'phone' });
  assert.deepEqual(phone.ui, { action: 'pick', runner: 'strata', explicit: false, private: true });
  assert.deepEqual(log.prefs, [{ preferredEngine: 'strata' }]);
  assert.match((await vc.handle('use codex')).reply, /Codex is not available right now: not signed in/);
  assert.match((await vc.handle('use auto')).reply, /Neon will choose/);
});

test('phone: stop, new chat and read-back are done on the server', async () => {
  const { vc, log } = rig();
  assert.match((await vc.handle('stop', { source: 'phone' })).reply, /Stopped/);
  assert.equal(log.cancelled, 1);
  assert.equal((await vc.handle('new chat', { source: 'phone' })).reply, 'Fresh chat.');
  assert.deepEqual(log.sent, ['/new']);
  assert.equal((await vc.handle('read that again', { source: 'phone' })).reply, 'Short answer.');
  assert.equal((await vc.handle('read the rest', { source: 'phone' })).reply, 'The long part.');
  // On the web the page does these with its own conversation.
  assert.deepEqual((await vc.handle('read that again', { source: 'web' })).ui, { action: 'read_last' });
  assert.deepEqual((await vc.handle('new chat', { source: 'web' })).ui, { action: 'new_chat' });
});

test('approving reads the card back and runs only on a spoken confirm', async () => {
  const { vc, log } = rig({ pendingApprovals: [{ id: 'aaaaaaaaaa', credential: 'railway', summary: 'railway: up --service web' }] });
  const ask = await vc.handle('approve it');
  assert.match(ask.reply, /railway: railway: up --service web\. Say confirm to approve it, or cancel/);
  assert.deepEqual(log.approved, []); // nothing ran yet
  const ok = await vc.handle('Confirm.');
  assert.match(ok.reply, /^Approved\./);
  assert.deepEqual(log.approved, ['aaaaaaaaaa']);
  assert.equal((await vc.handle('yes')).handled, false); // a stray yes later does nothing
});

test('a stray yes, a different command or the clock all drop a pending approval', async () => {
  const mk = () => rig({ pendingApprovals: [{ id: 'bbbbbbbbbb', summary: 'x' }, { id: 'cccccccccc', summary: 'y', createdAt: 2 }] });
  let r = mk();
  await r.vc.handle('approve');
  assert.match((await r.vc.handle('cancel')).reply, /left it alone/);
  assert.equal((await r.vc.handle('confirm')).handled, false);
  assert.deepEqual(r.log.approved, []);
  r = mk();
  await r.vc.handle('approve');
  await r.vc.handle('open chat'); // something else in between
  assert.equal((await r.vc.handle('confirm')).handled, false);
  r = mk();
  await r.vc.handle('approve');
  r.t.v += 61_000; // too late
  assert.equal((await r.vc.handle('confirm')).handled, false);
  assert.deepEqual(r.log.approved, []);
});

test('with several waiting, the oldest is read and decided first', async () => {
  const { vc, log } = rig({ pendingApprovals: [{ id: 'dddddddddd', summary: 'newer', createdAt: 5 }, { id: 'eeeeeeeeee', summary: 'older', createdAt: 2 }] });
  const r = await vc.handle('approve');
  assert.match(r.reply, /^2 are waiting\. The oldest: older\./);
  await vc.handle('confirm');
  assert.deepEqual(log.approved, ['eeeeeeeeee']);
});

test('deny: one clear card is denied at once; several wait for a confirm; "approve" never confirms a denial', async () => {
  let r = rig({ pendingApprovals: [{ id: 'ffffffffff', summary: 'one' }] });
  assert.match((await r.vc.handle('deny')).reply, /^Denied\./);
  assert.deepEqual(r.log.denied, ['ffffffffff']);
  r = rig({ pendingApprovals: [{ id: 'a1a1a1a1a1', summary: 'one', createdAt: 1 }, { id: 'b2b2b2b2b2', summary: 'two', createdAt: 2 }] });
  assert.match((await r.vc.handle('deny it')).reply, /Say confirm to deny it/);
  assert.deepEqual(r.log.denied, []);
  const says = await r.vc.handle('approve'); // a new request, not a confirmation
  assert.deepEqual(r.log.denied, []);
  assert.match(says.reply, /Say confirm to approve it/);
  assert.equal((await rig().vc.handle('approve')).reply, 'Nothing is waiting for approval.');
});

test("what's waiting reads the oldest card", async () => {
  const { vc } = rig({ pendingApprovals: [{ id: 'abababab01', credential: 'git', summary: 'push main' }] });
  assert.match((await vc.handle("what's waiting")).reply, /One approval is waiting\. git: push main\. Say approve or deny/);
});

test('start a job: read back, confirm, then the normal JobManager.start', async () => {
  const { vc, log } = rig();
  const ask = await vc.handle('Start a job in the Class Tools project to add a phone join screen');
  assert.match(ask.reply, /^Start a job in Class Tools: add a phone join screen\. Say confirm/);
  assert.deepEqual(log.started, []);
  const ok = await vc.handle('confirm');
  assert.match(ok.reply, /^Started\./);
  assert.deepEqual(log.started, [{ projectId: 'class-tools', title: 'add a phone join screen', prompt: 'add a phone join screen', engine: 'auto', inPlace: false }]);
});

test('job: unknown project, no prompt, engine word', async () => {
  const { vc } = rig();
  assert.match((await vc.handle('start a job in zebra to feed it')).reply, /do not have a project called zebra/);
  assert.match((await vc.handle('start a job in neon')).reply, /What should the job do/);
  assert.match((await vc.handle('start a codex job in neon to fix it')).reply, /not available|cannot use that engine/);
  assert.match((await vc.handle('start a claude job in neon to fix it')).reply, /Say confirm/);
});

test('job on a repo with uncommitted changes offers "run in place" once, then runs only on that', async () => {
  const calls = [];
  const startJob = (a) => { calls.push(a); if (!a.inPlace) throw new Error('Repo Neon has 3 uncommitted changes on main. Commit them first.'); return { id: 'j2' }; };
  const { vc } = rig({ startJob });
  await vc.handle('start a job in neon to fix it');
  const r = await vc.handle('confirm');
  assert.match(r.reply, /uncommitted changes\. Say run in place/);
  assert.equal((await vc.handle('confirm')).handled, false); // "confirm" is not "run in place"
  await vc.handle('start a job in neon to fix it');
  await vc.handle('confirm');
  const ok = await vc.handle('run in place');
  assert.match(ok.reply, /^Started\./);
  assert.equal(calls.at(-1).inPlace, true);
});

test('matchProjects prefers the exact name over a longer one', () => {
  const list = [{ id: 'neon', name: 'Neon' }, { id: 'neon-docker', name: 'Neon Docker' }];
  assert.deepEqual(matchProjects(list, 'neon').map((p) => p.id), ['neon']);
  assert.deepEqual(matchProjects(list, 'docker').map((p) => p.id), ['neon-docker']);
  assert.deepEqual(matchProjects(list, 'nothing'), []);
});

// ---------- near misses: a command attempt in the wrong form gets the right form back ----------

test('nearMiss: reads short command-shaped lines that did not parse, and never anything that did', () => {
  const lv = (t) => { const m = nearMiss(t); return m ? `${m.family}:${m.level}` : null; };
  assert.equal(lv('start a job fix the tab bar'), 'job:high');
  assert.equal(lv('create a new codex job'), 'job:high');
  assert.equal(lv('start a task to do something'), 'job:web'); // "task" is a common word: a note beside kept text, never a swallowed line
  assert.equal(lv('scroll left'), 'scroll:high');
  assert.equal(lv('use cloud'), 'pick:high'); // a misheard engine name
  assert.equal(lv('switch the engine to codecs'), 'pick:high');
  assert.equal(lv('use code blocks'), 'pick:web');
  assert.equal(lv('open money matter'), 'nav:web');
  assert.equal(lv('open offic'), 'nav:high'); // one misheard tab name and nothing else
  assert.equal(lv('open'), 'nav:high');
  assert.equal(lv('approve the second one'), 'approval:maybe');
  assert.equal(nearMiss('open the file').level, 'maybe');
  // Commands, questions, long lines and ordinary requests are left alone.
  for (const t of ['open chat', 'start a job in neon to fix it', 'use claude', 'scroll down', 'approve',
    'how do I open the chat tab', 'open the chat tab?', 'what does scroll do', 'pick a color for the header', 'go', 'show',
    'start a job in the neon project to fix the tab bar and add a test for it please',
    'the quick brown fox jumps over the lazy dog']) assert.equal(nearMiss(t), null, t);
  assert.equal(isConfirm('confirm it'), true);
  assert.equal(isConfirm('yes go ahead'), true);
});

test('runner: a failed command on the web comes back as a hint, and nothing is handled or lost', async () => {
  const { vc } = rig();
  const out = await vc.handle('start a job fix the tab bar', { source: 'web' });
  assert.equal(out.handled, false);
  assert.equal(out.sure, true);
  assert.match(out.hint, /^That did not match a command\. To start a job, say: start a job in Neon to fix the tab bar\.$/);
  const nav = await vc.handle('open money matter');
  assert.equal(nav.handled, false);
  assert.equal(nav.sure, false);
  assert.match(nav.hint, /To open a tab, say: open chat, open home/);
  assert.match((await vc.handle('use cloud')).hint, /use Claude, use Codex, use OpenCode, use private, or use auto/);
  assert.match((await vc.handle('scroll left')).hint, /scroll up, scroll down, go to the top/);
  // Real commands and ordinary lines carry no hint.
  assert.deepEqual(await vc.handle('what is the weather like today in Fayetteville'), { handled: false });
  assert.equal((await vc.handle('open chat')).handled, true);
});

test('runner: "open neon" without the word project is a web hint that names the project, and only when a project fits', async () => {
  const { vc } = rig();
  assert.match((await vc.handle('open class tools')).hint, /^That did not match a command\. To open a project, say: open the Class Tools project\.$/);
  assert.deepEqual(await vc.handle('open the zebra'), { handled: false });
  assert.deepEqual(await vc.handle('open class tools', { source: 'phone' }), { handled: false }); // never swallowed on the phone
});

test('runner: approve or deny in the wrong form is a hint only while a card is waiting', async () => {
  const none = rig();
  assert.deepEqual(await none.vc.handle('approve the plan'), { handled: false });
  const some = rig({ pendingApprovals: [{ id: 'a1', summary: 'Deploy it' }] });
  assert.match((await some.vc.handle('approve the second one')).hint, /say approve or deny/);
  const phone = await some.vc.handle('deny the last request please now', { source: 'phone' });
  assert.equal(phone.handled, true);
  assert.equal(phone.hint, true);
});

test('runner: on the phone only a clear failed command is answered, everything else goes on to the assistant', async () => {
  const { vc } = rig();
  const job = await vc.handle('start a job fix the tab bar', { source: 'phone' });
  assert.equal(job.handled, true);
  assert.match(job.reply, /^I heard "start a job fix the tab bar"\. That did not match a command\. To start a job, say: start a job in Neon to fix the tab bar\.$/);
  assert.equal((await vc.handle('use cloud', { source: 'phone' })).handled, true);
  for (const t of ['use code blocks', 'open the file', 'open money matter', 'start a task to do something']) {
    assert.deepEqual(await vc.handle(t, { source: 'phone' }), { handled: false }, t);
  }
});

test('runner: right after a read-back a garbled one-or-two-word reply is told how to confirm', async () => {
  const { vc } = rig({ pendingApprovals: [{ id: 'a1', summary: 'Deploy it' }] });
  await vc.handle('approve it');
  const out = await vc.handle('conferm it', { source: 'phone' });
  assert.equal(out.handled, true);
  assert.match(out.reply, /say confirm to go ahead, or cancel/);
  // The read-back was dropped; later chatter is not a confirm and not reminded.
  assert.deepEqual(await vc.handle('confirm'), { handled: false });
  // A longer, ordinary line after a read-back drops it too, without a reminder.
  await vc.handle('approve it');
  assert.deepEqual(await vc.handle('what is the time now exactly'), { handled: false });
  assert.deepEqual(await vc.handle('confirm it'), { handled: false });
});

test('runner: "confirm it" confirms a read-back', async () => {
  const { vc, log } = rig({ pendingApprovals: [{ id: 'a1', summary: 'Deploy it' }] });
  await vc.handle('approve it');
  assert.match((await vc.handle('confirm it')).reply, /^Approved\./);
  assert.deepEqual(log.approved, ['a1']);
});
