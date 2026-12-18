import test from 'node:test';
import assert from 'node:assert/strict';
import { loadOrganization, saveOrganization, visitProject, orderedProjects, recentProjects, moveProject, removeCategory } from '../web/ui/mockups/project-sidebar.js';

const projects = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id }));
const fresh = () => loadOrganization({ getItem: () => null });
test('manual moves reorder projects and transfer category membership without losing projects', () => {
  const state = fresh();
  state.categories.push({ id: 'work', name: 'Work' });
  moveProject(state, projects, 'd', 'b', 'work');
  assert.deepEqual(orderedProjects(projects, state).map((p) => p.id), ['a', 'd', 'b', 'c']);
  assert.equal(state.assignments.d, 'work');
  moveProject(state, projects, 'd', null, '');
  assert.deepEqual(state.order, ['a', 'b', 'c', 'd']);
  assert.equal(state.assignments.d, undefined);
  moveProject(state, projects, 'missing', 'a', 'work');
  assert.deepEqual(state.order, ['a', 'b', 'c', 'd']);
});
test('recent visits are deduplicated, bounded in the view, and ignore missing projects', () => {
  const state = fresh();
  for (const id of ['b', 'a', 'missing', 'd', 'd']) visitProject(state, id);
  assert.deepEqual(recentProjects(projects, state).map((p) => p.id), ['d', 'a', 'b']);
  assert.deepEqual(projects.map((p) => p.id), ['a', 'b', 'c', 'd']);
});
test('category removal returns its projects to Uncategorized and persists the remaining preferences', () => {
  const state = fresh();
  state.categories = [{ id: 'work', name: 'Work' }, { id: 'personal', name: 'Personal' }];
  state.assignments = { a: 'work', b: 'personal' };
  state.order = ['d', 'c', 'b', 'a']; state.view = 'all';
  removeCategory(state, 'work');
  assert.deepEqual(state.assignments, { b: 'personal' });
  let saved;
  saveOrganization(state, { setItem: (_key, data) => { saved = data; } });
  assert.deepEqual(loadOrganization({ getItem: () => saved }), state);
  assert.equal(orderedProjects(projects, state).length, 4);
});
test('blocked or malformed storage falls back safely and stale categories are discarded', () => {
  assert.deepEqual(loadOrganization({ getItem: () => '{broken' }), fresh());
  const state = loadOrganization({ getItem: () => JSON.stringify({ order: ['a', 'a', 7], assignments: { a: 'gone' } }) });
  assert.deepEqual(state.order, ['a']); assert.deepEqual(state.assignments, {});
  assert.doesNotThrow(() => saveOrganization(state, { setItem: () => { throw new Error('blocked'); } }));
});
