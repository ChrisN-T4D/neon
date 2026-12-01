// The gateway consults the projects fence (core/projects/fence.mjs) for every call, after the pipeline fence: a main-chat write_file into a
// project's repo is refused with the fence's reason (mode on), and nothing is asked or written; with no fence, or the fence saying null, it runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../core/gateway/gateway.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';
import { createProjectFence } from '../core/projects/fence.mjs';

function world(projectFence) {
  const wrote = [];
  const devices = { known: () => ['mainhost', 'neon'], runCommand: async () => ({ ok: true, code: 0, output: 'ran' }), writeFile: async (d, p, c) => { wrote.push([d, p]); return { ok: true }; } };
  const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwfence-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x' }) });
  const gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: () => {}, home: '/home/neon', projectFence });
  return { gw, wrote };
}
const PROJECTS = [{ id: 'rental', name: 'Rental', home: { device: 'mainhost', path: '/home/owner/mre-custom' }, worktrees: [], otherRepos: [], folders: [] }];

test('mode on: a main-chat write into a project repo is refused by the gateway with the project named', async () => {
  const fence = createProjectFence({ registry: { list: () => PROJECTS }, mode: () => 'on', shadowFile: join(mkdtempSync(join(tmpdir(), 'gwfence-')), 's.jsonl') });
  const { gw, wrote } = world(fence);
  await assert.rejects(gw.call('write_file', { device: 'mainhost', path: '/home/owner/mre-custom/x.md', content: 'hi' }, { user: 'claude', class: 'cloud' }), /refused: .*in the Rental project/);
  assert.deepEqual(wrote, []);
});

test('a project session is not fenced: the same call goes on to the tool (which asks or writes by its own rules)', async () => {
  const fence = createProjectFence({ registry: { list: () => PROJECTS }, mode: () => 'on', shadowFile: join(mkdtempSync(join(tmpdir(), 'gwfence-')), 's.jsonl') });
  const { gw } = world(fence);
  const r = await gw.call('write_file', { device: 'mainhost', path: '/home/owner/mre-custom/x.md', content: 'hi' }, { user: 'claude', class: 'cloud', projectSession: 'proj-rental' }).catch((e) => e);
  assert.doesNotMatch(String(r?.message ?? r?.text ?? r ?? ''), /in the Rental project/);
});
