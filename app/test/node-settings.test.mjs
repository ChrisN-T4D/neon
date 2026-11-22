import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaults, validateSettings, loadSettings, saveSettings, remoteSave, appCheck, engineWindow, permissionFor, _resetSettingsCache } from '../devices/agents/node/lib/settings.mjs';

const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'ns-')); return { file: join(d, 'settings.json'), done: () => rmSync(d, { recursive: true, force: true }) }; };

test('no settings file means the defaults: everything the node did before, engines not offered, Neon may edit', () => {
  const t = scratch(); _resetSettingsCache();
  const c = loadSettings({ file: t.file });
  assert.equal(c.error, null);
  assert.ok(Object.values(c.value.permissions).every((v) => v === true));
  assert.equal(c.value.apps.mode, 'all'); assert.equal(c.value.remoteEdit, true);
  assert.ok(Object.values(c.value.engines).every((e) => e.offer === false));
  t.done();
});

test('validation keeps good values, names every bad one, and rejects paths as app names', () => {
  const r = validateSettings({ permissions: { commands: false, sandbox: 'yes' }, apps: { mode: 'only', only: ['chrome.exe', 'Chrome.exe', 'C:\\Windows\\regedit.exe'] },
    engines: { ollama: { offer: true, concurrency: 9, when: 'hours', from: '22:00', to: '22:00' }, nope: {} } });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('permissions.sandbox')));
  assert.ok(r.errors.some((e) => e.includes('regedit')));
  assert.ok(r.errors.some((e) => e.includes('concurrency')));
  assert.ok(r.errors.some((e) => e.includes('same time')));
  const ok = validateSettings({ permissions: { commands: false }, apps: { mode: 'only', only: ['chrome.exe', 'Chrome.exe'] } });
  assert.equal(ok.ok, true); assert.equal(ok.settings.permissions.commands, false); assert.deepEqual(ok.settings.apps.only, ['chrome.exe']);
  assert.equal(validateSettings({ apps: { mode: 'only', only: [] } }).ok, false);
});

test('a broken settings file allows nothing (it fails closed), and saving keeps a backup', () => {
  const t = scratch(); _resetSettingsCache();
  writeFileSync(t.file, '{ not json');
  const c = loadSettings({ file: t.file });
  assert.match(c.error, /unreadable/);
  assert.ok(Object.values(c.value.permissions).every((v) => v === false));
  assert.equal(saveSettings({ permissions: { writeFiles: false } }, { file: t.file }).ok, true);
  assert.ok(existsSync(t.file + '.bak'));
  assert.equal(loadSettings({ file: t.file }).value.permissions.writeFiles, false);
  assert.equal(loadSettings({ file: t.file }).value.permissions.commands, true);
  t.done();
});

test('Neon can change settings only while the PC allows it, and can never flip that switch', () => {
  const t = scratch(); _resetSettingsCache();
  assert.equal(remoteSave({ permissions: { commands: false }, remoteEdit: false }, { file: t.file }).ok, true);
  assert.equal(JSON.parse(readFileSync(t.file, 'utf8')).remoteEdit, true, 'a remote save cannot lock the PC either');
  saveSettings({ remoteEdit: false }, { file: t.file }); // the tray window on the PC
  const r = remoteSave({ permissions: { commands: true } }, { file: t.file });
  assert.equal(r.ok, false); assert.match(r.errors[0], /does not let Neon change/);
  t.done();
});

test('operations map to permissions', () => {
  assert.equal(permissionFor('run'), 'commands'); assert.equal(permissionFor('read_file'), 'readFiles');
  assert.equal(permissionFor('undo'), 'writeFiles'); assert.equal(permissionFor('sandbox_run'), 'sandbox');
  assert.equal(permissionFor('guard_start'), 'desktopAct'); assert.equal(permissionFor('info'), undefined);
});

test('app rules: blocked names refuse anywhere; "only" needs a listed --app, .exe optional', () => {
  const s = defaults(); s.apps.blocked = ['Steam'];
  assert.match(appCheck(['snapshot', '--app', 'steam.exe'], s), /blocked/);
  assert.equal(appCheck(['snapshot', '--app', 'chrome.exe'], s), null);
  s.apps.mode = 'only'; s.apps.only = ['chrome'];
  assert.equal(appCheck(['click', '--app', 'Chrome.exe', '@e1'], s), null);
  assert.match(appCheck(['click', '--app', 'excel.exe'], s), /not one of/);
  assert.match(appCheck(['snapshot'], s), /name one with --app/);
  assert.equal(appCheck(['list-apps'], s), null); assert.equal(appCheck(['wait', '2'], s), null);
});

test('engine windows: not offered, never, idle and hours (across midnight)', () => {
  const s = defaults();
  assert.equal(engineWindow('ollama', { s }).open, false);
  s.engines.ollama.offer = true;
  assert.equal(engineWindow('ollama', { s }).open, true);
  s.engines.ollama.when = 'never'; assert.equal(engineWindow('ollama', { s }).open, false);
  s.engines.ollama.when = 'idle'; s.engines.ollama.idleMinutes = 10;
  assert.equal(engineWindow('ollama', { s, idleSeconds: null }).open, false);
  assert.equal(engineWindow('ollama', { s, idleSeconds: 300 }).open, false);
  assert.equal(engineWindow('ollama', { s, idleSeconds: 900 }).open, true);
  s.engines.ollama.when = 'hours'; s.engines.ollama.from = '22:00'; s.engines.ollama.to = '07:00';
  assert.equal(engineWindow('ollama', { s, now: new Date(2026, 10, 21, 23, 30) }).open, true);
  assert.equal(engineWindow('ollama', { s, now: new Date(2026, 10, 22, 6, 59) }).open, true);
  assert.equal(engineWindow('ollama', { s, now: new Date(2026, 10, 22, 12, 0) }).open, false);
});
