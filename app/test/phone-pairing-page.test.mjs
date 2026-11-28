import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { phoneName } from '../core/server/routes/devices.mjs';

const TS = 'http://100.100.0.1:11410', LAN = 'http://192.168.1.20:11410';

// Settings > Devices in a fake DOM: `app` is the Neon phone app's bridge when the page is open inside the app, or null on a computer.
function page(app) {
  const make = (tag) => {
    const n = { tag, nodeType: 1, children: [], attrs: {}, isConnected: true, listeners: {}, className: '',
      setAttribute(k, v) { this.attrs[k] = v; if (k === 'value') this.value = v; },
      append(...xs) { this.children.push(...xs); }, replaceChildren(...xs) { this.children = xs; },
      addEventListener(t, f) { this.listeners[t] = f; } };
    n.classList = { contains: (c) => n.className.split(' ').includes(c) };
    return n;
  };
  const document = { createElement: make, createTextNode: (text) => ({ nodeType: 3, textContent: text }) };
  let tab; const posts = [];
  const window = { neonSettings: { register: (x) => { tab = x; } }, ...(app ? { NeonApp: app } : {}) };
  const view = { devices: [], pending: [], phone: true, pcInstaller: { available: false }, neonVersion: '0.9.14', phones: { known: true, gatewayVersion: '0.9.14', gatewayState: 'same', list: [] } };
  const fetchImpl = async (path, opts = {}) => {
    if (path === '/settings/devices/phone-pair') {
      const body = JSON.parse(opts.body); posts.push(body);
      return { ok: true, json: async () => ({ phone: { url: TS, fallback_urls: [LAN], neon_url: 'https://neon.example.com', code: '12345678', name: body.name, expires_in_s: 300 } }) };
    }
    return { ok: true, json: async () => view };
  };
  vm.runInNewContext(readFileSync(new URL('../web/settings-devices.js', import.meta.url), 'utf8'),
    { document, window, fetch: fetchImpl, setInterval: () => 1, clearInterval: () => {}, navigator: {}, location: { origin: 'https://neon.example.com' }, Date, JSON, Promise, Array, Object, String, Math, Number, URL, encodeURIComponent, confirm: () => true });
  const host = make('div'); tab.mount(host);
  const raw = (n) => [n.textContent ?? '', ...(n.children ?? []).map(raw)].join(' ');
  const text = () => raw(host).replace(/\s+/g, ' ').trim();
  const find = (n, p) => (p(n) ? n : (n.children ?? []).map((c) => find(c, p)).find(Boolean));
  const button = (label) => find(host, (n) => n.tag === 'button' && raw(n).replace(/\s+/g, ' ').trim() === label);
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  return { window, text, button, settle, posts };
}

test('inside the phone app, Pair this phone hands the code and every gateway address to the app and shows how it went', async () => {
  const calls = [];
  const app = { pairGateway: (json) => calls.push(JSON.parse(json)), appInfo: () => JSON.stringify({ paired: false, model: 'SM-S918U1' }), openSettings: () => calls.push('settings') };
  const p = page(app); await p.settle();
  assert.match(p.text(), /not paired with the phone gateway yet/);
  assert.ok(!p.button('Make a phone code'), 'no code to copy by hand inside the app');
  p.button('Pair this phone').onclick(); await p.settle();
  assert.deepEqual(p.posts, [{ name: 'phone' }]);
  assert.deepEqual(calls[0], { urls: [TS, LAN], code: '12345678', name: 'phone' }, 'Tailscale first, then the home Wi-Fi address');
  assert.match(p.text(), /Trying http:\/\/100\.100\.136\.76:11410, then http:\/\/192\.168\.50\.112:11410/);
  p.window.neonPairResult({ ok: true, message: 'Paired as "phone" through Tailscale (http://100.100.0.1:11410).' }); await p.settle();
  assert.match(p.text(), /This phone is paired/);
  assert.match(p.text(), /allow notifications/);
  p.button('Open Phone app & pairing').onclick(); assert.equal(calls.at(-1), 'settings');
  // a failure says why, and offers to try again
  p.button('Pair this phone').onclick(); await p.settle();
  p.window.neonPairResult({ ok: false, message: 'Could not reach the phone gateway (tried ...). On this phone, turn on Tailscale or join your home Wi-Fi, then try again.' }); await p.settle();
  assert.match(p.text(), /turn on Tailscale or join your home Wi-Fi/);
  assert.ok(p.button('Try again'));
});

test('inside the app, an already paired phone says what it is paired as', async () => {
  const app = { pairGateway: () => {}, appInfo: () => JSON.stringify({ paired: true, deviceName: 'owner-phone', gateway: TS }), openSettings: () => {} };
  const p = page(app); await p.settle();
  assert.match(p.text(), /This phone is paired as "owner-phone" with http:\/\/100\.100\.136\.76:11410/);
});

test('on a computer, the code comes with steps that match the app, the exact address, a Tailscale reminder and a countdown', async () => {
  const p = page(null); await p.settle();
  assert.ok(!p.button('Pair this phone'));
  p.button('Make a phone code').onclick(); await p.settle();
  const t = p.text();
  assert.match(t, /Easiest: on the phone, open the Neon app, tap ⚙ > Neon settings > Devices there and tap Pair this phone/);
  assert.match(t, /Turn Tailscale on/);
  assert.match(t, /At home on Wi-Fi you can use http:\/\/192\.168\.50\.112:11410 instead/);
  assert.match(t, /tap ⚙ at the top, then Phone app & pairing/);
  assert.match(t, /starts with http:\/\/, not https:\/\//);
  assert.match(t, /http:\/\/100\.100\.136\.76:11410/);
  assert.match(t, /1234 5678/);
  assert.match(t, /[45]:\d\d left/);
});

test('any phone name is made to fit what the gateway takes instead of being refused', () => {
  assert.equal(phoneName('S23 Ultra!'), 's23-ultra');
  assert.equal(phoneName('  the owner’s phone  '), 'owner-s-phone');
  assert.equal(phoneName('---'), 'phone');
  assert.equal(phoneName(''), 'phone');
  assert.equal(phoneName(undefined), 'phone');
  const long = phoneName('a'.repeat(30) + ' b c');
  assert.ok(long.length <= 31 && !long.endsWith('-') && /^[a-z0-9][a-z0-9-]{0,30}$/.test(long), long);
});
