import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describeCron, nextCron } from '../src/schedules/cron.mjs';
import { ScheduleManager } from '../src/schedules/manager.mjs';
import { askLocal } from '../src/schedules/local-model.mjs';
import { createMorningBrief } from '../src/schedules/morning-brief.mjs';
import { createTasks, readTranscripts, redact } from '../src/schedules/tasks.mjs';
import { SessionManager } from '../src/sessions/manager.mjs';

const TZ = 'America/Chicago';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-sched-'));

async function serve(handler) {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const [status, body] = handler(req, raw ? JSON.parse(raw) : null);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); } };
}

const storedSchedules = (items) => {
  const dataDir = tmp();
  fs.writeFileSync(path.join(dataDir, 'schedules.json'), JSON.stringify({ items }));
  return dataDir;
};
const job = (id, kind, extra = {}) => ({ id, name: id, kind, everyMin: 60, scope: 'main', paused: false, lastRunAt: null, lastStatus: 'ok', lastSnippet: '', prompt: '', ...extra });

test('cron times are read in the owner time zone', () => {
  const friday = new Date('2026-12-04T14:00:00Z'); // 8:00 AM in Chicago
  assert.equal(nextCron('0 7 * * 1-5', friday, TZ).toISOString(), '2026-12-07T13:00:00.000Z');
  assert.equal(describeCron('0 7 * * 1-5'), '7:00 AM, on weekdays');
  assert.equal(describeCron('0 6,21 * * *'), '6:00 AM and 9:00 PM, every day');
});

test('a cron schedule runs once per firing time, catches up after a short outage and not after a long one', async () => {
  let runs = 0;
  const manager = () => new ScheduleManager({
    dataDir: storedSchedules([job('a', 'archive-chats', { cron: '0 7 * * *', lastRunAt: '2026-12-05T13:00:10Z' })]),
    tz: TZ,
    tasks: { 'archive-chats': async () => { runs += 1; return { ok: true, detail: 'done' }; } },
  });
  const m = manager();
  await m.tick(Date.parse('2026-12-06T12:59:00Z'));
  assert.equal(runs, 0, 'not before 7:00');
  await m.tick(Date.parse('2026-12-06T14:30:00Z'));
  assert.equal(runs, 1, 'a missed 7:00 is run within two hours');
  m.items[0].lastRunAt = '2026-12-06T14:30:00Z';
  await m.tick(Date.parse('2026-12-06T14:31:00Z'));
  assert.equal(runs, 1, 'never twice for one firing');
  await manager().tick(Date.parse('2026-12-06T20:00:00Z'));
  assert.equal(runs, 1, 'hours later it waits for the next day');
});

test('retired and unknown schedules never report ok, and the old morning question becomes the brief', async () => {
  const m = new ScheduleManager({ dataDir: storedSchedules([
    job('b-due-scan', 'due-scan'),
    job('x', 'something-new'),
    job('m', 'ask', { name: 'Morning brief', target: 'Give me my brief' }),
  ]) });
  const [due, unknown, brief] = m.list();
  assert.equal(due.lastStatus, 'off');
  assert.ok(due.retired);
  assert.equal(due.nextRunAt, null);
  assert.equal((await m.runNow('b-due-scan')).lastStatus, 'off');
  assert.equal((await m.runNow('x')).lastStatus, 'error');
  assert.equal(unknown.kind, 'something-new');
  assert.equal(brief.kind, 'brief');
});

test('a failing job says so on the phone once, again when something else breaks, and when it is back', async () => {
  const told = [];
  let answer = { ok: false, detail: 'disk is full', signature: 'disk' };
  const m = new ScheduleManager({
    dataDir: storedSchedules([job('h', 'health', { name: 'Health' }), job('r', 'memory-review')]),
    notify: async (text, urgency) => { told.push([urgency, text]); return true; },
    tasks: { health: async () => answer, 'memory-review': async () => ({ ok: true, detail: '2 waiting', notice: '2 memory note(s) waiting.' }) },
  });
  await m.runNow('h');
  await m.runNow('h');
  assert.deepEqual(told, [['high', 'Health is failing: disk is full.']]);
  answer = { ok: false, detail: 'disk is full; search is down', signature: 'disk,search' };
  await m.runNow('h');
  assert.equal(told.length, 2);
  answer = { ok: true, detail: 'All good' };
  await m.runNow('h');
  assert.deepEqual(told.at(-1), ['normal', 'Health is working again.']);
  await m.runNow('r');
  assert.deepEqual(told.at(-1), ['normal', '2 memory note(s) waiting.']);
});

test('a scheduled prompt waits for a busy chat, is stopped when it hangs and reports an engine error', async () => {
  const sent = [];
  let busy = true;
  let reply = { text: '[Engine error]', error: 'engine exploded' };
  let release = null;
  const chat = {
    getState: () => ({ busy }),
    cancelActive: () => release?.(),
    send: async (text) => { sent.push(text); if (reply === 'hang') await new Promise((r) => { release = r; }); return { assistantEvent: reply === 'hang' ? { text: '(no output)' } : reply }; },
  };
  const m = new ScheduleManager({ dataDir: storedSchedules([job('p', 'prompt', { prompt: 'check' })]), getWiredSession: () => chat, promptTimeoutMs: 20 });
  await m.runNow('p');
  assert.equal(sent.length, 0, 'nothing is typed into a running turn');
  assert.equal(m.items[0].pendingRun, true);
  busy = false;
  await m.tick();
  assert.equal(sent.length, 1);
  assert.equal(m.items[0].lastStatus, 'failing');
  assert.equal(m.items[0].lastSnippet, 'engine exploded');
  reply = 'hang';
  await m.runNow('p');
  assert.match(m.items[0].lastSnippet, /No answer within/);
});

test('the brief is built from gathered facts with one tool-free model call, and still posts when the model is down', async () => {
  const asked = [];
  const posted = [];
  let modelUp = true;
  const server = await serve((req, body) => {
    if (req.url.startsWith('/api/calendars/')) {
      return [200, [{ summary: 'Department meeting', start: { dateTime: '2026-12-07T09:00:00-06:00' } }, { summary: 'Tomorrow thing', start: { dateTime: '2026-12-08T09:00:00-06:00' } }]];
    }
    if (req.url.startsWith('/api/services/todo/get_items')) {
      return [200, { service_response: { 'todo.mine': { items: [{ summary: 'Late one', due: '2026-12-01' }, { summary: 'Today one', due: '2026-12-07' }, { summary: 'Someday' }] } } }];
    }
    asked.push(body);
    return modelUp ? [200, { choices: [{ message: { content: '<think>hm</think>Meeting at nine.' } }] }] : [500, {}];
  });
  try {
    const brief = createMorningBrief({
      cfg: { neon: { localModel: { baseUrl: `${server.url}/v1`, model: 'm' }, brief: { homeAssistant: { url: server.url, calendars: ['calendar.work'], todoLists: ['todo.mine'] } } } },
      tokenStore: { get: () => 'test-value' },
      tz: TZ,
      now: () => new Date('2026-12-07T13:00:00Z'),
      waiting: async () => ({ approvals: [], jobs: [], notes: 3 }),
    });
    const m = new ScheduleManager({
      dataDir: storedSchedules([job('m', 'brief', { name: 'Morning brief' }), job('w', 'http', { name: 'Web up', lastStatus: 'failing', lastSnippet: 'HTTP 502' })]),
      brief,
      getWiredSession: () => ({ postReply: async (t) => { posted.push(t); return true; } }),
    });
    assert.equal((await m.runNow('m')).lastStatus, 'ok');
    const facts = asked[0].messages[1].content;
    assert.equal(asked[0].tools, undefined);
    for (const part of ['9:00 AM Department meeting', 'Late one', 'Today one', '1 more open on mine', 'Web up: HTTP 502', 'review: 3']) assert.ok(facts.includes(part), part);
    assert.ok(!facts.includes('Tomorrow thing'));
    assert.match(posted[0], /Meeting at nine\./);
    assert.doesNotMatch(posted[0], /hm/);

    modelUp = false;
    const down = await m.runNow('m');
    assert.equal(down.lastStatus, 'failing');
    assert.match(posted[1], /Department meeting/);
    assert.doesNotMatch(down.lastSnippet, /meeting/i, 'the status carries no calendar text');
  } finally {
    server.close();
  }
});

function writeChat(dataDir, scope, events, state = {}) {
  const dir = path.join(dataDir, 'sessions', scope);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), events.map((e, i) => JSON.stringify({ seq: i + 1, ts: '2026-12-05T10:00:00Z', ...e })).join('\n'));
}
const turn = (ask, answer, engine = 'cloud', extra = {}) => [{ type: 'user', text: ask, ...extra }, { type: 'assistant', engine, text: answer, ...extra }];
const registry = { getSpec: (id) => ({ tier: id === 'cloud' ? 'frontier' : 'local' }), list: () => [] };

test('chat archiving leaves out private, document, scheduled and failed turns while keeping ordinary local turns and stripping credentials', async () => {
  const dataDir = tmp();
  const fake = `sk-${'a1'.repeat(14)}`;
  writeChat(dataDir, 'main', [
    ...turn(`use ${fake} please`, 'kept answer'),
    ...turn('private question', 'x', 'cloud', { private: true }),
    ...turn('private local question', 'x', 'local', { private: true }),
    ...turn('ordinary local question', 'kept local answer', 'local'),
    ...turn('[Scheduled: thing] go', 'x'),
    { type: 'user', text: 'broken question' }, { type: 'assistant', engine: 'cloud', text: 'x', error: 'boom' },
  ]);
  writeChat(dataDir, 'writing', turn('writing question', 'x'));
  writeChat(dataDir, 'doc-0123456789abcdef01234567', turn('hashed doc question', 'x'));
  writeChat(dataDir, 'proj-closed', turn('closed question', 'x'));
  writeChat(dataDir, 'other', turn('now private', 'x'), { localOnly: true });
  const projectRegistry = { get: (id) => (id === 'closed' ? { localOnly: true } : null) };

  const [only, ...rest] = readTranscripts({ dataDir, projectRegistry, registry });
  assert.equal(rest.length, 0);
  assert.match(only.text, /kept answer/);
  assert.match(only.text, /kept local answer/);
  assert.doesNotMatch(only.text, /private question|private local question|hashed doc question|Scheduled|broken question/);
  assert.ok(!only.text.includes(fake));
  assert.equal(redact('postgres://u:hunter22hunter@db/x'), 'postgres://u:***@db/x');

  const archived = [];
  const tasks = createTasks({ cfg: { neon: {} }, dataDir, projectRegistry, registry, memoryClient: { curator: async (op, body) => { archived.push([op, body.name]); return { ok: true }; } } });
  assert.match((await tasks['archive-chats']()).detail, /Saved 1/);
  assert.match((await tasks['archive-chats']()).detail, /Nothing new/);
  assert.equal(archived.length, 1);
});

test('distilled notes are filed under the chat\'s project and a waiting note is not proposed again', async () => {
  const dataDir = tmp();
  writeChat(dataDir, 'proj-shop', turn('how do we deploy', 'like this'));
  writeChat(dataDir, 'zeta', turn('and again', 'sure'));
  const notes = [{ title: 'Shop deploy procedure', body: 'Back up, then deploy.', kind: 'procedure', scope: 'global' },
    { title: 'Already-waiting note.', body: 'x', kind: 'fact', scope: 'global' }];
  const server = await serve(() => [200, { choices: [{ message: { content: JSON.stringify({ notes }) } }] }]);
  const proposed = [];
  try {
    const tasks = createTasks({
      cfg: { neon: { localModel: { baseUrl: `${server.url}/v1` } } }, dataDir, registry,
      memoryClient: { pendingTitles: async () => ['Already waiting note'], propose: async (n) => { proposed.push(n); return { ok: true }; } },
    });
    assert.equal((await tasks['distill-sessions']()).detail, 'Read 2 conversation(s), proposed 1 note(s), skipped 3 already waiting.');
    assert.equal(proposed[0].scope, 'project:shop');
    assert.equal((await tasks['distill-sessions']()).detail, 'No finished conversation to read.');
  } finally {
    server.close();
  }
});

test('a switched-off local model is named in the failure', async () => {
  const server = await serve(() => [200, {}]);
  server.close();
  await assert.rejects(askLocal({ baseUrl: server.url }, 's', 'u'), /local model is not reachable/);
});

test('re-index reports ok only when the indexer took the request', async () => {
  const run = (reindex) => createTasks({ cfg: { neon: { memory: { reindex } } }, dataDir: tmp(), wait: async () => {} })['index-vault']();
  assert.equal((await run({ request: ['true'], pending: ['false'] })).ok, true);
  assert.equal((await run({ request: ['true'], pending: ['true'] })).ok, false);
  assert.equal((await run({ request: [], pending: [] })).ok, false);
});

test('Private-mode messages are not handed to a cloud engine afterwards', async () => {
  const prompts = [];
  const runner = (id) => ({
    tier: id === 'cloud' ? 'frontier' : 'local',
    start: ({ prompt }) => {
      prompts.push([id, prompt]);
      return { cancel: () => {}, steer: () => false, events: (async function* () { yield { type: 'text_delta', text: `answer from ${id}` }; })() };
    },
  });
  const chat = new SessionManager({
    scopeId: 'main',
    dir: tmp(),
    registry: { ...registry, createRunner: runner },
    router: { pick: ({ localOnly }) => ({ engineId: localOnly ? 'local' : 'cloud' }), recordUse: () => {} },
    mcpResolver: { resolveFor: () => ({}) },
  });
  chat.setPreferences({ localOnly: true });
  await chat.send('secret thing');
  chat.setPreferences({ localOnly: false });
  assert.equal(await chat.postReply('**Morning brief**'), true);
  await chat.send('hello');
  const [, cloudPrompt] = prompts.at(-1);
  assert.doesNotMatch(cloudPrompt, /secret thing|answer from local/);
  assert.match(cloudPrompt, /Morning brief/);
  assert.equal(chat.store.query({ includePrivate: false }).items.some((i) => /secret/.test(i.text)), false);
});
