import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECTS_JS = fs.readFileSync(path.join(__dirname, '..', 'web', 'projects-v1.js'), 'utf8');

function createDomHarness({ innerWidth = 1280, initialItems = [] } = {}) {
  const listeners = { window: {}, document: {} };
  const intervals = [];
  const sseListeners = {};
  let items = initialItems.map((it) => ({ ...it }));
  let nextId = items.length + 1;

  const doc = { activeElement: null };

  class FakeNode {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.dataset = {};
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.scrollTop = 0;
      this.style = {};
      this._listeners = {};
      this.classList = {
        add: (...cls) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) s.add(c);
          this.className = [...s].join(' ');
        },
        remove: (...cls) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) s.delete(c);
          this.className = [...s].join(' ');
        },
        contains: (c) => this.className.split(/\s+/).includes(c),
      };
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'id') this.id = String(v);
      if (k === 'value') this.value = String(v);
      if (k.startsWith('data-')) {
        const prop = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[prop] = String(v);
      }
    }
    getAttribute(k) { return this.attrs[k] ?? null; }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          this.children.push({ nodeType: 3, textContent: n, parentNode: this, children: [] });
        } else if (n) {
          if (n.parentNode) {
            const idx = n.parentNode.children.indexOf(n);
            if (idx >= 0) n.parentNode.children.splice(idx, 1);
          }
          n.parentNode = this;
          this.children.push(n);
        }
      }
    }
    appendChild(n) { this.append(n); return n; }
    replaceChildren(...nodes) {
      // Simulate real browser: removing a subtree that contains activeElement blurs to body,
      // and replacing all children of a scrollable container resets scrollTop.
      if (doc.activeElement && this.contains(doc.activeElement)) {
        doc.activeElement = doc.body;
      }
      for (const old of this.children) old.parentNode = null;
      this.children = [];
      this.scrollTop = 0;
      this.append(...nodes);
    }
    remove() {
      if (doc.activeElement && this.contains(doc.activeElement)) doc.activeElement = doc.body;
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((part) => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        const m = part.match(/^([a-z]+)?(?:\[([^=\]]+)(?:="([^"]*)")?\])?$/i);
        if (!m) return false;
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        if (m[2]) {
          const val = this.attrs[m[2]];
          if (m[3] !== undefined ? val !== m[3] : val === undefined) return false;
        }
        return true;
      });
    }
    querySelector(sel) {
      const direct = sel.startsWith(':scope > ');
      const cleaned = direct ? sel.slice(9).trim() : sel.trim();
      const parts = cleaned.split(/\s+/);
      const matchChain = (node, idx) => {
        if (idx === parts.length - 1) return node.matches(parts[idx]);
        return false;
      };
      const walk = (parent, depth) => {
        for (const ch of parent.children) {
          if (ch.nodeType !== 1) continue;
          if (parts.length === 1) {
            if (ch.matches(parts[0])) return ch;
          } else if (parts.length === 2) {
            if (ch.matches(parts[0])) {
              const found = ch.querySelector(parts[1]);
              if (found) return found;
            }
          }
          if (!direct) {
            const deep = walk(ch, depth + 1);
            if (deep) return deep;
          }
        }
        return null;
      };
      void matchChain;
      return walk(this, 0);
    }
    addEventListener(type, fn) {
      (this._listeners[type] ||= []).push(fn);
    }
    focus(opts) {
      doc.activeElement = this;
      this.lastFocusOpts = opts;
    }
    setSelectionRange(a, b) {
      this.selectionStart = a;
      this.selectionEnd = b;
    }
  }

  doc.head = new FakeNode('head');
  doc.body = new FakeNode('body');
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new FakeNode(tag);
  doc.createTextNode = (t) => ({ nodeType: 3, textContent: t, children: [] });
  doc.getElementById = (id) => doc.head.children.find((c) => c.id === id) || null;
  doc.addEventListener = (type, fn) => { (listeners.document[type] ||= []).push(fn); };

  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  };
  localStorage.setItem('neon.projects.v2', JSON.stringify({
    open: ['proj-1'],
    closed: [],
    active: 'proj-1',
    pane: { 'proj-1': 'tasks' },
    seg: 'tasks',
  }));

  const fetchCalls = [];
  async function fetch(url, opts = {}) {
    fetchCalls.push({ url, method: opts.method || 'GET', body: opts.body });
    const respond = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => data,
    });
    if (url === '/projects') {
      return respond({
        projects: [{ id: 'proj-1', name: 'Demo', status: 'active', home: { path: '/tmp/demo' } }],
      });
    }
    if (url === '/pipeline/jobs') return respond({ jobs: [] });
    if (url === '/api/projects/proj-1/checklist' && (!opts.method || opts.method === 'GET')) {
      return respond({ items: items.map((it) => ({ ...it })) });
    }
    if (url === '/api/projects/proj-1/checklist' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      const item = { id: `t-${nextId++}`, text: body.text, done: false };
      items.push(item);
      return respond({ item }, 201);
    }
    const patchMatch = url.match(/^\/api\/projects\/proj-1\/checklist\/([^/]+)$/);
    if (patchMatch && opts.method === 'PATCH') {
      const body = JSON.parse(opts.body);
      const item = items.find((i) => i.id === patchMatch[1]);
      if (item) {
        if (body.text !== undefined) item.text = body.text;
        if (body.done !== undefined) item.done = body.done;
      }
      return respond({ item });
    }
    return respond({});
  }

  class FakeEventSource {
    constructor(url) { this.url = url; }
    addEventListener(type, fn) { (sseListeners[type] ||= []).push(fn); }
  }

  const sandbox = {
    document: doc,
    window: null,
    localStorage,
    fetch,
    EventSource: FakeEventSource,
    CustomEvent: class { constructor(t, init) { this.type = t; this.detail = init?.detail; } },
    location: { hash: '#/projects' },
    history: { replaceState() {} },
    innerWidth,
    addEventListener: (type, fn) => { (listeners.window[type] ||= []).push(fn); },
    removeEventListener: () => {},
    dispatchEvent: () => {},
    setInterval: (fn, ms) => { const id = intervals.length + 1; intervals.push({ id, fn, ms, cleared: false }); return id; },
    clearInterval: (id) => { const it = intervals.find((x) => x.id === id); if (it) it.cleared = true; },
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    confirm: () => true,
    alert: () => {},
  };
  sandbox.window = sandbox;
  sandbox.neon = { dock() {}, prefillDraft() {} };

  vm.createContext(sandbox);
  vm.runInContext(PROJECTS_JS, sandbox);

  const viewEl = new FakeNode('section');
  sandbox.neonProjects.show(viewEl);

  const flush = () => new Promise((r) => setImmediate(r));
  return {
    sandbox,
    doc,
    viewEl,
    listeners,
    intervals,
    sseListeners,
    fetchCalls,
    getItems: () => items,
    setItems: (next) => { items = next; },
    flush,
  };
}

test('typing in the Tasks add input is not interrupted by background poll, SSE job events, or viewport height resize', async () => {
  const h = createDomHarness({
    innerWidth: 390,
    initialItems: [{ id: 't-1', text: 'Existing task', done: false }],
  });
  await h.flush();
  await h.flush();

  const paneEl = h.viewEl.querySelector('.pj-pane');
  const addInput = paneEl.querySelector('.pj-addline input');
  assert.ok(addInput, 'Tasks add input should be rendered');

  // User focuses the input, scrolls the pane, and types half a task
  paneEl.scrollTop = 140;
  addInput.focus();
  addInput.value = 'Fix focus bug';
  addInput.oninput({ target: addInput });

  // 1) Simulated mobile soft-keyboard opening (resize event on same side of 1000px breakpoint)
  for (const fn of h.listeners.window.resize || []) fn();
  await h.flush();
  assert.equal(h.doc.activeElement, addInput, 'keyboard resize must not blur the add input');
  assert.equal(paneEl.querySelector('.pj-addline input'), addInput, 'add input DOM node must remain intact on resize');
  assert.equal(paneEl.scrollTop, 140, 'resize must not reset Tasks pane scroll position');

  // 2) Simulated 12-second background refresh poll (even if server list changed)
  h.setItems([
    { id: 't-1', text: 'Existing task', done: false },
    { id: 't-2', text: 'Added by agent', done: false },
  ]);
  const activeTimer = [...h.intervals].reverse().find((it) => !it.cleared);
  assert.ok(activeTimer, 'expected an active polling interval');
  await activeTimer.fn();
  await h.flush();
  assert.equal(h.doc.activeElement, addInput, 'background poll must not blur the add input');
  assert.equal(addInput.value, 'Fix focus bug', 'typed text must survive background poll');
  assert.equal(paneEl.scrollTop, 140, 'background poll must not reset scrollTop');

  // 3) Simulated SSE job event calling refresh()
  for (const fn of h.sseListeners.job || []) {
    fn({ data: JSON.stringify({ projectId: 'proj-1', status: 'running' }) });
  }
  await h.flush();
  await h.flush();
  assert.equal(h.doc.activeElement, addInput, 'SSE job event must not blur the add input');
  assert.equal(addInput.value, 'Fix focus bug', 'typed text must survive SSE job event');
  assert.equal(paneEl.scrollTop, 140, 'SSE job event must not reset scrollTop');
});

test('submitting a task with Enter keeps the same add input node focused without resetting scroll', async () => {
  const h = createDomHarness({
    innerWidth: 1280,
    initialItems: [{ id: 't-1', text: 'First task', done: false }],
  });
  await h.flush();
  await h.flush();

  const paneEl = h.viewEl.querySelector('.pj-pane');
  const addInput = paneEl.querySelector('.pj-addline input');
  paneEl.scrollTop = 95;
  addInput.focus();
  addInput.value = 'Second task';
  addInput.oninput({ target: addInput });

  // Press Enter to submit
  addInput.onkeydown({ key: 'Enter', isComposing: false, preventDefault() {} });
  await h.flush();
  await h.flush();

  assert.equal(h.getItems().length, 2);
  assert.equal(h.getItems()[1].text, 'Second task');
  assert.equal(paneEl.querySelector('.pj-addline input'), addInput, 'add input DOM node must be preserved across submit');
  assert.equal(h.doc.activeElement, addInput, 'add input must remain focused after submit');
  assert.equal(addInput.value, '', 'add input should clear after submit');
  assert.equal(paneEl.scrollTop, 95, 'scrollTop must be preserved after submit');
});

test('editing an existing task focuses the inline edit input with preventScroll and survives resize/poll', async () => {
  const h = createDomHarness({
    innerWidth: 1280,
    initialItems: [{ id: 't-1', text: 'Original task', done: false }],
  });
  await h.flush();
  await h.flush();

  const paneEl = h.viewEl.querySelector('.pj-pane');
  paneEl.scrollTop = 60;

  // Click task row to expand actions, then click Edit
  paneEl.querySelector('.pj-tasktext').onclick();
  const editBtn = paneEl.querySelector('.pj-taskacts button');
  assert.equal(editBtn.textContent, 'Edit');
  editBtn.onclick();

  const editInput = paneEl.querySelector('input[data-focus="edit"]');
  assert.ok(editInput, 'inline edit input should render');
  assert.equal(h.doc.activeElement, editInput, 'clicking Edit should focus the inline edit input');
  assert.equal(editInput.lastFocusOpts?.preventScroll, true, 'focus should use preventScroll');
  assert.equal(paneEl.scrollTop, 60, 'scrollTop should be preserved when opening inline edit');

  // Typing + background poll + resize should not disturb inline edit
  editInput.value = 'Updated task';
  editInput.oninput({ target: editInput });
  for (const fn of h.listeners.window.resize || []) fn();
  const activeTimer = [...h.intervals].reverse().find((it) => !it.cleared);
  await activeTimer.fn();
  await h.flush();

  assert.equal(h.doc.activeElement, editInput, 'inline edit input must stay focused across poll and resize');
  assert.equal(editInput.value, 'Updated task');
  assert.equal(paneEl.scrollTop, 60);
});
