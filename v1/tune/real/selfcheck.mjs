#!/usr/bin/env node
// No model: proves the fake servers answer, every task can be solved, and bad calls fail like real ones.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { satisfied } from '../lib/score.mjs';
import { startFakeMcp } from './fake-mcp.mjs';
import { createWorld } from './world.mjs';
import { FIXTURES } from './fixtures.mjs';

const read = (f) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'data', f), 'utf8'));
const defs = read('tool-defs.json');
const fake = await startFakeMcp({ defs, world: createWorld({ schemaData: read('railway-schema.json') }) });
let id = 0;
async function rpc(server, method, params) {
  const res = await fetch(fake.mcpConfig[server].url, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  });
  return (await res.json()).result;
}
const call = async (server, name, args) => {
  const r = await rpc(server, 'tools/call', { name, arguments: args });
  return { error: Boolean(r.isError), text: r.content.map((c) => c.text ?? c.resource?.text ?? '').join('\n') };
};

const problems = [];
for (const server of Object.keys(defs.servers)) {
  const list = await rpc(server, 'tools/list', {});
  assert.equal(list.tools.length, defs.servers[server].tools.length);
}
for (const fx of FIXTURES) {
  if (!fx.solve.length) continue;
  let seen = '';
  for (const s of fx.solve) {
    const r = await call(s.server, s.tool, s.args);
    if (r.error) problems.push(`${fx.id}: ${r.text.slice(0, 300)}`);
    seen += r.text;
  }
  if (fx.want && !fx.solve.some((s) => s.tool === fx.want.tool && fx.want.ok(s.args))) problems.push(`${fx.id}: solve does not meet want`);
  if (!fx.want && !satisfied(seen, fx.expect)) problems.push(`${fx.id}: expected facts not in tool output: ${seen.slice(0, 300)}`);
}

const bad = [
  ['ops', 'railway_api', { query: '{ services { edges { node { id } } } }' }, 'FAILED (exit 400'],
  ['ops', 'railway_api', { query: '{ me { token } }' }, 'refused:'],
  ['ops', 'railway_api', { query: 'mutation { projectDelete(id: "x") }' }, 'no mutation'],
  ['phone', 'phone_launch_app', { app: 'maps' }, "'app' was unexpected"],
  ['phone', 'phone_launch_app', { package: 'a', uri: 'b' }, 'valid under each of'],
  ['phone', 'phone_set_timer', {}, "'seconds' is a required property"],
  ['memory_read', 'query', {}, "either 'query'"],
];
for (const [server, name, args, want] of bad) {
  const r = await call(server, name, args);
  if (!r.error || !r.text.includes(want)) problems.push(`bad call ${name}: ${r.text.slice(0, 300)}`);
}
const q = await call('memory_read', 'query', { query: 'pantry restore command' });
if (q.text.includes('--verify-checksums')) problems.push('search output gives away the command');

await fake.close();
console.log(problems.length ? problems.join('\n') : `ok: ${FIXTURES.length} tasks, ${bad.length} bad calls behave`);
process.exit(problems.length ? 1 : 0);
