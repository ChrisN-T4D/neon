import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrateSqliteDatabase } from '../src/db.js';
import { SqliteTaskRepository } from '../src/repositories/sqlite.js';
import { isValidModelName } from '@ai-agent-board/shared/constants.js';
import { buildTask, validateTaskFields } from '../src/routes/helpers.js';

function freshRepo() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  migrateSqliteDatabase(db);
  return { db, repo: new SqliteTaskRepository(db) };
}

test('migration adds the model column to an existing tasks table and is idempotent', () => {
  const { db } = freshRepo();
  migrateSqliteDatabase(db);
  const cols = (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map((c) => c.name);
  assert.equal(cols.filter((c) => c === 'model').length, 1);
  db.close();
});

test('a card model round-trips through create, update and clear', async () => {
  const { db, repo } = freshRepo();
  const task = buildTask({ title: 'planning pass', agentType: 'codex', model: 'gpt-6.1-sol' });
  assert.equal(task.model, 'gpt-6.1-sol');
  await repo.create(task);
  assert.equal((await repo.getById(task.id))?.model, 'gpt-6.1-sol');
  const changed = await repo.update(task.id, { model: 'gpt-5.6-luna' });
  assert.equal(changed?.model, 'gpt-5.6-luna');
  const cleared = await repo.update(task.id, { model: null });
  assert.equal(cleared?.model ?? undefined, undefined);
  assert.equal((await repo.getById(task.id))?.model, undefined, 'cleared model is stored as empty');
  db.close();
});

test('cards without a model keep using the agent default', async () => {
  const { db, repo } = freshRepo();
  const task = buildTask({ title: 'routine', agentType: 'claude' });
  assert.equal(task.model, undefined);
  await repo.create(task);
  assert.equal((await repo.getById(task.id))?.model, undefined);
  db.close();
});

test('model names are validated', () => {
  for (const ok of ['gpt-6.1-sol', 'gpt-5.6-luna', 'claude-opus-5-5', 'lab-local/deep', 'org/model:tag@v1']) assert.equal(isValidModelName(ok), true, ok);
  for (const bad of ['', ' ', 'two words', 'a;b', '$(x)', '../x', '-flag', 'x'.repeat(101), 5, null, undefined]) assert.equal(isValidModelName(bad), false, String(bad));
  assert.equal(validateTaskFields({ title: 't', model: 'bad name' }) !== null, true);
  assert.equal(validateTaskFields({ title: 't', model: 'gpt-6.1-sol' }), null);
  assert.equal(validateTaskFields({ title: 't', model: null }), null);
});
