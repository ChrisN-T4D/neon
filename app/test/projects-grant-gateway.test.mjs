// The gateway runs a risky run_command without a card only under a project grant that covers it (core/projects/grants.mjs): the same command
// from the main chat, or one that leaves the repo, still raises an approval card, and the walls are checked first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createProjectGrants } from '../core/projects/grants.mjs';

const P = { rental: { id: 'rental', name: 'Rental', status: 'active', home: { device: 'remote1', path: '/home/owner/mre-custom' }, worktrees: [], otherRepos: [] } };
function world() {
  const ran = [];
  const devices = { known: () => ['remote1', 'neon'], homeOf: () => '/home/owner', runCommand: async (d, c, o) => { ran.push({ d, c, approved: !!o?.approved }); return { ok: true, code: 0, output: 'done' }; } };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'grantgw-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  const grants = createProjectGrants({ file: join(mkdtempSync(join(tmpdir(), 'grantgw-')), 'g.json'), registry: { get: (id) => P[id] ?? null } });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: () => {}, home: '/home/neon', projectGrants: grants });
  return { gw, ran, grants };
}
const PROJ = { user: 'claude', class: 'cloud', projectSession: 'proj-rental' };
const CMD = 'cd /home/owner/mre-custom && npm install';

test('with the repo grant on, a project conversation\'s command inside the repo runs without a card', async () => {
  const w = world(); w.grants.grant('rental', { hours: 1 });
  const r = await w.gw.call('run_command', { device: 'remote1', command: CMD }, PROJ);
  assert.match(r.text, /Ran under the Rental repo grant: no card/); assert.equal(r.ev, undefined);
  assert.deepEqual(w.ran, [{ d: 'remote1', c: CMD, approved: true }]);
});

test('the same command asks without the grant, from the main chat, or when it reaches outside the repo', async () => {
  // A raised card pauses that engine until the user answers, so each case gets its own world.
  const ask = async (grant, cmd, who) => { const w = world(); if (grant) w.grants.grant('rental', { hours: 1 }); const r = await w.gw.call('run_command', { device: 'remote1', command: cmd }, who); return { card: !!r.ev, ran: w.ran.length }; };
  assert.deepEqual(await ask(false, CMD, PROJ), { card: true, ran: 0 }, 'no grant: a card');
  assert.deepEqual(await ask(true, CMD, { user: 'claude', class: 'cloud' }), { card: true, ran: 0 }, 'main chat: a card');
  assert.deepEqual(await ask(true, 'cd /home/owner/mre-custom && cp a /home/owner/elsewhere/b', PROJ), { card: true, ran: 0 }, 'outside the repo: a card');
  assert.deepEqual(await ask(true, 'cd /home/owner/mre-custom && git push', PROJ), { card: true, ran: 0 }, 'a push: a card');
});
