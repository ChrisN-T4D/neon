// Tests for the research_folder gateway tool: one card, background run, opt-in secrets wall, and delivery.
// Covers approval flow, mode-only privacy (no folder-name privacy wall), opt-in secrets wall, and failure reporting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../core/gateway/gateway.mjs';
import { secretMarksForFile } from './user-marks.mjs';

secretMarksForFile({ home: '/home/neon' });

function world({ result = { answer: 'A [1].', sources: [{ n: 1, file: '/x', page: 1 }], files: 1, pages: 1, skipped: 0, unreadable: 0, passages: 1 }, fail = null } = {}) {
  const cards = [], runs = [], delivered = [];
  const asks = { buildApproval: async (x) => { cards.push(x); return { id: `c${cards.length}`, data: x }; }, checkPaused: () => null };
  const research = { run: async (o) => { runs.push(o); if (fail) throw new Error(fail); return result; } };
  const gw = createGateway({ devices: { known: () => ['host', 'neon'] }, ha: null, upstreams: {}, asks, audit: () => {}, home: '/home/neon', research, deliverResearch: async (caller, text) => { delivered.push({ caller, text }); } });
  return { gw, cards, runs, delivered };
}
const cloud = { user: 'claude', class: 'cloud' }, local = { user: 'opencode', class: 'local' };
const settle = () => new Promise((r) => setTimeout(r, 20));

test('one card for the whole lookup', async () => {
  const w = world();
  const r = await w.gw.call('research_folder', { folder: '/Documents/Textbooks', question: 'What does chapter 10 cover?' }, cloud);
  assert.ok(r.ev !== undefined);
  assert.equal(w.cards.length, 1);
  assert.equal(w.cards[0].args.tool, 'research_folder');
  assert.deepEqual(w.cards[0].args.args, { folder: '/Documents/Textbooks', question: 'What does chapter 10 cover?', source: 'nextcloud' });
  assert.equal(w.runs.length, 0);
});

test('the card says what Strata will read, and that nothing changes', () => {
  const w = world();
  const d = w.gw.describe('research_folder', { folder: '/Documents/Textbooks', question: 'Q here?', source: 'nextcloud' });
  assert.equal(d.say[0], 'Let Strata (the local model) research Nextcloud /Documents/Textbooks, read-only, to answer:');
  assert.ok(d.say.includes('Q here?'));
});

test('approved: it runs in the background and the answer goes to the conversation that asked', async () => {
  const w = world();
  const text = await w.gw.executeApproved('research_folder', { folder: '/Documents/Textbooks', question: 'What does chapter 10 cover?', source: 'nextcloud' }, cloud);
  assert.match(text, /^Research started in \/Documents\/Textbooks/);
  await settle();
  assert.equal(w.runs.length, 1);
  assert.equal(w.runs[0].folder, '/Documents/Textbooks');
  assert.equal(w.delivered.length, 1);
  assert.equal(w.delivered[0].caller, cloud);
  assert.ok(w.delivered[0].text.startsWith('[Research result for /Documents/Textbooks]'));
});

test('Nextcloud folder names do not block cloud research (privacy is opt-in mode / Connections only)', async () => {
  const w = world();
  const rCloud = await w.gw.call('research_folder', { folder: '/Private/course', question: 'What is in here?' }, cloud);
  assert.ok(rCloud.ev !== undefined);
  const rLocal = await w.gw.call('research_folder', { folder: '/Private/course', question: 'What is in here?' }, local);
  assert.ok(rLocal.ev !== undefined);
  const d = w.gw.describe('research_folder', { folder: '/Private/course', question: 'x?', source: 'nextcloud' });
  assert.equal(d.say.some((l) => /marked as private/.test(l)), false);
});

test('a lookup allows Nextcloud paths regardless of folder name, and skips opt-in secret files on a device', async () => {
  const w = world();
  await w.gw.executeApproved('research_folder', { folder: '/Documents', question: 'anything there?', source: 'nextcloud' }, cloud);
  await settle();
  const allow = w.runs[0].allow;
  assert.equal(allow('/Documents/a.txt'), true);
  assert.equal(allow('/Private/b.txt'), true);

  const w2 = world();
  await w2.gw.executeApproved('research_folder', { folder: '/home/neon/Documents', question: 'anything there?', source: 'device', machine: 'host' }, cloud);
  await settle();
  const allowDevCloud = w2.runs[0].allow;
  assert.equal(allowDevCloud('/home/neon/Documents/a.txt'), true);
  assert.equal(allowDevCloud('/home/neon/Documents/.env'), false);
  assert.equal(allowDevCloud('/home/neon/.ssh/id_ed25519'), false);

  const w3 = world();
  await w3.gw.executeApproved('research_folder', { folder: '/home/neon/Documents', question: 'anything there?', source: 'device', machine: 'host' }, local);
  await settle();
  const allowDevLocal = w3.runs[0].allow;
  assert.equal(allowDevLocal('/home/neon/Documents/a.txt'), true);
  assert.equal(allowDevLocal('/home/neon/Documents/.env'), false);
});

test('a failed run still reports back', async () => {
  const w2 = world({ fail: 'Strata is down' });
  await w2.gw.executeApproved('research_folder', { folder: '/Documents', question: 'anything there?', source: 'nextcloud' }, cloud);
  await settle();
  assert.match(w2.delivered[0].text, /^\[Research for \/Documents failed: Strata is down\]/);
});

test('bad requests are refused before any card', async () => {
  const w = world();
  const before = w.cards.length;
  await assert.rejects(
    w.gw.call('research_folder', { folder: 'Documents', question: 'What is here?' }, cloud),
    /full path/
  );
  await assert.rejects(
    w.gw.call('research_folder', { folder: '/Documents/../Private', question: 'What is here?' }, cloud),
    /\.\./
  );
  await assert.rejects(
    w.gw.call('research_folder', { folder: '/Documents', question: 'hi' }, cloud),
    /question/
  );
  await assert.rejects(
    w.gw.call('research_folder', { folder: '/home/neon/.ssh', question: 'what keys are here?', source: 'device', machine: 'host' }, cloud),
    /secrets wall/
  );
  assert.equal(w.cards.length, before);
});
