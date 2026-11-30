import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/coding.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/app.css', import.meta.url), 'utf8');

function boot() {
  const sent = [], clipboard = [], listeners = {}, timers = { timeout: null, interval: null };
  let focusCount = 0, selected = 'selected terminal text', paste = 'first\nsecond';
  class Element {
    constructor(tag) {
      this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.style = { setProperty() {} };
      this.className = ''; this.textContent = ''; this.hidden = false;
      this.classList = { add: (name) => { this.className += ` ${name}`; }, remove: () => {}, toggle: () => {} };
      if (tag === 'iframe') this.contentWindow = { term: {
        input: (data) => sent.push(data), focus: () => { focusCount++; }, getSelection: () => selected,
      }, document: { addEventListener: (name, fn) => { listeners[name] = fn; } } };
    }
    setAttribute(name, value) { this.attributes[name] = value; if (name.startsWith('data-')) this.dataset[name.slice(5)] = value; }
    append(...nodes) { this.children.push(...nodes.flat()); }
    replaceChildren(...nodes) { this.children = nodes; }
    remove() {}
    addEventListener() {}
    querySelectorAll() { return []; }
  }
  const document = { createElement: (tag) => new Element(tag) };
  const window = { neon: { dock() {} } };
  const view = new Element('view');
  vm.runInNewContext(source, { document, window, localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ ok: true }), navigator: { clipboard: { writeText: async (s) => clipboard.push(s), readText: async () => paste } },
    setTimeout: (fn) => { timers.timeout = fn; return 1; }, clearTimeout: () => { timers.timeout = null; },
    setInterval: (fn) => { timers.interval = fn; return 2; }, clearInterval: () => { timers.interval = null; },
  });
  window.neonCoding.show(view);
  const walk = (node) => [node, ...node.children.flatMap(walk)];
  const find = (predicate) => walk(view).find(predicate);
  const button = (key) => find((node) => node.dataset.key === key);
  const action = (label) => find((node) => node.tag === 'button' && node.textContent === label);
  return { sent, clipboard, listeners, timers, button, action, find,
    loadFrame: () => find((node) => node.tag === 'iframe').onload(),
    setSelected: (s) => { selected = s; }, setPaste: (s) => { paste = s; }, get focusCount() { return focusCount; } };
}

test('mobile terminal key buttons send exact input sequences through ttyd xterm', async () => {
  const ui = boot();
  await new Promise(setImmediate);
  const cases = {
    Up: '\x1b[A', Down: '\x1b[B', Left: '\x1b[D', Right: '\x1b[C', Enter: '\r', Esc: '\x1b', Tab: '\t',
    'Shift+Tab': '\x1b[Z', Backspace: '\x7f', 'Ctrl+C': '\x03', 'Ctrl+D': '\x04', 'Ctrl+L': '\x0c', 'Ctrl+R': '\x12',
    'Page Up': '\x1b[5~', 'Page Down': '\x1b[6~', Home: '\x1b[H', End: '\x1b[F',
    'Shift+Up': '\x1b[1;2A', 'Shift+Down': '\x1b[1;2B',
  };
  for (const [key, sequence] of Object.entries(cases)) {
    ui.button(key).onclick();
    assert.equal(ui.sent.at(-1), sequence, key);
  }
});

test('keyboard, sticky Ctrl, copy, bracketed paste, repeat and collapse', async () => {
  const ui = boot(); await new Promise(setImmediate); ui.loadFrame();
  ui.action('⌨ Keyboard').onclick(); assert.equal(ui.focusCount, 1);
  const ctrl = ui.action('Ctrl'); ctrl.onclick(); assert.equal(ctrl.attributes['aria-pressed'], 'true');
  const event = { key: 'q', type: 'keydown', altKey: false, metaKey: false, ctrlKey: false,
    preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
  ui.listeners.keydown(event); assert.equal(ui.sent.at(-1), '\x11'); assert.equal(event.prevented, true);
  assert.equal(ctrl.attributes['aria-pressed'], 'false');
  await ui.action('Copy').onclick(); assert.deepEqual(ui.clipboard, ['selected terminal text']);
  ui.setPaste('a\r\nb\n\x1b[201~c'); await ui.action('Paste').onclick();
  assert.equal(ui.sent.at(-1), '\x1b[200~a\rb\rc\x1b[201~');
  const up = ui.button('Up');
  up.onpointerdown({ preventDefault() {}, pointerType: 'touch', pointerId: 1 });
  assert.equal(ui.sent.at(-1), '\x1b[A');
  ui.timers.timeout(); ui.timers.interval();
  assert.equal(ui.sent.at(-1), '\x1b[A');
  const count = ui.sent.length; up.onpointerup(); assert.equal(ui.timers.interval, null);
  up.onclick({ detail: 1 }); assert.equal(ui.sent.length, count, 'pointer click does not send twice');
  const toggle = ui.action('Keys ▾'); toggle.onclick();
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.equal(ui.find((node) => node.attributes.id === 'term-nav-keys').hidden, true);
});

test('terminal navigator is hidden outside the narrow layout', () => {
  assert.match(css, /\.term-nav\{display:none\}/);
  assert.match(css, /@media \(max-width:999px\)\{\s*\.term-nav\{display:block/);
});
