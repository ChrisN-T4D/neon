import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsRoutes } from '../core/server/routes/settings.mjs';

test('add-on catalog is for the signed-in user and distinguishes configuration from availability', async () => {
  const json = (_res, status, value) => ({ status, value });
  const req = { method: 'GET' }, parts = ['settings', 'addons'], url = new URL('http://localhost/settings/addons');
  const view = await settingsRoutes({ json }, { req, res: {}, parts, url, who: { kind: 'ui' } });
  assert.equal(view.status, 200);
  assert.ok(view.value.addons.some((a) => a.id === 'memory'));
  assert.ok(view.value.addons.every((a) => typeof a.enabled === 'boolean'));
  const denied = await settingsRoutes({ json }, { req, res: {}, parts, url, who: { kind: 'agent' } });
  assert.equal(denied.status, 403);
});
