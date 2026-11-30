// The Decision model add-on (modules/decision): where Neon finds it, its Settings > Add-ons test, and its host installer (pinned
// downloads, a private address only, the service file it writes), all without touching a real machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deciderFrom } from '../core/pipeline/decider-s1.mjs';
import { createProbes } from '../core/addons/probes.mjs';
import { ADDONS, MODULES } from '../core/config/index.mjs';

const HOST_DIR = new URL('../../modules/decision/host/', import.meta.url).pathname;
const sh = (args, env = {}) => spawnSync('bash', [join(HOST_DIR, 'install.sh'), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('the add-on is a module like the others: off by default, two settings, an install guide', () => {
  const m = MODULES.find((x) => x.id === 'decision');
  assert.ok(m); assert.equal(m.default, false); assert.deepEqual(Object.keys(m.settings), ['url', 'model']); assert.equal(m.install, 'host/README.md');
  assert.equal(ADDONS.decision.label, 'Decision model (module)');
});

test('where Neon finds it: NEON_DECIDER_URL, else the module settings when the add-on is on, else nowhere (Strata decides)', () => {
  const module = { url: 'http://192.168.1.10:8160', model: 'Kev-4B' };
  assert.deepEqual(deciderFrom({ env: {}, on: true, module }), { url: 'http://192.168.1.10:8160', model: 'Kev-4B', source: 'the Decision model add-on' });
  assert.equal(deciderFrom({ env: {}, on: false, module }), null, 'switched off: not used, even with an address saved');
  assert.equal(deciderFrom({ env: {}, on: true, module: {} }), null);
  assert.deepEqual(deciderFrom({ env: { NEON_DECIDER_URL: 'http://10.0.0.5:9000', NEON_DECIDER_MODEL: 'Kev-9B' }, on: true, module }), { url: 'http://10.0.0.5:9000', model: 'Kev-9B', source: 'NEON_DECIDER_URL' });
});

test('Settings > Add-ons test: asks it one tiny question, says plainly what is wrong', async () => {
  const probe = (modules, fetchImpl) => createProbes({ effective: () => ({ modules }), tokenGet: () => '', fetchImpl }).decision();
  const answer = { model: 'Kev-4B', answers: { q: { type: 'choice', choice: 'chat', probabilities: { chat: 0.8, job: 0.2 } } } };
  let sent;
  const r = await probe({ decision: { url: 'http://192.168.1.10:8160/', model: 'Kev-4B' } }, async (url, init) => { sent = [url, JSON.parse(init.body)]; return { ok: true, json: async () => answer }; });
  assert.equal(r.ok, true); assert.match(r.detail, /^Kev-4B answers at 192\.168\.50\.194:8160 \(\d+\.\d s\)\.$/);
  assert.equal(sent[0], 'http://192.168.1.10:8160/v1/systemone'); assert.equal(sent[1].questions.q.type, 'choice');
  assert.match((await probe({}, async () => { throw new Error('no'); })).detail, /^No address saved yet\. Install it on a machine with a GPU/);
  assert.match((await probe({ decision: { url: 'http://192.168.1.10:8160' } }, async () => ({ ok: false, status: 404 }))).detail, /HTTP 404: that llama\.cpp has no \/v1\/systemone \(it needs build b12375 or later\)/);
  assert.match((await probe({ decision: { url: 'http://192.168.1.10:8160' } }, async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { cause: { code: 'ECONNREFUSED' } }); })).detail, /^192\.168\.50\.194:8160 did not answer: .*Is decision-model\.service running there\?$/);
  assert.match((await probe({ decision: { url: 'http://x:1' } }, async () => ({ ok: true, json: async () => ({ answers: {} }) }))).detail, /answered, but not with a decision/);
});

test('the installer: a private address only, a known backend, the service file it writes, and pinned downloads (dry run)', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'decision-install-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  assert.equal(spawnSync('bash', ['-n', join(HOST_DIR, 'install.sh')]).status, 0);
  assert.equal(spawnSync('bash', ['-n', join(HOST_DIR, 'coordinator-hook.sh')]).status, 0);
  assert.equal(spawnSync('sh', ['-n', join(HOST_DIR, 'try-model.sh')]).status, 0);
  assert.match(sh([], env).stderr, /say which address to listen on/);
  for (const bad of ['0.0.0.0', '8.8.8.8', 'example.com']) assert.match(sh(['--host', bad], env).stderr, /must be a private address/, bad);
  assert.match(sh(['--host', '192.168.1.10', '--backend', 'rocm'], env).stderr, /--backend is vulkan, cuda or cpu/);
  const unit = sh(['--host', '192.168.1.10', '--print-unit'], env);
  assert.equal(unit.status, 0, unit.stderr);
  assert.match(unit.stdout, new RegExp(`ExecStart=${home}/decision-model/llama-b12375/llama-b12375/llama-server -m ${home}/decision-model/Kev-4B-Q8_0\\.gguf --alias Kev-4B --host 192\\.168\\.50\\.194 --port 8160 -ngl 99 -c 4096 -np 2\\n`));
  assert.match(unit.stdout, /^Description=Neon intake decision model \(Kev-4B, llama\.cpp b12375 vulkan\), on this machine's LAN address only, port 8160$/m);
  assert.match(sh(['--host', '127.0.0.1', '--backend', 'cpu', '--port', '9000', '--print-unit'], env).stdout, /--host 127\.0\.0\.1 --port 9000 -c 4096 -np 2\n/, 'no GPU layers on the CPU');
  const { USER: _u, ...noUser } = process.env; // USER is not set everywhere (a container, some service contexts)
  const dry = spawnSync('bash', [join(HOST_DIR, 'install.sh'), '--host', '192.168.1.10', '--dry-run'], { encoding: 'utf8', env: { ...noUser, ...env } });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /would: curl -fSL --retry 3 -o \S+ https:\/\/github\.com\/ggml-org\/llama\.cpp\/releases\/download\/b12375\/llama-b12375-bin-ubuntu-vulkan-x64\.tar\.gz/);
  assert.match(dry.stdout, /would: curl -fSL --retry 3 -C - -o \S+ https:\/\/huggingface\.co\/ggml-org\/Kev-4B-GGUF\/resolve\/f4624b6bb7072f1bab726a622c1cad3f96030b9e\/Kev-4B-Q8_0\.gguf/);
  assert.match(dry.stdout, /would: systemctl --user restart decision-model\.service/);
  const src = readFileSync(join(HOST_DIR, 'install.sh'), 'utf8');
  assert.match(src, /MODEL_SHA=7c2ebed90560522c2801389db482ac1dc4c36d828f201f6074c1d60e433948da/, 'the model is pinned to the file running on gpuhost');
  assert.match(src, /\[vulkan\]=e5144c8499399c115c7f5319421942252e9e84bf7d78b46f968cd5dbc769df72/);
});
