import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRole } from '../core/engines/engine-roles.mjs';
import { studentFlag } from '../core/chat/jobs.mjs';

// The user decides what is private: only an explicit marker or Private mode routes work to the private engine. Words are never guessed at.
test('chat: plain words never route private; only the explicit marker does', () => {
  for (const t of ['the student data guard is breaking usability', 'student papers rubric draft', 'is this FERPA safe', 'open the gradebook'])
    assert.notEqual(resolveRole({ surface: 'chat', text: t }).source, 'student', t);
  for (const t of ['#student grade these', '[student] hello', '/student grade these'])
    assert.equal(resolveRole({ surface: 'chat', text: t }).source, 'student', t);
});
test('chat: a held student file or a flagged segment (student: true) still routes private', () => {
  assert.equal(resolveRole({ surface: 'chat', text: 'hello', student: true }).source, 'student');
});
test('cards use the role table too: no wide word match', () => {
  assert.notEqual(resolveRole({ surface: 'card', text: 'summarize student data exports' }).source, 'student');
  assert.equal(studentFlag('student papers'), false); assert.equal(studentFlag('please #student review'), true);
});
