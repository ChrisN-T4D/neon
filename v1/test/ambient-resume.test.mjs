import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESUME_KEY, RESUME_PAGES, RESUME_TOOLS, sanitizeResume, readResume, writeResume, resolveResume,
} from '../web/ui/ambient/live-resume.js';

// A stand-in for window.localStorage: an object with getItem/setItem and a counter so tests can tell
// "did not touch storage" from "wrote the same thing".
function fakeStorage(initial = {}) {
  const data = { ...initial };
  let sets = 0;
  return {
    data,
    sets: () => sets,
    getItem(key) { return Object.hasOwn(data, key) ? data[key] : null; },
    setItem(key, value) { sets += 1; data[key] = String(value); },
  };
}

test('Ambient resume constants are the agreed key, pages and tools', () => {
  assert.equal(RESUME_KEY, 'neon.ambient.resume');
  assert.deepEqual(RESUME_PAGES, ['home', 'chat', 'projects', 'workbench', 'settings']);
  assert.deepEqual(RESUME_TOOLS, ['previews', 'mockups', 'genoffice', 'money', 'terminal', 'dev-env']);
});

test('Ambient sanitizeResume keeps a known page and drops anything that could not come from the app', () => {
  // The happy path: page kept, project and tool passed through when they are sane.
  assert.deepEqual(
    sanitizeResume({ page: 'projects', project: 'my.proj_2-b', tool: 'previews' }),
    { page: 'projects', project: 'my.proj_2-b', tool: 'previews' },
  );

  // Junk in, nothing out.
  for (const bad of [null, undefined, 0, 42, 'projects', true, [], ['projects'], {}, { page: 'nope' },
    { page: '__proto__' }, { page: 'constructor' }]) {
    assert.equal(sanitizeResume(bad), null, `${JSON.stringify(bad)} should sanitize to null`);
  }

  // A bad project id becomes '' but the page still survives; a missing one is fine.
  assert.deepEqual(sanitizeResume({ page: 'projects', project: '../etc' }), { page: 'projects', project: '', tool: '' });
  assert.deepEqual(sanitizeResume({ page: 'projects', project: 'a'.repeat(81) }), { page: 'projects', project: '', tool: '' });
  assert.deepEqual(sanitizeResume({ page: 'projects', project: 42 }), { page: 'projects', project: '', tool: '' });
  assert.deepEqual(sanitizeResume({ page: 'chat' }), { page: 'chat', project: '', tool: '' });

  // An unknown tool drops to '' rather than sinking the whole state.
  assert.deepEqual(sanitizeResume({ page: 'workbench', tool: 'deleted-tool' }), { page: 'workbench', project: '', tool: '' });
});

test('Ambient readResume and writeResume round-trip through a storage stand-in', () => {
  const storage = fakeStorage();
  assert.equal(readResume(storage), null, 'nothing saved yet reads as nothing');

  assert.equal(writeResume(storage, { page: 'projects', project: 'alpha', tool: null }), true);
  assert.equal(storage.sets(), 1);
  assert.deepEqual(JSON.parse(storage.data[RESUME_KEY]), { page: 'projects', project: 'alpha', tool: '' });
  assert.deepEqual(readResume(storage), { page: 'projects', project: 'alpha', tool: '' });

  // A change writes again and reads back the new spot.
  assert.equal(writeResume(storage, { page: 'workbench', tool: 'money' }), true);
  assert.equal(storage.sets(), 2);
  assert.deepEqual(readResume(storage), { page: 'workbench', project: '', tool: 'money' });
});

test('Ambient writeResume skips an identical repeat and writes again after a change', () => {
  const storage = fakeStorage();
  const state = { page: 'home', project: null, tool: undefined };

  assert.equal(writeResume(storage, state), true, 'first write goes through');
  assert.equal(writeResume(storage, { page: 'home' }), false, 'an unchanged state does not touch storage');
  assert.equal(writeResume(storage, { page: 'home', project: '../etc' }), false, 'a project that sanitizes away reads the same');
  assert.equal(storage.sets(), 1, 'only the first write reached storage');

  assert.equal(writeResume(storage, { page: 'chat' }), true, 'a different page writes again');
  assert.equal(storage.sets(), 2);

  // Two storage objects remember independently.
  const other = fakeStorage();
  assert.equal(writeResume(other, { page: 'chat' }), true, 'the second storage gets its own first write');
  assert.equal(storage.sets(), 2, 'the first storage is untouched by the second');
});

test('Ambient resume survives blocked or broken storage without throwing', () => {
  const blocked = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  assert.equal(readResume(blocked), null, 'a blocked read is nothing, not an error');
  assert.equal(writeResume(blocked, { page: 'chat' }), false, 'a blocked write reports failure');

  // Missing or partial storage objects are also just "no".
  for (const none of [null, undefined, {}, { getItem: null, setItem: null }]) {
    assert.equal(readResume(none), null);
    assert.equal(writeResume(none, { page: 'chat' }), false);
  }

  // Invalid JSON, a bare value and a wrong shape all read as nothing.
  for (const junk of ['not json', '{broken', '"projects"', '42', '{"page":"nope"}']) {
    assert.equal(readResume(fakeStorage({ [RESUME_KEY]: junk })), null, `${junk} should read as nothing`);
  }
});

test('Ambient resolveResume keeps a saved spot only while what it names still exists', () => {
  // Nothing saved: the default page, with no stray fields.
  assert.deepEqual(resolveResume(null), { page: 'chat', project: '', tool: '' });
  assert.deepEqual(resolveResume(undefined, { projectIds: ['alpha'] }), { page: 'chat', project: '', tool: '' });
  assert.deepEqual(resolveResume({ page: 'nope' }), { page: 'chat', project: '', tool: '' }, 'an invalid spot falls back');

  // A saved spot whose project and tool both still exist stays put.
  assert.deepEqual(
    resolveResume({ page: 'projects', project: 'alpha', tool: '' }, { projectIds: ['alpha', 'beta'] }),
    { page: 'projects', project: 'alpha', tool: '' },
  );
  assert.deepEqual(
    resolveResume({ page: 'workbench', tool: 'money' }, { projectIds: [] }),
    { page: 'workbench', project: '', tool: 'money' },
  );

  // A project that no longer exists: the page stays, the project drops. Empty is fine on the Projects list.
  assert.deepEqual(
    resolveResume({ page: 'projects', project: 'gone', tool: '' }, { projectIds: ['alpha'] }),
    { page: 'projects', project: '', tool: '' },
  );
  assert.deepEqual(
    resolveResume({ page: 'projects', project: '', tool: '' }, { projectIds: ['alpha'] }),
    { page: 'projects', project: '', tool: '' },
  );

  // A tool that no longer exists: Workbench falls back to previews, other pages just drop it.
  assert.deepEqual(
    resolveResume({ page: 'workbench', tool: 'deleted-tool' }, { tools: ['previews', 'money'] }),
    { page: 'workbench', project: '', tool: 'previews' },
  );
  assert.deepEqual(
    resolveResume({ page: 'chat', tool: 'money' }),
    { page: 'chat', project: '', tool: '' },
  );

  // A custom tools list replaces the built-in one: 'money' is gone from it.
  assert.deepEqual(
    resolveResume({ page: 'workbench', tool: 'money' }, { tools: ['previews'] }),
    { page: 'workbench', project: '', tool: 'previews' },
  );

  // Fields that cannot matter on the saved page are dropped, even when they look valid.
  assert.deepEqual(
    resolveResume({ page: 'home', project: 'alpha', tool: 'money' }, { projectIds: ['alpha'] }),
    { page: 'home', project: '', tool: '' },
  );
  assert.deepEqual(
    resolveResume({ page: 'settings', project: 'alpha' }, { projectIds: ['alpha'] }),
    { page: 'settings', project: '', tool: '' },
  );

  // No options at all: every project is unknown and the built-in tools are the yardstick.
  assert.deepEqual(
    resolveResume({ page: 'projects', project: 'alpha', tool: '' }),
    { page: 'projects', project: '', tool: '' },
  );
  assert.deepEqual(
    resolveResume({ page: 'workbench', tool: 'dev-env' }),
    { page: 'workbench', project: '', tool: 'dev-env' },
  );
});
