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
import { buildDistillSystem, chunkTranscript, createTasks, parseNotes, projectWing, readTranscripts, redact } from '../src/schedules/tasks.mjs';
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

test('distilled notes are filed under the chat\'s project and a waiting note is not filed again', async () => {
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
      memoryClient: { pendingTitles: async () => ['Already waiting note'], noteTitles: async () => [], file: async (n) => { proposed.push(n); return { ok: true, filed: true }; } },
    });
    assert.equal((await tasks['distill-sessions']()).detail, 'Read 2 conversation(s), filed 1 note(s), skipped 3 already known.');
    assert.equal(proposed[0].scope, 'project:shop');
    assert.equal((await tasks['distill-sessions']()).detail, 'No finished conversation to read.');
  } finally {
    server.close();
  }
});

test('the distill skips titles already in the vault, carries on past a refused note, and stops if the service cannot file', async () => {
  const dataDir = tmp();
  writeChat(dataDir, 'proj-shop', turn('how do we deploy', 'like this'));
  const notes = [{ title: 'Already in the vault', body: 'x', kind: 'fact', scope: 'global' },
    { title: 'Refused one', body: 'y', kind: 'fact', scope: 'global' },
    { title: 'Good one', body: 'z', kind: 'fact', scope: 'global' }];
  const server = await serve(() => [200, { choices: [{ message: { content: JSON.stringify({ notes }) } }] }]);
  const sent = [];
  let down = true;
  try {
    const tasks = createTasks({
      cfg: { neon: { localModel: { baseUrl: `${server.url}/v1` } } }, dataDir, registry,
      memoryClient: {
        pendingTitles: async () => [],
        noteTitles: async () => ['Already in the vault.'],
        file: async (n) => {
          if (down) return { ok: false, error: 'unknown curator operation file' };
          sent.push(n.title);
          return n.title === 'Refused one' ? { ok: true, filed: false, refused: 'looks like a secret' } : { ok: true, filed: true };
        },
      },
    });
    const failed = await tasks['distill-sessions']();
    assert.equal(failed.ok, false);
    assert.match(failed.detail, /did not take a note: unknown curator operation file/);

    down = false; // the chat was not marked as read, so the next run takes it again
    const out = await tasks['distill-sessions']();
    assert.equal(out.detail, 'Read 1 conversation(s), filed 1 note(s), skipped 1 already known, 1 refused by the secret or scope check.');
    assert.deepEqual(sent, ['Refused one', 'Good one']);
  } finally {
    server.close();
  }
});

test('chunked local distill reads past 24k chars, validates palace wing/room, and re-reads legacy truncated long chats', async () => {
  const taxonomy = {
    wings: ['neon', 'horde', 'lab'],
    rooms: ['memory', 'going-live', 'backups', 'access'],
    by_wing: {
      neon: [{ room: 'memory' }, { room: 'going-live' }, { room: 'access' }],
      horde: [{ room: 'going-live' }, { room: 'backups' }],
      lab: [{ room: 'backups' }, { room: 'access' }],
    },
  };

  assert.equal(projectWing('proj-horde-store', taxonomy), 'horde');
  assert.equal(projectWing('proj-neon', taxonomy), 'neon');
  assert.match(buildDistillSystem(taxonomy), /- neon: memory, going-live, access/);

  const parsed = parseNotes(JSON.stringify({
    notes: [
      { title: 'Valid note', body: 'Fact one.', kind: 'decision', scope: 'project:neon', wing: 'neon', room: 'memory' },
      { title: 'Invented room', body: 'Fact two. Suggested new room: telemetry', kind: 'fact', scope: 'global', wing: 'bogus', room: 'made-up-room' },
      { title: 'Cross-wing room', body: 'Fact three.', kind: 'procedure', scope: 'project:neon', wing: 'neon', room: 'backups' },
    ],
  }), { max: 5, taxonomy, defaultWing: 'neon' });
  assert.equal(parsed[0].wing, 'neon');
  assert.equal(parsed[0].room, 'memory');
  assert.equal(parsed[1].wing, 'neon', 'invalid wing falls back to project wing');
  assert.equal(parsed[1].room, undefined, 'invented room is omitted rather than guessed');
  assert.equal(parsed[2].wing, 'neon');
  assert.equal(parsed[2].room, 'backups', 'existing room name can link across wings');

  // Build a >24k transcript where the durable fact is near the end (past the old 24k slice)
  const dataDir = tmp();
  const filler = 'x'.repeat(6000);
  const longEvents = [
    ...turn('part 1', filler),
    ...turn('part 2', filler),
    ...turn('part 3', filler),
    ...turn('part 4', filler),
    ...turn('tail decision', 'TAIL_MARKER: always scope recall to vault only'),
  ];
  writeChat(dataDir, 'proj-neon', longEvents);
  writeChat(dataDir, 'proj-lab-ops', turn('short chat', 'already read under v1'));

  const allTranscripts = readTranscripts({ dataDir, registry });
  const longT = allTranscripts.find((t) => t.scope === 'proj-neon');
  const shortT = allTranscripts.find((t) => t.scope === 'proj-lab-ops');
  assert.ok(longT.text.length > 24_000);
  assert.ok(shortT.text.length <= 24_000);

  const chunks = chunkTranscript(longT.text, { chunkChars: 10_000 });
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.some((c) => c.includes('TAIL_MARKER')));
  assert.ok(chunks[0].includes('[Part 1 of '));

  // Pre-seed legacy v1 string hashes in distill.json: short chat should be skipped, long chat must be re-read
  const crypto = await import('node:crypto');
  const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
  fs.mkdirSync(path.join(dataDir, 'schedule-state'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'schedule-state', 'distill.json'), JSON.stringify({
    [shortT.name]: h(shortT.text),
    [longT.name]: h(longT.text),
  }));

  const seenPrompts = [];
  const server = await serve((req, body) => {
    const userMsg = body.messages[1].content;
    seenPrompts.push(userMsg);
    const notes = userMsg.includes('TAIL_MARKER')
      ? [{ title: 'Scope recall to vault', body: 'Automatic recall queries only vault.', kind: 'decision', scope: 'global', wing: 'neon', room: 'memory' }]
      : [];
    return [200, { choices: [{ message: { content: JSON.stringify({ notes }) } }] }];
  });
  const proposed = [];
  try {
    const tasks = createTasks({
      cfg: { neon: { localModel: { baseUrl: `${server.url}/v1` } } },
      dataDir,
      registry,
      memoryClient: {
        curator: async (op) => (op === 'palace' ? { ok: true, data: taxonomy } : { ok: false }),
        pendingTitles: async () => [],
        noteTitles: async () => [],
        file: async (n) => { proposed.push(n); return { ok: true, filed: true }; },
      },
    });
    const out = await tasks['distill-sessions']({ chunkChars: 10_000 });
    assert.equal(out.ok, true);
    assert.match(out.detail, /Read 1 conversation\(s\), filed 1 note\(s\)/);
    assert.ok(seenPrompts.length >= 3, 'long chat was read across multiple chunks');
    assert.ok(seenPrompts.some((p) => p.includes('TAIL_MARKER')), 'tail past 24k reached the local model');
    assert.equal(proposed.length, 1);
    assert.equal(proposed[0].scope, 'project:neon');
    assert.equal(proposed[0].wing, 'neon');
    assert.equal(proposed[0].room, 'memory');

    // Second run skips both chats now that long chat is recorded as v2
    const again = await tasks['distill-sessions']({ chunkChars: 10_000 });
    assert.equal(again.detail, 'No finished conversation to read.');
  } finally {
    server.close();
  }
});

test('distill-long-archives backfills long vault archives while skipping writing and localOnly scopes', async () => {
  const taxonomy = {
    wings: ['neon', 'teaching'],
    rooms: ['memory', 'courses'],
    by_wing: { neon: [{ room: 'memory' }], teaching: [{ room: 'courses' }] },
  };
  const dataDir = tmp();
  const bigBody = `---\nsource: neon-chat\nchat: proj-neon\ndate: 2026-11-15\n---\n\n## Conversation\n\n**Owner** (10:00):\n\n${'a'.repeat(25_000)}\n\n**Neon** (10:01):\n\nARCHIVE_FACT`;
  const closedBody = `---\nsource: neon-chat\nchat: proj-grading\ndate: 2026-11-15\n---\n\n## Conversation\n\n${'b'.repeat(25_000)}`;
  const server = await serve((req, body) => {
    const notes = body.messages[1].content.includes('ARCHIVE_FACT')
      ? [{ title: 'Backfilled fact', body: 'Found past 24k in old archive.', kind: 'fact', scope: 'project:neon', wing: 'neon', room: 'memory' }]
      : [];
    return [200, { choices: [{ message: { content: JSON.stringify({ notes }) } }] }];
  });
  const proposed = [];
  try {
    const tasks = createTasks({
      cfg: { neon: { localModel: { baseUrl: `${server.url}/v1` } } },
      dataDir,
      projectRegistry: { get: (id) => (id === 'grading' ? { localOnly: true } : null) },
      registry,
      memoryClient: {
        curator: async (op, body) => {
          if (op === 'palace') return { ok: true, data: taxonomy };
          if (op === 'archives') return { ok: true, data: { archives: [
            { name: '2026-11-15-old-short', bytes: 5000 },
            { name: '2026-11-15-old-neon', bytes: bigBody.length },
            { name: '2026-11-15-old-grading', bytes: closedBody.length },
          ] } };
          if (op === 'archive-read') return { ok: true, data: { name: body.name, text: body.name.includes('grading') ? closedBody : bigBody } };
          return { ok: false };
        },
        pendingTitles: async () => [],
        noteTitles: async () => [],
        file: async (n) => { proposed.push(n); return { ok: true, filed: true }; },
      },
    });
    const res = await tasks['distill-long-archives']({ chunkChars: 12_000 });
    assert.equal(res.ok, true);
    assert.match(res.detail, /Backfilled 1 long chat\(s\), filed 1 note\(s\)/);
    assert.equal(proposed[0].wing, 'neon');
    assert.equal(proposed[0].room, 'memory');
    assert.equal(proposed[0].sources, '_chat-archive/2026-11-15-old-neon.md');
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

test('parseNotes recovers complete note objects when local model JSON truncates mid-array', () => {
  const taxonomy = { wings: ['neon'], rooms: ['memory', 'testing'], by_wing: { neon: [{ room: 'memory' }, { room: 'testing' }] } };
  const truncated = '{"notes":[{"title":"First note","body":"Complete body one.","kind":"fact","scope":"project:neon","wing":"neon","room":"memory"},{"title":"Second note","body":"Complete body two.","kind":"rule","scope":"global","wing":"neon","room":"testing"},{"title":"Cut off","body":"trunc';
  const notes = parseNotes(truncated, { max: 3, taxonomy });
  assert.equal(notes.length, 2);
  assert.equal(notes[0].title, 'First note');
  assert.equal(notes[0].wing, 'neon');
  assert.equal(notes[0].room, 'memory');
  assert.equal(notes[1].title, 'Second note');
  assert.equal(notes[1].room, 'testing');
});
