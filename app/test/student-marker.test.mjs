import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRole } from '../core/engines/engine-roles.mjs';
import { studentMarker, looksStudent } from '../core/chat/jobs.mjs';

test('chat: plain words about student data do not route private; explicit markers and FERPA do', () => {
  for (const t of ['the student data guard is breaking usability', 'looking at vault or history felt like student work to the gateway', 'student papers rubric draft'])
    assert.notEqual(resolveRole({ surface: 'chat', text: t }).source, 'student', t);
  for (const t of ['#student grade these', '[student] hello', 'is this FERPA safe', 'open the gradebook'])
    assert.equal(resolveRole({ surface: 'chat', text: t }).source, 'student', t);
});
test('chat: a held student file or a flagged segment (student: true) still routes private', () => {
  assert.equal(resolveRole({ surface: 'chat', text: 'hello', student: true }).source, 'student');
});
test('cards keep the wide match: nobody is there to say what a card is about', () => {
  assert.equal(resolveRole({ surface: 'card', text: 'summarize student data exports' }).source, 'student');
  assert.equal(looksStudent('student papers'), true); assert.equal(studentMarker('student papers'), false);
});
