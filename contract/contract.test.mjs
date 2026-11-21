import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { legacyToContract } from './adapt.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => JSON.parse(readFileSync(join(here, p), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(read('events.schema.json'));

test('valid fixtures pass', () => {
  for (const ev of read('fixtures/valid.json')) assert.ok(validate(ev), `${ev.id}: ${ajv.errorsText(validate.errors)}`);
});

test('invalid fixtures are rejected', () => {
  for (const { why, ev } of read('fixtures/invalid.json')) assert.equal(validate(ev), false, why);
});

test('every legacy workbench event converts to a valid contract event', () => {
  const f = join(here, '..', 'data', 'events.jsonl');
  if (!existsSync(f)) return;
  const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean);
  const bad = [], types = new Set();
  for (const l of lines) {
    let ev; try { ev = JSON.parse(l); } catch { continue; }
    const c = legacyToContract(ev);
    types.add(`${ev.type} -> ${c.type}`);
    if (!validate(c)) bad.push(`${ev.type}: ${ajv.errorsText(validate.errors)}`);
  }
  assert.deepEqual([...new Set(bad)], [], 'conversion failures');
  assert.ok(types.size > 5, 'expected several legacy types in the log');
});

test('student paths are marked student; others normal', () => {
  const mk = (path) => legacyToContract({ id: 'a', at: '2026-11-05T00:00:00Z', path, type: 'note_created', author: 'Grader (local model)' });
  assert.equal(mk('Grading/submissions/x.docx').dataClass, 'student');
  assert.equal(mk('Teaching/syllabus.docx').dataClass, 'normal');
  assert.equal(mk('Grading/x.docx').actor.class, 'local');
});
