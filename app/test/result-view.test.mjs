import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Asks } from '../core/chat/asks.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

await import('../web/result.js');
const parse = globalThis.parseApprovalResult;
const head = (q) => `[Result of the action the user approved ("${q}")]`;

test('an approved command that worked: one line with the command start, Done and exit 0; the output is kept for the fold', () => {
  const r = parse(`${head('Run on neon: echo hi > /tmp/out.txt')}\nDone.\nran: echo hi`);
  assert.equal(r.ok, true); assert.equal(r.code, 0); assert.equal(r.status, 'Done'); assert.equal(r.summary, 'Done · exit 0');
  assert.equal(r.action, 'Run on neon: echo hi > /tmp/out.txt'); assert.equal(r.output, 'ran: echo hi');
});

test('a failed command shows Failed and its exit code', () => {
  const r = parse(`${head('Run on remote1: false')}\nFailed (exit 3).\nboom\nsecond line`);
  assert.equal(r.ok, false); assert.equal(r.code, 3); assert.equal(r.summary, 'Failed · exit 3'); assert.equal(r.output, 'boom\nsecond line');
});

test('a long command is cut to its start; Done with no output keeps an empty output', () => {
  const long = `Run on neon: ${'x'.repeat(200)}`;
  const r = parse(`${head(long)}\nDone.\n`);
  assert.ok(r.short.length <= 64 && r.short.endsWith('…') && r.short.startsWith('Run on neon: xxx')); assert.equal(r.action, long); assert.equal(r.output, '');
});

test('other actions (one free-form line) and thrown errors stay neutral and show their first line; nothing is lost', () => {
  const r = parse(`${head('Mark done: Pay rent (todo.personal)')}\ndone`);
  assert.equal(r.ok, null); assert.equal(r.code, null); assert.equal(r.summary, 'done'); assert.equal(r.output, 'done');
  const e = parse(`${head('Run on neon: ls')}\nssh exit 255`); assert.equal(e.ok, null); assert.equal(e.summary, 'ssh exit 255');
  assert.equal(parse(`${head('x')}`).summary, 'Result');
});

test('only the approval-result message is condensed: the user\'s own words, answers and denials are left to the normal path', () => {
  for (const t of ['hello', 'Please run [Result of the action the user approved ("x")] again', '[Answer to your question "q"] yes', '[The user denied your proposal: "x". Do not do it.]', '']) assert.equal(parse(t), null);
  assert.equal(parse(undefined), null);
});

test('the assistant still gets the whole original text: Asks.answer builds the follow-up exactly as before, and the parser reads exactly that', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'res-')); let out = 'Done.\nran: echo hi';
  const executor = { prepare: async () => ({ args: { cmd: 'x' }, say: ['Run on neon: echo hi', 'Needs approval because it writes'] }), run: async () => out, followUp: () => true };
  const asks = new Asks({ dir, executor }); const q = await asks.buildApproval({ type: 'gateway_call', args: {} }, { user: 'claude', class: 'local' });
  const a = await asks.answer(q.data.askId, { choice: 'Approve' }, 'owner');
  assert.equal(a.followUp, '[Result of the action the user approved ("Run on neon: echo hi")]\nDone.\nran: echo hi');
  const r = parse(a.followUp); assert.equal(r.summary, 'Done · exit 0'); assert.equal(r.full, 'Done.\nran: echo hi');
});

test('the chat overlay uses the parser, and the page serves and loads it before the overlay', () => {
  const web = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
  assert.match(web('overlay.js'), /parseApprovalResult\?\.\(d\.text\)/); assert.match(web('index.html'), /result\.js[\s\S]*overlay\.js/);
  assert.match(readFileSync(new URL('../core/server/routes/pages.mjs', import.meta.url), 'utf8'), /'\/result\.js'/);
});
