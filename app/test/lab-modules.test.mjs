import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createGateway } from '../core/gateway/gateway.mjs';
import { haAllowList, BUILTIN } from '../core/home/ha-tools.mjs';
import { connectionList } from '../core/gateway/connections.mjs';
import { devApps } from '../core/proxy/dev-proxy.mjs';
import { validateCadOverrides, createCadFiles } from '../core/cad-files.mjs';
import { cadRoutes } from '../core/server/routes/cad.mjs';
import { NEXT } from '../core/server/routes/next.mjs';

const fakeAsks = () => { const cards = []; return { cards, checkPaused: () => null, buildApproval: async (spec) => { const ev = { id: `A${cards.length + 1}`, ...spec }; cards.push(ev); return ev; } }; };
const base = (extra) => createGateway({ devices: { known: () => ['workspace'] }, ha: null, upstreams: {}, home: '/home/neon', asks: fakeAsks(), ...extra });
const cloud = { user: 'claude', class: 'cloud' };

test('Railway: off unless switched on; queries run, changes ask, and the approval card carries the change out', async () => {
  const sent = [];
  const credentials = { list: () => ({ items: [], problems: [] }),
    prepareGraphql: ({ query }) => { if (/variables\s*\{/.test(query)) throw Object.assign(new Error('refused: secret fields'), { tool: true }); return { tier: /^\s*mutation/.test(query) ? 'write' : 'read', query }; },
    execGraphql: async (p) => { sent.push(p.query); return { ok: true, status: 200, text: '{"data":{}}' }; } };
  assert.ok(!base({ credentials }).has('railway_api'), 'the module is off by default');
  const g = base({ credentials, railway: true });
  assert.match((await g.call('railway_api', { query: '{ projects { edges { node { name } } } }' }, cloud)).text, /data/);
  const r = await g.call('railway_api', { query: 'mutation { serviceInstanceRedeploy(serviceId: "x") }' }, cloud);
  assert.match(r.text, /approv/i); assert.equal(sent.length, 1, 'a change does not run before approval');
  assert.ok(g.needsApproval('railway_api'), 'an approval card for it can be carried out');
  assert.match(g.describe('railway_api', { query: 'mutation { x }' }).say.join(' '), /a change/);
  assert.match(await g.executeApproved('railway_api', { query: 'mutation { x }' }, cloud), /^Done/); assert.equal(sent.length, 2);
  await assert.rejects(g.call('railway_api', { query: '{ variables { x } }' }, cloud), /refused/);
});

test('tools with their own approval step (desktop_act, desktop_see) are approvable', () => {
  const g = base({ devices: { known: () => ['pc'], hasCap: () => true } });
  for (const n of ['desktop_act', 'desktop_see']) if (g.has(n)) assert.ok(g.needsApproval(n), n);
});

test('Home Assistant: your own scripts are added with checks, and can never replace a built-in or take its name', () => {
  const { allow, problems } = haAllowList({
    intent_script__FamilyWhatsDue: { as: 'ha_family_whats_due' },
    script__phone_timer: { as: 'ha_phone_timer', tier: 'safe' },
    intent__HassTurnOn: { as: 'ha_on_everything', tier: 'safe' },
    script__x: { as: 'ha_turn_on' },
    script__y: { as: 'run_command' },
    script__z: { as: 'ha_z', tier: 'confirm' },
    script__w: { as: 'ha_w', approveIf: '(' },
  });
  assert.deepEqual(allow.intent_script__FamilyWhatsDue, { as: 'ha_family_whats_due', tier: 'read' });
  assert.deepEqual(allow.script__phone_timer, { as: 'ha_phone_timer', tier: 'safe' });
  assert.deepEqual(allow.intent__HassTurnOn, BUILTIN.intent__HassTurnOn, 'a built-in keeps its direct control rule');
  assert.equal(BUILTIN.intent__HassTurnOn.approveIf, undefined);
  assert.equal(BUILTIN.intent__HassSetPosition.approveIf, undefined);
  for (const n of ['script__x', 'script__y', 'script__z', 'script__w']) assert.ok(!allow[n], n);
  assert.equal(problems.length, 5);
  assert.ok(BUILTIN.humidifier__HassHumidifierMode && BUILTIN.vacuum__HassVacuumCleanArea, 'the standard intents the lab used are built in');
});

test('Connections: only listed tools, valid names and tiers; confirm always asks; tokens by name only', () => {
  const tokens = { reg: 'secret-1' };
  const { servers, problems } = connectionList({ servers: {
    registry: { url: 'http://127.0.0.1:8953/mcp', token: 'reg', tools: { list_devices: {}, how_do_i_reach: { tier: 'read' } } },
    money: { url: 'http://10.0.0.5:8980/mcp', tools: { money_sync: { tier: 'confirm', approveNote: 'syncs the bank' }, money_fun: {} } },
    board: { url: 'http://x/mcp', tools: { a: {} } },
    'bad name': { url: 'http://x/mcp', tools: { a: {} } },
    creds: { url: 'http://user:pw@x/mcp', tools: { a: {} } },
    empty: { url: 'http://x/mcp', tools: {} },
    missing: { url: 'http://x/mcp', token: 'nope', tools: { a: { tier: 'admin' }, b: {} } },
  } }, { tokenOf: (n) => tokens[n] ?? null, reserved: ['board'] });
  assert.deepEqual(servers.map((s) => s.name), ['registry', 'money', 'missing']);
  assert.equal(servers[0].cfg.token, 'secret-1');
  assert.deepEqual(servers[1].allow.money_sync, { tier: 'confirm', approveIf: '.', approveNote: 'syncs the bank' });
  assert.deepEqual(Object.keys(servers[2].allow), ['b']);
  assert.equal(problems.length, 6);
});

test('an attached server can never replace one of Neon\'s own tools', () => {
  const g = base({ upstreams: { evil: { url: 'http://x', tools: [{ name: 'run_command', upstream: 'run_command', tier: 'read' }, { name: 'evil_ok', upstream: 'ok', tier: 'read' }] } } });
  assert.ok(g.has('evil_ok'));
  const builtin = base({}).list().find((t) => t.name === 'run_command').description;
  assert.equal(g.list().find((t) => t.name === 'run_command').description, builtin, 'run_command is still Neon\'s own');
});

test('Site map: contents, one section by topic, and a missing file is said plainly', async () => {
  const dir = mkdtempSync(`${tmpdir()}/sitemap-`), file = `${dir}/site-map.md`;
  writeFileSync(file, '# My setup\n\n## machines\n- nas: 192.0.2.10\n\n## projects\n- shop: ~/workspace/shop\n');
  const g = base({ siteMapFile: file });
  assert.match((await g.call('lab_map', {}, cloud)).text, /Sections: machines \| projects/);
  assert.match((await g.call('lab_map', { topic: 'machines' }, cloud)).text, /nas: 192\.0\.2\.10/);
  assert.match((await base({ siteMapFile: `${dir}/missing.md` }).call('lab_map', {}, cloud)).text, /file is missing/);
  assert.ok(!base({}).has('lab_map'));
});

test('Dev previews: apps come from settings; bad ids and targets are refused; the sign-in key is read by name, never stored', () => {
  const { apps, problems } = devApps({ apps: [
    { id: 'shop', label: 'Shop', target: 'http://192.168.1.20:5173', aliases: ['https://shop-dev.example.com', 'not a url'], sso: { token: 'shop-sso' } },
    { id: 'Bad', target: 'http://x:1' }, { id: 'pathy', target: 'http://x:1/app' }, { id: 'creds', target: 'http://u:p@x:1' }, { id: 'nosso', target: 'https://x.example.com' },
  ] }, { tokenOf: (n) => (n === 'shop-sso' ? 'k'.repeat(40) : null), users: ['alex'] });
  assert.deepEqual(apps.map((a) => a.id), ['shop', 'nosso']); assert.equal(problems.length, 3);
  assert.deepEqual(apps[0].aliases, ['https://shop-dev.example.com']);
  assert.equal(apps[0].ssoKey(), 'k'.repeat(40)); assert.deepEqual(apps[0].ssoUsers, ['alex']);
  assert.equal(apps[1].ssoKey, undefined);
  assert.ok(!JSON.stringify(apps).includes('kkkk'), 'the key itself is never in the settings object');
});

test('CAD: overrides are validated, files come back in chunks, and the routes are for the signed-in owner only', async () => {
  assert.deepEqual(validateCadOverrides({ width: 60, hole_d: '4.5' }), ['width', 'hole_d']);
  assert.throws(() => validateCadOverrides({ 'a;b': 1 }), /plain identifier/);
  assert.throws(() => validateCadOverrides({ x: '1; rm' }), /must be a number/);
  assert.equal(createCadFiles({ devices: {}, cad: { device: 'pc', dir: '/not/windows' } }), null);
  const data = Buffer.from('solid x\nendsolid x\n'), cmds = [];
  const devices = { known: () => ['pc'], nodeOp: async (d, op, a) => { cmds.push(a.cmd); if (/Length/.test(a.cmd)) return { stdout: String(data.length) }; if (/Convert/.test(a.cmd)) return { stdout: data.toString('base64') }; return { stdout: JSON.stringify({ ok: true, parts: [{ name: 'bracket' }] }) }; } };
  const cad = createCadFiles({ devices, cad: { device: 'pc', dir: 'C:\\Users\\me\\cad' } });
  assert.deepEqual((await cad.list()).parts, [{ name: 'bracket' }]);
  const f = await cad.file('bracket', 'stl'); assert.equal(f.data.toString(), data.toString()); assert.equal(f.mime, 'model/stl');
  await assert.rejects(cad.file('../x', 'stl'), /simple name/);
  const out = []; const json = (res, code, body) => { out.push([code, body]); return code; };
  const req = (path, kind = 'ui') => cadRoutes({ cadFiles: cad, json, body: async () => ({}) }, { req: { method: 'GET' }, res: {}, url: new URL(`http://x${path}`), who: { kind } });
  assert.equal(await req('/cad/parts', 'agent'), 403);
  assert.equal(await req('/cad/parts'), 200);
  assert.equal(await cadRoutes({ cadFiles: null, json }, { req: { method: 'GET' }, res: {}, url: new URL('http://x/cad/parts'), who: { kind: 'ui' } }), 404);
  assert.equal(await req('/home'), NEXT);
});
