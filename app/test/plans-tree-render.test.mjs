import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const plansPath = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'web', 'plans.js');
const plansSource = fs.readFileSync(plansPath, 'utf8');

function makeNode(tag) {
  const node = {
    tag,
    className: '',
    children: [],
    attrs: {},
    listeners: {},
    disabled: false,
    value: '',
    set textContent(v) {
      this.children = [{ tag: 'text', text: String(v) }];
    },
    get textContent() {
      return this.children.map((c) => (c.tag === 'text' ? c.text : c.textContent)).join('');
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return this.attrs[k];
    },
    addEventListener(t, f) {
      this.listeners[t] = f;
    },
    append(...kids) {
      for (const kid of kids.flat().filter(Boolean)) {
        if (typeof kid === 'string') this.children.push({ tag: 'text', text: kid });
        else this.children.push(kid);
      }
    },
    replaceChildren(...kids) {
      this.children = [];
      for (const kid of kids.flat().filter(Boolean)) {
        if (typeof kid === 'string') this.children.push({ tag: 'text', text: kid });
        else this.children.push(kid);
      }
    },
  };
  return node;
}

function findAll(node, pred) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (pred(n)) out.push(n);
    for (const c of n.children || []) walk(c);
  };
  walk(node);
  return out;
}

function isInside(node, target) {
  const walk = (n) => {
    if (!n || typeof n !== 'object') return false;
    if (n === target) return true;
    for (const c of n.children || []) if (walk(c)) return true;
    return false;
  };
  return walk(node);
}

function hasClass(n, name) {
  return typeof n.className === 'string' && n.className.split(/\s+/).includes(name);
}

function rowOf(root, title) {
  const rows = findAll(root, (n) => hasClass(n, 'plans-card'));
  const matches = rows.filter((n) => {
    const titles = findAll(n, (t) => hasClass(t, 'plans-card-title'));
    return titles.length === 1 && titles[0].textContent === title;
  });
  assert.equal(matches.length, 1, `expected exactly one row with title ${title}`);
  return matches[0];
}

function makeContext() {
  const root = makeNode('div');
  const document = {
    getElementById: (id) => (id === 'view-plans' ? root : null),
    createElement: (tag) => makeNode(tag),
  };
  const fetchCalls = [];
  const fetchStub = async (url, opts) => {
    fetchCalls.push({ url, body: opts && opts.body ? JSON.parse(opts.body) : undefined });
    return { ok: true, status: 200, json: async () => ({ goals: [], unlinked: [], boardAvailable: true }) };
  };
  const context = vm.createContext({
    window: { NEON_UI: { boardUrl: 'https://board.example/' } },
    document,
    console,
    fetch: fetchStub,
    dispatchEvent: () => {},
    Event: class { constructor(t) { this.type = t; } },
  });
  vm.runInContext(plansSource, context);
  return { context, root, fetchCalls };
}

const data = {
  boardAvailable: true,
  unlinked: [{ projectId: 'proj1234', cardId: 'cardfree1', title: 'Free card', project: 'Neon' }],
  goals: [
    {
      id: 'goal123',
      title: 'Ship Neon',
      status: 'active',
      objectives: [
        {
          id: 'obj12345',
          text: 'Plans tree',
          done: false,
          cards: [
            {
              projectId: 'proj1234',
              cardId: 'parent01',
              title: 'Parent card',
              columnId: 'in-progress',
              project: 'Neon',
              progress: { done: 1, total: 2 },
              children: [
                { projectId: 'proj1234', cardId: 'child001', title: 'Child one', columnId: 'done', project: 'Neon' },
                { projectId: 'proj1234', cardId: 'child002', title: 'Child two', columnId: 'backlog', project: 'Neon' },
              ],
            },
            { projectId: 'proj1234', cardId: 'solo0001', title: 'Solo card', columnId: 'backlog', project: 'Neon' },
          ],
        },
      ],
    },
  ],
};

test('render shows progress text, child titles, nesting structure', () => {
  const { context, root } = makeContext();
  context.window.neonPlans.render(data);

  const parentRow = rowOf(root, 'Parent card');
  const childOneRow = rowOf(root, 'Child one');
  const childTwoRow = rowOf(root, 'Child two');
  const soloRow = rowOf(root, 'Solo card');

  assert.ok(hasClass(childOneRow, 'child'), 'Child one row should have class child');
  assert.ok(hasClass(childTwoRow, 'child'), 'Child two row should have class child');
  assert.ok(!hasClass(parentRow, 'child'), 'Parent card row should not have class child');
  assert.ok(!hasClass(soloRow, 'child'), 'Solo card row should not have class child');

  const childrenEl = findAll(root, (n) => hasClass(n, 'plans-children'));
  assert.equal(childrenEl.length, 1);
  const childrenContainer = childrenEl[0];
  assert.ok(isInside(childrenContainer, childOneRow), 'Child one row should be inside plans-children');
  assert.ok(isInside(childrenContainer, childTwoRow), 'Child two row should be inside plans-children');

  const parentGroup = findAll(root, (n) => hasClass(n, 'plans-card-group') && isInside(n, parentRow));
  assert.equal(parentGroup.length, 1);
  assert.ok(isInside(parentGroup[0], childrenContainer), 'plans-children should be inside the parent group');

  const progressEl = findAll(root, (n) => hasClass(n, 'plans-card-progress'));
  assert.equal(progressEl.length, 1);
  assert.equal(progressEl[0].textContent, '1/2 children done');
  assert.ok(isInside(parentRow, progressEl[0]), 'progress element should be inside the Parent row');

  const soloGroup = findAll(root, (n) => hasClass(n, 'plans-card-group') && isInside(n, soloRow));
  assert.equal(soloGroup.length, 1);
  assert.equal(findAll(soloGroup[0], (n) => hasClass(n, 'plans-children')).length, 0);
  assert.equal(findAll(soloGroup[0], (n) => hasClass(n, 'plans-card-progress')).length, 0);
  assert.ok(!isInside(childrenContainer, soloRow), 'Solo row should not be inside any plans-children');
});

test('unlink child calls fetch with parent info; unlink solo has no parentCardId', async () => {
  const { context, root, fetchCalls } = makeContext();
  context.window.neonPlans.render(data);

  // capture both buttons first: a click reloads and re-renders the whole tree
  const childUnlink = findAll(rowOf(root, 'Child one'), (n) => n.tag === 'button' && n.textContent === 'Unlink')[0];
  const soloUnlink = findAll(rowOf(root, 'Solo card'), (n) => n.tag === 'button' && n.textContent === 'Unlink')[0];
  assert.ok(childUnlink);
  assert.ok(soloUnlink);

  await childUnlink.listeners.click();
  await new Promise((r) => setImmediate(r));
  await soloUnlink.listeners.click();
  await new Promise((r) => setImmediate(r));

  const unlinkCalls = fetchCalls.filter((c) => c.url === '/plans/unlink');
  assert.equal(unlinkCalls.length, 2);
  assert.deepEqual(unlinkCalls.find((c) => c.body.cardId === 'child001').body, {
    goal: 'goal123',
    objective: 'obj12345',
    projectId: 'proj1234',
    cardId: 'child001',
    parentProjectId: 'proj1234',
    parentCardId: 'parent01',
  });
  const soloBody = unlinkCalls.find((c) => c.body.cardId === 'solo0001').body;
  assert.ok(!('parentCardId' in soloBody));
  assert.ok(!('parentProjectId' in soloBody));
});

test('add child picker links selected card', async () => {
  const { context, root, fetchCalls } = makeContext();
  context.window.neonPlans.render(data);

  const parentRow = rowOf(root, 'Parent card');
  const parentGroup = findAll(root, (n) => hasClass(n, 'plans-card-group') && isInside(n, parentRow))[0];
  const details = findAll(parentGroup, (n) => hasClass(n, 'plans-add-child'))[0];
  assert.ok(details);
  const select = findAll(details, (n) => n.tag === 'select')[0];
  const button = findAll(details, (n) => n.tag === 'button' && n.textContent === 'Add child card')[0];
  assert.ok(select && button);

  select.value = 'proj1234/cardfree1';
  await button.listeners.click();
  await new Promise((r) => setImmediate(r));

  const linkCall = fetchCalls.find((c) => c.url === '/plans/link');
  assert.ok(linkCall);
  assert.deepEqual(linkCall.body, {
    goal: 'goal123',
    objective: 'obj12345',
    parentProjectId: 'proj1234',
    parentCardId: 'parent01',
    projectId: 'proj1234',
    cardId: 'cardfree1',
  });
});

test('no add-child picker when board unavailable and no unlinked cards', () => {
  const { context, root } = makeContext();
  context.window.neonPlans.render({ boardAvailable: false, unlinked: [], goals: data.goals });
  assert.equal(findAll(root, (n) => hasClass(n, 'plans-add-child')).length, 0);
});
