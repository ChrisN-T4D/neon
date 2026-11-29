import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ChatManager } from '../core/chat/manager.mjs';
import { NEON_COMMANDS, usableCommands, matchCommand, CommandCache, CLAUDE_UNUSABLE } from '../core/chat/commands.mjs';
import { translate } from '../core/engines/runners/claude.mjs';

const ctx = {}; runInNewContext(readFileSync(new URL('../web/slash-menu.js', import.meta.url), 'utf8'), ctx); const slashGroups = (d, t) => JSON.parse(JSON.stringify(ctx.neonSlashMenu.slashGroups(d, t))); // plain arrays: the vm context has its own Array

test('Neon\'s own commands are the seven the shell handles itself (job, fix and brainstorm start pipeline work)', () => {
  assert.deepEqual(NEON_COMMANDS.map((c) => c.name), ['new', 'recover', 'student', 'authorize', 'job', 'fix', 'brainstorm']);
  for (const c of NEON_COMMANDS) assert.ok(c.about.length > 10, c.name);
});

test('usableCommands keeps only what works from the chat: no tool-needing Claude built-ins, no Neon names, no junk', () => {
  const raw = ['compact', 'context', 'cost', 'init', 'review', 'security-review', 'new', 'authorize', '/release-notes', 'my-plugin:deploy', 'bad name', '', '../x', 'compact'];
  assert.deepEqual(usableCommands('claude-code', raw), ['compact', 'context', 'cost', 'my-plugin:deploy', 'release-notes']);
  assert.ok(CLAUDE_UNUSABLE.has('init') && CLAUDE_UNUSABLE.has('review'));
  assert.deepEqual(usableCommands('opencode', ['init', 'review', 'team/x']), ['init', 'review'], 'the Claude list of unusable built-ins does not apply to other engines');
  assert.deepEqual(usableCommands('claude-code', 'nope'), []);
});

test('matchCommand: only a listed command at the very start, never a Neon command, arguments kept', () => {
  const list = ['compact', 'cost', 'p:deploy'];
  assert.deepEqual(matchCommand('/compact', list), { name: 'compact', args: '' });
  assert.deepEqual(matchCommand('  /compact keep the plan  ', list), { name: 'compact', args: 'keep the plan' });
  assert.deepEqual(matchCommand('/p:deploy staging', list), { name: 'p:deploy', args: 'staging' });
  assert.equal(matchCommand('what does /compact do?', list), null);
  assert.equal(matchCommand('/compacting', list), null);
  assert.equal(matchCommand('/new', ['new']), null, 'Neon commands are never passed through');
  assert.equal(matchCommand('/init', list), null);
});

test('CommandCache keeps the latest usable list per engine on disk and reloads it', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'cmds-')), 'engine-commands.json');
  const c = new CommandCache({ file, now: () => Date.parse('2026-11-22T22:00:00Z') });
  assert.deepEqual(c.list().engines, {}, 'an engine never run is absent');
  assert.equal(c.update('claude-code', ['cost', 'init', 'compact']), true);
  assert.equal(c.update('claude-code', ['compact', 'cost']), false, 'same list: no change');
  assert.equal(c.update('mystery', ['x']), false);
  assert.deepEqual(c.get('claude-code'), ['compact', 'cost']);
  const again = new CommandCache({ file });
  assert.deepEqual(again.list().engines['claude-code'], { commands: ['compact', 'cost'], seenAt: '2026-11-22T22:00:00.000Z' });
  assert.equal(again.list().neon, NEON_COMMANDS);
});

test('the Claude runner passes the init message\'s slash_commands on run.started', () => {
  const emit = (type, data) => ({ type, data });
  const [ev] = translate({ type: 'system', subtype: 'init', model: 'm', session_id: 's', slash_commands: ['compact', 'cost'] }, emit);
  assert.deepEqual(ev.data.commands, ['compact', 'cost']);
  const [plain] = translate({ type: 'system', subtype: 'init', session_id: 's' }, emit);
  assert.equal('commands' in plain.data, false);
});

function setup({ defaultRunner = 'claude-code' } = {}) {
  const log = []; let seq = 0; const prompts = [];
  const publish = (_s, ev) => { const e = { ...ev, seq: ++seq }; log.push(e); return e; };
  const fake = (id, commands) => () => ({
    id, klass: 'cloud', supportsSteer: true,
    start: ({ prompt }) => { prompts.push({ id, prompt }); return { id: 'r', steer() {}, cancel() {}, events: (async function* () { yield { v: 1, type: 'run.started', data: { runner: id, thread: `t-${id}`, ...(commands ? { commands } : {}) } }; yield { v: 1, type: 'run.finished', data: { reason: 'done' } }; })() }; },
  });
  const dir = mkdtempSync(join(tmpdir(), 'slash-'));
  const mgr = new ChatManager({ publish, history: () => log, runnerFactories: { 'claude-code': fake('claude-code', ['compact', 'cost', 'init']), codex: fake('codex') }, defaultRunner, persona: 'p', dir, cwd: '/tmp', brief: async () => ({ text: 'b', openQuestions: [] }) });
  const settle = async () => { for (let i = 0; i < 100 && mgr.run; i++) await new Promise((r) => setTimeout(r, 10)); };
  return { mgr, log, prompts, settle, dir };
}

test('the manager learns the list from run.started, keeps it out of the chat log, and sends a listed command bare', async () => {
  const { mgr, log, prompts, settle, dir } = setup();
  await mgr.send('hello', { runner: 'claude-code', clientContext: { surface: 'phone-app' } }); await settle();
  assert.ok(log.filter((e) => e.type === 'run.started').every((e) => !('commands' in e.data)), 'the list is not written into every turn of the log');
  assert.deepEqual(mgr.listCommands().engines['claude-code'].commands, ['compact', 'cost'], 'init is dropped: it needs tools the chat does not give Claude');
  assert.ok(existsSync(join(dir, 'engine-commands.json')));
  assert.notEqual(prompts[0].prompt, 'hello', 'an ordinary message carries the time line and screen note');
  await mgr.send('/compact keep the plan', { runner: 'claude-code', clientContext: { surface: 'phone-app' } }); await settle();
  assert.equal(prompts[1].prompt, '/compact keep the plan', 'a command reaches the CLI as the whole message');
  await mgr.send('/init', { runner: 'claude-code' }); await settle();
  assert.notEqual(prompts[2].prompt, '/init', 'an unusable command is just text, with the usual context');
  assert.ok(JSON.parse(readFileSync(join(dir, 'engine-commands.json'), 'utf8'))['claude-code'].commands.includes('cost'));
});

test('on Auto, a command only one engine has goes to that engine', async () => {
  const { mgr, prompts, settle } = setup({ defaultRunner: 'codex' });
  await mgr.send('hi', { runner: 'claude-code' }); await settle(); // Claude reports its list
  mgr.routing = () => ({}); mgr.roles = () => null;
  await mgr.send('/cost', { runner: 'auto' }).catch(() => {}); await settle();
  assert.equal(prompts.at(-1).id, 'claude-code'); assert.equal(prompts.at(-1).prompt, '/cost');
});

test('the composer list: filters by what is typed, Neon first, engines labelled as passing through', () => {
  const data = { neon: NEON_COMMANDS, engines: { 'claude-code': { commands: ['compact', 'context', 'cost'] } } };
  assert.deepEqual(slashGroups(data, '/').map((g) => g.label), ['Neon', 'Claude Code (passes through)']);
  assert.deepEqual(slashGroups(data, '/co').flatMap((g) => g.items.map((i) => i.name)), ['recover', 'compact', 'context', 'cost'], 'two or more letters also match inside a name');
  assert.deepEqual(slashGroups(data, '/c').flatMap((g) => g.items.map((i) => i.name)), ['compact', 'context', 'cost'], 'one letter matches the start only');
  assert.deepEqual(slashGroups(data, '/st').flatMap((g) => g.items.map((i) => i.name)), ['student', 'brainstorm', 'cost'], 'a longer query also matches inside a name');
  assert.deepEqual(slashGroups(data, '/new please'), [], 'closed once arguments start');
  assert.deepEqual(slashGroups(data, 'hello /'), []);
  assert.deepEqual(slashGroups(null, '/'), []);
});
