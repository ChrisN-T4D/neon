import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNeonApp } from '../src/server.mjs';
import { SessionManager } from '../src/sessions/manager.mjs';
import { createOpenCodeRunner } from '../src/engines/opencode.mjs';

const FAKE_OPENCODE = fileURLToPath(new URL('./fixtures/fake-opencode.mjs', import.meta.url));

async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** A Neon on a temporary folder: the local engine is the real runner on a stand-in server, the cloud engine a stub. */
async function withNeon(run, { mode } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-steer-test-'));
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

  const cloud = { steered: [], prompts: [], end: null };
  const realRunner = app.registry.createRunner.bind(app.registry);
  app.registry.createRunner = (id) => {
    if (id !== 'claude') {
      const runner = realRunner(id);
      if (mode) {
        const start = runner.start.bind(runner);
        runner.start = (args) => start({ ...args, env: { ...args.env, FAKE_OC_MODE: mode } });
      }
      return runner;
    }
    return {
      id,
      label: 'Claude Code',
      tier: 'frontier',
      supportsSteer: true,
      start(args) {
        cloud.prompts.push(args?.prompt || '');
        const ended = new Promise((resolve) => { cloud.end = resolve; });
        async function* events() {
          for (const event of cloud.events || []) yield event;
          await ended;
          yield { type: 'done', text: 'cloud answer' };
        }
        return { events: events(), steer: (text) => { cloud.steered.push(text); return true; }, cancel: () => cloud.end() };
      },
    };
  };

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const seen = [];
  const abort = new AbortController();
  // The stream's headers arrive with its first event, so give the server a moment to register it instead of awaiting.
  const opening = fetch(`${base}/sessions/main/stream`, { signal: abort.signal });
  const reading = (async () => {
    const stream = await opening;
    let buf = '';
    const decoder = new TextDecoder();
    for await (const chunk of stream.body) {
      buf += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buf.indexOf('\n\n')) >= 0) {
        const data = buf.slice(0, end).split('\n').find((l) => l.startsWith('data: '));
        buf = buf.slice(end + 2);
        if (data) seen.push(JSON.parse(data.slice(6)));
      }
    }
  })().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 200));

  const send = async (body) => {
    const res = await fetch(`${base}/chat/send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const session = app.sessionHub.get('main');
  const of = (type) => seen.filter((e) => e.type === type);
  const said = () => of('message.delta').map((e) => e.data.text).join('');
  const stored = (type) => session.recentEvents(20).filter((e) => e.type === type);

  try {
    await run({ base, session, send, seen, of, said, stored, cloud });
  } finally {
    session.cancelActive();
    abort.abort();
    await reading;
    await app.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('a running local turn shows its thinking and takes steered and queued messages', async () => {
  await withNeon(async ({ base, session, send, of, said, stored }) => {
    assert.equal((await send({ text: 'HOLD on', runner: 'local' })).status, 200);
    await until(() => of('thought.delta').length > 0, 'thinking');

    assert.deepEqual((await send({ text: 'look here', runner: 'local' })).body, { ok: true, steered: true, delivery: 'steer' });
    await until(() => said().includes('read steer: look here'), 'the steered message');

    assert.deepEqual((await send({ text: 'afterwards', runner: 'local', delivery: 'queue' })).body, { ok: true, steered: true, delivery: 'queue' });

    // Refused messages must leave the running turn alone.
    const upload = await (await fetch(`${base}/chat/upload?name=note.txt`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' })).json();
    assert.equal((await send({ text: 'with a file', runner: 'local', attachments: [upload.id] })).status, 409);
    await assert.rejects(session.send('scheduled job', { steer: false }), { code: 'busy' });
    assert.equal(of('run.error').length + of('run.finished').length, 0);
    assert.equal(session.getState().busy, true);

    assert.equal((await send({ text: 'now END', runner: 'local' })).status, 200);
    await until(() => of('run.finished').length > 0, 'the end of the turn');

    assert.equal(of('run.error').length, 0);
    assert.ok(said().indexOf('read steer: now END') < said().indexOf('read queue: afterwards'), 'queued text is read last');
    assert.deepEqual(stored('user').map((e) => [e.text, Boolean(e.steered)]), [
      ['HOLD on', false], ['look here', true], ['afterwards', true], ['now END', true],
    ]);
    assert.equal(session.getState().busy, false);
  });
});

test('stored and streamed activity preserve block order, native IDs and incomplete calls', async () => {
  await withNeon(async ({ base, session, cloud, of, stored }) => {
    cloud.events = [
      { type: 'thinking_delta', blockId: 'thought', text: 'Consider the options.' },
      { type: 'text_delta', blockId: 'first', text: '  Before.\n' },
      { type: 'tool_use', id: 'read-a', name: 'read', input: { file_path: '/tmp/example.mjs' } },
      { type: 'tool_use', id: 'read-b', name: 'read', parentId: 'read-a', input: { command: 'cat /tmp/other.mjs' } },
      { type: 'tool_use', id: 'read-a', name: 'read' }, // replay
      { type: 'text_delta', blockId: 'second', text: '\nAfter.  ' },
      { type: 'tool_result', id: 'read-a', isError: true, output: 'Synthetic missing file.' },
    ];
    const sending = session.send('Synthetic adapter check', { engine: 'claude' });
    await until(() => of('tool.call').length === 2, 'two distinct calls');
    cloud.end();
    await sending;
    const saved = stored('assistant')[0];
    assert.deepEqual(saved.blocks.map((b) => b.type), ['thinking', 'text', 'tool', 'tool', 'text']);
    assert.equal(saved.blocks[1].text, '  Before.\n');
    assert.equal(saved.blocks[4].text, '\nAfter.  ');
    assert.equal(saved.blocks[2].id, 'read-a');
    assert.equal(saved.blocks[2].ok, false);
    assert.equal(JSON.parse(saved.blocks[2].input).file_path, '/tmp/example.mjs');
    assert.equal(saved.blocks[2].output, 'Synthetic missing file.');
    assert.equal(JSON.parse(of('tool.call')[0].data.input).file_path, '/tmp/example.mjs');
    assert.equal(of('tool.result')[0].data.output, 'Synthetic missing file.');
    assert.equal(saved.blocks[3].parentId, 'read-a');
    assert.equal(saved.blocks[3].ok, null);
    assert.equal(saved.blocks[3].status, 'incomplete');
    assert.ok(saved.runId);
    const tail = await (await fetch(`${base}/sessions/main/tail?n=20`)).json();
    const restored = tail.events.find((e) => e.data?.role === 'assistant');
    assert.deepEqual(restored.data.blocks, saved.blocks);
    await until(() => of('message').some((e) => e.data?.role === 'assistant'), 'final message');
    assert.deepEqual(of('message').find((e) => e.data?.role === 'assistant').data.blocks, saved.blocks);
  });
});

test('a private message is never added to a cloud turn', async () => {
  await withNeon(async ({ session, send, of, stored, cloud }) => {
    assert.equal((await send({ text: 'cloud work', runner: 'claude' })).status, 200);
    await until(() => of('run.started').length > 0, 'the cloud turn');

    const refused = await send({ text: 'private thing', runner: 'local' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /private message was not added/);

    session.setPreferences({ localOnly: true });
    assert.equal((await send({ text: 'also private', runner: 'claude' })).status, 409);

    assert.deepEqual(cloud.steered, []);
    assert.equal(stored('user').length, 1);
    assert.equal(of('run.finished').length, 0);

    cloud.end();
    await until(() => of('run.finished').length > 0, 'the end of the turn');
  });
});

test('a private message added to an ordinary local turn stays private', async () => {
  await withNeon(async ({ session, send, of, stored }) => {
    // No engine named: a short message is routed to the local engine by the router, which is not a private choice.
    await send({ text: 'HOLD on' });
    await until(() => of('thought.delta').length > 0, 'thinking');
    session.setPreferences({ localOnly: true });
    assert.equal((await send({ text: 'private END', runner: 'local' })).status, 200);
    await until(() => of('run.finished').length > 0, 'the end of the turn');

    assert.deepEqual(stored('user').map((e) => Boolean(e.private)), [false, true]);
    assert.equal(stored('assistant')[0].private, true);
  });
});

test('choosing the private engine makes the message private, so switching back to the cloud never hands it over', async () => {
  await withNeon(async ({ send, of, stored, cloud }) => {
    // "Neon · Private" in the picker, and the local engine picked by name, both arrive as a local engine.
    assert.equal((await send({ text: 'CANARY-ONE about a student', runner: 'opencode' })).status, 200);
    await until(() => of('run.finished').length > 0, 'the private turn');
    assert.deepEqual(stored('user').map((e) => Boolean(e.private)), [true]);
    assert.equal(stored('assistant')[0].private, true);

    assert.equal((await send({ text: 'and now a cloud question', runner: 'claude' })).status, 200);
    await until(() => cloud.prompts.length > 0, 'the cloud turn');
    assert.ok(!cloud.prompts.join('\n').includes('CANARY-ONE'), 'the private message reached the cloud engine');
    cloud.end();
    await until(() => of('run.finished').length > 1, 'the cloud turn to end');
  });
});

test('local turns that nobody picked stay ordinary: auto-routed ones and scheduled runs', async () => {
  await withNeon(async ({ session, send, of, stored }) => {
    assert.equal((await send({ text: 'short question' })).status, 200);
    await until(() => of('run.finished').length > 0, 'the auto-routed turn');
    await session.send('[Scheduled: tidy]\ncheck things', { engine: 'opencode', mode: 'direct_action', steer: false, scheduled: true });
    assert.deepEqual(stored('user').map((e) => Boolean(e.private)), [false, false]);
    assert.deepEqual(stored('assistant').map((e) => Boolean(e.private)), [false, false]);
  });
});

test('a second message during startup does not start a second turn, and Stop ends the turn', async () => {
  await withNeon(async ({ session, of, stored }) => {
    const turn = session.send('HOLD on', { engine: 'local' });
    await assert.rejects(session.send('too soon', { engine: 'local' }), /still starting/);
    await until(() => of('thought.delta').length > 0, 'thinking');
    session.cancelActive();
    await turn;

    assert.equal(stored('user').length, 1);
    assert.equal(stored('assistant')[0].error, 'Stopped.');
    assert.equal(session.getState().busy, false);
  });
});

test('the first message waits until the local engine has its tools, not just until they say connected', async () => {
  const runner = createOpenCodeRunner({ id: 'opencode', label: 'OpenCode (Local)', bin: FAKE_OPENCODE, model: 'local/default' });
  const handle = runner.start({
    prompt: 'hello',
    cwd: os.tmpdir(),
    mcpConfig: { notes: { transport: 'http', url: 'http://127.0.0.1:9/mcp', headers: {} } },
    env: { FAKE_MCP_LAG: '1' },
  });
  let reply = '';
  for await (const ev of handle.events) if (ev.type === 'text_delta') reply += ev.text;
  assert.equal(reply, 'tools-ready');
});

for (const kind of ['question', 'approval']) test(`interactive ${kind} survives history and answers only its own scope`, async () => {
  await withNeon(async ({ base, cloud, of, stored, session, send }) => {
    cloud.events = [{ type: 'user_input', id: 'native1', kind, question: 'Choose', fields: [{ key: 'q', type: 'string', options: [{ value: 'a', label: 'A' }] }], details: [] }];
    const answers = [];
    const create = session.registry.createRunner.bind(session.registry);
    session.registry.createRunner = (id) => {
      const runner = create(id);
      const start = runner.start.bind(runner);
      runner.start = (args) => ({ ...start(args), answer: async (id, body) => { answers.push({ id, body }); return true; } });
      return runner;
    };
    await send({ text: 'ask', runner: 'claude' });
    await until(() => of('ask.question').length > 0, 'question card');
    const card = of('ask.question')[0].data;
    assert.equal(session.getState().busy, true);
    const history = await (await fetch(`${base}/sessions/main/tail?n=100`)).json();
    assert.equal(history.events.find((e) => e.type === 'ask.question').data.askId, card.askId);
    const answer = async (askId, extra = {}) => {
      const r = await fetch(`${base}/chat/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ askId, answer: { q: 'a' }, choice: 'Approve', ...extra }) });
      return r.status;
    };
    assert.equal(await answer('wrong'), 409);
    assert.equal(await answer(card.askId, { conversation: 'voice' }), 409);
    assert.equal(answers.length, 0);
    assert.equal(await answer(card.askId), 200);
    assert.equal(await answer(card.askId), 409);
    assert.equal(answers.length, 1);
    assert.equal(answers[0].id, 'native1');
    assert.equal(stored('ask.answer')[0].data.outcome, kind === 'approval' ? 'approved' : 'answered');
    cloud.end();
    await until(() => !session.getState().busy, 'completion');
  });
});

test('stopping a run expires unanswered cards and refuses late answers', async () => {
  await withNeon(async ({ session, cloud, send, of, stored }) => {
    cloud.events = [{ type: 'user_input', id: 'pending', kind: 'question', question: 'Waiting?', fields: [] }];
    await send({ text: 'ask', runner: 'claude' });
    await until(() => of('ask.question').length, 'question');
    const id = stored('ask.question')[0].data.askId;
    session.cancelActive();
    await until(() => !session.getState().busy, 'stopped');
    assert.equal(stored('ask.answer')[0].data.outcome, 'expired');
    await assert.rejects(session.answerAsk(id, { answer: {} }), { status: 409 });
  });
});

test('OpenCode native question reaches Neon history and /chat/answer resumes the same local turn', async () => {
  await withNeon(async ({ base, send, session, of, stored }) => {
    await send({ text: 'Ask for a destination', runner: 'local' });
    await until(() => of('ask.question').length, 'native question');
    const card = of('ask.question')[0].data;
    assert.equal(card.fields[0].key, 'destination');
    assert.equal(session.getState().busy, true);
    const r = await fetch(`${base}/chat/answer`, { method: 'POST', headers: { 'content-type':'application/json' }, body: JSON.stringify({ askId: card.askId, answer: { destination:'there' } }) });
    assert.equal(r.status, 200);
    await until(() => !session.getState().busy, 'local completion');
    assert.equal(stored('ask.answer').length, 1);
    assert.equal(stored('assistant').at(-1).text, 'destination: there');
  }, { mode:'form' });
});

test('restart expires orphaned cards and keeps private decisions private', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-ask-restart-'));
  try {
    const first = new SessionManager({ scopeId:'main', dir });
    first.store.append({ type:'ask.question', engine:'opencode', private:true, data:{askId:'old',question:'Waiting?',fields:[]} });
    const reopened = new SessionManager({ scopeId:'main', dir });
    const result = reopened.recentEvents(10).at(-1);
    assert.equal(result.type, 'ask.answer');
    assert.equal(result.private, true);
    assert.deepEqual(result.data, {askId:'old',outcome:'expired'});
    const again = new SessionManager({ scopeId:'main', dir });
    assert.equal(again.recentEvents(10).filter((e) => e.type === 'ask.answer').length, 1);
  } finally { fs.rmSync(dir, {recursive:true,force:true}); }
});
