// Desktop control and the CAD module through the gateway (ported from the live shell's gateway tests).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDevices } from '../devices/devices.mjs';
import { createGateway } from '../core/gateway/gateway.mjs';
import { classify } from '../core/policy/classify.mjs';
import { Asks, createExecutor } from '../core/chat/asks.mjs';

function world({ ranWith = [] } = {}) {
  const audit = [];
  const devices = { known: () => ['box1', 'box2'], runCommand: async (d, c, o) => { ranWith.push({ d, c, o }); return { ok: true, code: 0, output: `ran: ${c}\nHA_TOKEN=abcdefghijklmnopqrstuv` }; }, readFile: async (d, p) => `contents of ${p}`, listDir: async () => 'a\nb', writeFile: async (d, p, c) => ({ undoId: 'u-1', backedUp: true, bytes: c.length }), undoWrite: async () => ({ restored: '/x', from: '/b' }) };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'gwasks-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true,
    check: (a) => { if (!['run_command', 'write_file', 'read_file', 'list_dir'].includes(a.tool)) throw Object.assign(new Error('no'), { tool: true }); return { tool: a.tool, args: a.args, caller: a.caller }; }, say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: '/home/alex' });
  return { gw, asks, audit, ranWith };
}

const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };

test('cad_build validates its arguments and runs the CAD tool on the PC; cad_look sends the preview to the local vision model', async () => {
  const ops = []; const seen = [];
  const devices = { known: () => ['my-pc'], nodeOp: async (d, op, args) => { ops.push({ d, op, args }); if (/ToBase64String/.test(args.cmd)) return { code: 0, stdout: `${'iVBORw0KGgo'.repeat(400)}\n`, stderr: '' }; return { code: 0, stdout: '{"ok":true,"part":"bracket"}\n', stderr: '' }; } };
  const audit = []; const gw = createGateway({ devices, ha: null, upstreams: {}, asks: null, audit: (e) => audit.push(e), home: '/home/alex', cad: { device: 'my-pc', dir: 'C:\\Users\\alex\\cad' }, vision: async (img, q) => { seen.push({ len: img.length, q }); return 'an L-shaped bracket with four holes'; } });
  const r = await gw.call('cad_build', { action: 'build', part: 'bracket', set: { width: 60, hole_d: '6.5', rounded: true } }, cloud);
  assert.match(r.text, /"ok":true/); assert.equal(ops[0].op, 'run'); assert.equal(ops[0].d, 'my-pc');
  assert.equal(ops[0].args.cmd, "& 'C:\\Users\\alex\\cad\\.venv\\Scripts\\python.exe' 'C:\\Users\\alex\\cad\\cadtool.py' 'build' 'bracket' '--set' 'width=60' '--set' 'hole_d=6.5' '--set' 'rounded=true'");
  await gw.call('cad_build', { action: 'list' }, cloud); assert.match(ops.at(-1).args.cmd, /'list'$/);
  for (const bad of [{ action: 'build', part: "x'; calc; '" }, { action: 'build', part: '../x' }, { action: 'build' }, { action: 'build', part: 'p', set: { 'a b': 1 } }, { action: 'build', part: 'p', set: { w: "1'; calc" } }, { action: 'build', part: 'p', set: { w: '$(calc)' } }, { action: 'erase', part: 'p' }]) await assert.rejects(() => gw.call('cad_build', bad, cloud), (e) => e.tool, JSON.stringify(bad));
  assert.equal(ops.length, 2, 'rejected calls never reached the node');
  const l = await gw.call('cad_look', { part: 'bracket', question: 'holes centered?' }, cloud); assert.match(l.text, /bracket/); assert.equal(seen[0].q, 'holes centered?'); assert.ok(seen[0].len > 2000);
  await assert.rejects(() => gw.call('cad_look', { part: "a'b" }, cloud), (e) => e.tool);
  const noPc = createGateway({ devices: { known: () => ['box1'] }, ha: null, upstreams: {}, asks: null, home: '/home/alex', cad: { device: 'my-pc', dir: 'C:\\Users\\alex\\cad' } });
  await assert.rejects(() => noPc.call('cad_build', { action: 'list' }, cloud), /not paired/);
});

test('desktop through the gateway: the local model looks directly, a cloud engine only through a card; acting is ONE approval card listing every step, then runs in order and stops at a failure', async () => {
  const ran = []; const devices = { nodeOp: async () => ({}), known: () => ['my-pc'], hasCap: (d, c) => d === 'my-pc' && c === 'desktop', desktop: async (d, argv) => { ran.push(argv.join(' ')); if (argv[0] === 'type') throw new Error('element not found'); return `ok ${argv[0]}`; } };
  let gw; const asks = new Asks({ dir: mkdtempSync(join(tmpdir(), 'dsk-')), executor: createExecutor({ actions: {}, ha: { todos: [] }, board: async () => 'x', extra: { gateway_call: { followUp: true, check: (a) => ({ tool: a.tool, args: a.args, caller: a.caller }), say: (o) => gw.describe(o.tool, o.args).say, run: (o) => gw.executeApproved(o.tool, o.args, o.caller) } } }) });
  const audit = []; gw = createGateway({ devices, ha: null, upstreams: {}, asks, audit: (e) => audit.push(e), home: '/home/alex' });
  assert.ok(gw.has('desktop_look') && gw.has('desktop_act'));
  // Neon does not guess what is private: a cloud engine may ask to look at or operate the PC, but only on a card the user approves (nothing runs before the tap), and it never gets the raw picture.
  for (const [tool, args] of [['desktop_look', { device: 'my-pc', args: ['list-apps'] }], ['desktop_act', { device: 'my-pc', steps: [['click', '@s1:e8']] }]]) { const r = await gw.call(tool, args, cloud); assert.ok(r.ev, `${tool} from a cloud engine is a card`); await asks.answer(r.ev.id, { choice: 'Deny' }, 'alex'); } assert.equal(ran.length, 0, 'nothing ran before an approval');
  await assert.rejects(() => gw.call('desktop_look', { device: 'my-pc', args: ['screenshot'] }, cloud), /use desktop_see/, 'a cloud engine never gets the raw screenshot'); assert.equal(ran.length, 0);
  assert.equal((await gw.call('desktop_look', { device: 'my-pc', args: ['snapshot', '--app', 'Notes.exe', '-i'] }, local)).text, 'ok snapshot'); assert.equal(audit.at(-1).tool, 'desktop_look');
  await assert.rejects(() => gw.call('desktop_look', { device: 'my-pc', args: ['click', '@x'] }, local), /not allowed here/, 'looking cannot act'); await assert.rejects(() => gw.call('desktop_look', { device: 'my-pc', args: ['snapshot', '--app', 'Bitwarden.exe'] }, local), /never touches/);
  await assert.rejects(() => gw.call('desktop_act', { device: 'my-pc', steps: [['rm', '-rf']] }, local), /not allowed here/); await assert.rejects(() => gw.call('desktop_act', { device: 'my-pc', steps: Array(11).fill(['click', '@a']) }, local), /1 to 10/); await assert.rejects(() => gw.call('desktop_act', { device: 'box2', steps: [['click', '@a']] }, local), /no desktop control/);
  const card = await gw.call('desktop_act', { device: 'my-pc', steps: [['click', '@s1:e8'], ['type', '@s1:e9', 'hello'], ['press', 'return']], reason: 'save the file' }, local);
  assert.ok(card.ev); assert.equal(card.ev.data.question, 'Operate apps on my-pc (3 steps)'); assert.deepEqual(card.ev.data.details, ['1. agent-desktop click @s1:e8', '2. agent-desktop type @s1:e9 hello', '3. agent-desktop press return']); assert.equal(card.ev.data.reason, 'save the file'); assert.ok(!ran.some((x) => x.startsWith('click')), 'nothing was operated before Approve');
  const ok = await asks.answer(card.ev.id, { choice: 'Approve' }, 'alex'); assert.deepEqual(ran.filter((x) => !x.startsWith('snapshot')), ['click @s1:e8', 'type @s1:e9 hello'], 'the failing step stopped the batch; the third did not run');
  assert.match(ok.followUp, /1\. click @s1:e8\nok click[\s\S]*2\. type @s1:e9 hello\nFAILED: element not found[\s\S]*stopped here/); assert.equal(ok.runner, 'opencode');
});

test('cad: the module stays off without a device and a plain folder (a quote in the folder could break out of PowerShell)', () => {
  for (const cad of [null, { device: 'pc' }, { device: 'pc', dir: "C:\\x'; calc; '" }, { device: 'Bad Name', dir: 'C:\\cad' }]) {
    const gw = createGateway({ devices: { known: () => ['pc'] }, ha: null, upstreams: {}, asks: null, home: '/home/x', cad });
    assert.ok(!gw.has('cad_build') && !gw.has('cad_look'), JSON.stringify(cad));
  }
  assert.ok(createGateway({ devices: { known: () => ['pc'] }, ha: null, upstreams: {}, asks: null, home: '/home/x', cad: { device: 'pc', dir: 'C:\\Users\\you\\cad' } }).has('cad_build'));
});
