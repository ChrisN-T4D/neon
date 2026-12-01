// Tests for the research lane: Nextcloud and device sources, walls, PDF pages, and the result text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createResearch, researchText } from '../core/research/research.mjs';

const FILES = { '/School Work/Textbook/Chapter 9.txt': 'Chapter 9 Experiential Models. Satir and Whitaker focus on emotional experience.', '/School Work/Textbook/Chapter 10.txt': 'Chapter 10 The Structural Model. Minuchin describes boundaries, subsystems and family structure.', '/School Work/Grades/grades.txt': 'Student A: 91' };
const TREE = { '/School Work': [{ name: 'Textbook', dir: true }, { name: 'Grades', dir: true }], '/School Work/Textbook': [{ name: 'Chapter 9.txt' }, { name: 'Chapter 10.txt' }, { name: 'cover.jpg' }], '/School Work/Grades': [{ name: 'grades.txt' }] };

const nc = (tree) => ({ entries: async (p) => (tree[p] ?? []).map((x) => ({ name: x.name, dir: !!x.dir, size: 1, modified: '' })), bytes: async (p) => Buffer.from(FILES[p] ?? '') });

function model(reply) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, o) => {
      calls.push({ url, body: JSON.parse(o.body) });
      return { ok: true, json: async () => ({ choices: [{ message: { content: typeof reply === 'function' ? reply(JSON.parse(o.body)) : reply } }] }) };
    },
  };
}

const llm = () => ({ baseUrl: 'http://strata:11400/v1', model: 'strata', apiKey: '' });

test('the model answers from the passages the code picked, and its citations become sources', async () => {
  const m = model('The structural model is about boundaries and subsystems [1].');
  const r = createResearch({ nextcloud: nc(TREE), llm, fetchImpl: m.fetchImpl });
  const out = await r.run({ folder: '/School Work', question: 'What does the structural model say about boundaries?' });
  assert(out.answer.includes('boundaries'));
  assert(out.sources.length === 1);
  assert(out.sources[0].file === '/School Work/Textbook/Chapter 10.txt');
  assert(out.files === 3);
  assert(m.calls.length === 1);
  assert(m.calls[0].url === 'http://strata:11400/v1/chat/completions');
  const user = m.calls[0].body.messages[1].content;
  assert(user.includes('[1] /School Work/Textbook/Chapter 10.txt'));
  assert(user.includes('Question: What does the structural model say about boundaries?'));
});

test('allow() leaves walled files out, and the result says so', async () => {
  const m = model('The structural model is about boundaries and subsystems [1].');
  const r = createResearch({ nextcloud: nc(TREE), llm, fetchImpl: m.fetchImpl });
  const out = await r.run({ folder: '/School Work', question: 'What does the structural model say about boundaries?', allow: (p) => !p.includes('/Grades/') });
  assert(out.files === 2);
  assert(out.skipped === 1);
  assert(!m.calls[0].body.messages[1].content.includes('Student A'));
});

test('nothing matching: no model call', async () => {
  const m = model('unused');
  const r = createResearch({ nextcloud: nc(TREE), llm, fetchImpl: m.fetchImpl });
  const out = await r.run({ folder: '/School Work', question: 'Which recipes use saffron?' });
  assert(out.passages === 0);
  assert(out.answer.includes('Nothing in /School Work matched'));
  assert(m.calls.length === 0);
});

test('a device folder: listed with find, text read with readFile, PDFs with pdftotext', async () => {
  const ran = [];
  const devices = {
    runCommand: async (d, cmd) => {
      ran.push(cmd);
      if (cmd.startsWith('find ')) return { ok: true, code: 0, output: '/home/owner/notes/a.md\n/home/owner/notes/b.pdf\n' };
      if (cmd.startsWith('pdftotext ')) return { ok: true, code: 0, output: 'page one text\fsubsystems and boundaries on page two' };
      return { ok: false, code: 1, output: '' };
    },
    readFile: async () => 'nothing useful here',
  };
  const m = model('See [1].');
  const r = createResearch({ devices, llm, fetchImpl: m.fetchImpl });
  const out = await r.run({ source: 'device', device: 'mainhost', folder: '/home/owner/notes', question: 'boundaries and subsystems' });
  assert.deepStrictEqual(out.sources[0], { n: 1, file: '/home/owner/notes/b.pdf', page: 2 });
  assert(ran[0].startsWith("find '/home/owner/notes'"));
  assert(ran.some((c) => c.startsWith('pdftotext ') && c.includes("'/home/owner/notes/b.pdf'")));
});

test('researchText lists the sources and what was read', () => {
  const text = researchText({ folder: '/School Work', question: 'Q?' }, { answer: 'A [1].', sources: [{ n: 1, file: '/x.pdf', page: 4 }], files: 3, pages: 10, skipped: 1, unreadable: 0, passages: 2 });
  assert(text.startsWith('[Research result for /School Work]'));
  assert(text.includes('[1] /x.pdf, page 4'));
  assert(text.includes('Strata read 3 files, 10 pages; 2 passages used; 1 file left out by the walls'));
});
