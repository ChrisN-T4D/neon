import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// web/ui/reply-parts.js is a classic browser script (it sets NeonReplyParts on the page); parse/scan/inline need no DOM, so load it into a bare context.
const box = { setTimeout: () => 0 }; // no real timers: the copy/Word buttons only flash their label back later
vm.runInNewContext(fs.readFileSync(new URL('../web/ui/reply-parts.js', import.meta.url), 'utf8'), box);
const { parse: rawParse, scan: rawScan, inline: rawInline } = box.NeonReplyParts;
const plain = (x) => JSON.parse(JSON.stringify(x)); // the script ran in its own context: copy its results so deepStrictEqual compares like with like
const parse = (...a) => plain(rawParse(...a)), scan = (...a) => plain(rawScan(...a)), inline = (...a) => plain(rawInline(...a));

// Made-up details; the shapes (bold title over a > block, a "still need" section, a ready-to-paste list) are what real replies look like.
const LETTER = `**Master letter (one per claim; one page; plain text for faxing)**

> [Date]
>
> Acme Dental, Claims Review
> By fax: 555-010-0199
>
> **Re: Request to reprocess claim [claim ID]**
> Patient: [full name]  Member ID: [ID]
>
> To the claims reviewer:
>
> I am requesting that the claim above be reprocessed. Please reply to [name].

**Claim IDs, ready to paste**
- ab12cd34ef56 (Pat)
- zx98wv76ut54 (Sam)

**Before you fax**
- Send each claim as its own fax and keep the confirmation page.
- Is the second visit a repeat of the first?

**What I still need**
- Which claim ID goes with which date.
- Whether anything told you to choose a dentist.

With those, I'll write the final letters.`;

test('a quoted block becomes a draft card titled by the bold line above it, which leaves the rest', () => {
  const p = parse(LETTER);
  assert.equal(p.drafts.length, 1);
  const d = p.drafts[0];
  assert.equal(d.kind, 'draft');
  assert.equal(d.title, 'Master letter');
  assert.equal(d.note, 'one per claim; one page; plain text for faxing');
  assert.ok(d.text.startsWith('[Date]'));
  assert.ok(d.text.includes('**Re: Request to reprocess claim [claim ID]**'), 'bold is kept for display, stripped only when copying');
  assert.ok(!/^>/m.test(d.text), 'the quote markers are gone');
  assert.ok(!p.rest.includes('Master letter'), 'the title line moved into the card');
  assert.ok(!p.rest.includes('I am requesting'), 'the draft text is not repeated in the rest');
});

test('what the assistant still needs becomes questions, and so do list items ending in ? and the closing paragraph', () => {
  const p = parse(LETTER);
  assert.deepEqual(p.questions, [
    'Is the second visit a repeat of the first?',
    'Which claim ID goes with which date.',
    'Whether anything told you to choose a dentist.',
  ]);
  assert.ok(!p.rest.includes('What I still need'));
  assert.ok(!p.rest.includes('Which claim ID goes with which date'));
  assert.ok(p.rest.includes('Send each claim as its own fax'), 'ordinary list items stay');
  assert.ok(p.rest.includes("With those, I'll write the final letters."), 'a closing sentence that asks nothing stays');
});

test('a closing "Tell me ..." paragraph is a question; its now-empty heading goes with it', () => {
  const p = parse('**Notes**\n- One thing.\n\n**To make the final letters**\nTell me which ID goes with which date, and I will fill them in.');
  assert.deepEqual(p.questions, ['Tell me which ID goes with which date, and I will fill them in.']);
  assert.equal(p.rest, '**Notes**\n- One thing.');
});

test('a section that is only values becomes the details card; other values are gathered under it', () => {
  const p = parse(LETTER, 'Fax it to 555-010-0199 today.');
  assert.equal(p.facts.title, 'Claim IDs, ready to paste');
  assert.deepEqual(p.facts.rows.slice(0, 2), [
    { label: 'Pat', value: 'ab12cd34ef56', kind: 'id' },
    { label: 'Sam', value: 'zx98wv76ut54', kind: 'id' },
  ]);
  assert.ok(p.facts.rows.some((r) => r.value === '555-010-0199' && r.kind === 'phone'), 'a value from the head is added once');
  assert.ok(!p.rest.includes('ready to paste'));
});

test('one lone value is highlighted but does not get its own card; two do', () => {
  assert.equal(parse('Call 555-010-0199 first.').facts, null);
  const two = parse('Call 555-010-0199 first.\n\nThen see https://example.com/help.');
  assert.equal(two.facts.title, 'Details mentioned');
  assert.deepEqual(two.facts.rows.map((r) => r.kind), ['phone', 'url']);
});

test('nothing to take out leaves the text exactly as it was', () => {
  const plain = 'A short note.\n\n- first\n- second\n\nAnd that is it.';
  const p = parse(plain);
  assert.deepEqual(p.drafts, []);
  assert.deepEqual(p.questions, []);
  assert.equal(p.facts, null);
  assert.equal(p.rest, plain);
});

test('a short quoted phrase stays inline; a fenced block of code becomes a code card', () => {
  const p = parse('Say "no" to the offer.\n\n> "I was not told."\n\n**Run this**\n```bash\nnpm test\nnpm run lint\n```\n');
  assert.equal(p.drafts.length, 1);
  assert.equal(p.drafts[0].kind, 'code');
  assert.equal(p.drafts[0].title, 'Run this');
  assert.equal(p.drafts[0].lang, 'bash');
  assert.equal(p.drafts[0].text, 'npm test\nnpm run lint');
  assert.ok(p.rest.includes('> "I was not told."'));
});

test('an unclosed fence is left alone rather than swallowing the rest', () => {
  const p = parse('Before.\n\n```js\nconst a = 1;\nconst b = 2;');
  assert.deepEqual(p.drafts, []);
  assert.ok(p.rest.includes('const b = 2;'));
});

test('an ordinary "I need" heading with no list under it is left alone', () => {
  const p = parse('**What I need to change**\n\n> not a draft\n');
  assert.deepEqual(p.questions, []);
  assert.ok(p.rest.includes('What I need to change'));
});

test('scan finds links, emails, phone and fax numbers, amounts and ID-like codes, and nothing in ordinary words or dates', () => {
  const kinds = (s) => scan(s).map((x) => `${x.kind}:${x.text}`);
  assert.deepEqual(kinds('See https://example.com/a/b, then email pat@example.org or call (555) 010-0199.'),
    ['url:https://example.com/a/b', 'email:pat@example.org', 'phone:(555) 010-0199']);
  assert.deepEqual(kinds('Owed $1,250.00 on ab12cd34ef56.'), ['money:$1,250.00', 'id:ab12cd34ef56']);
  assert.deepEqual(kinds('On 2026-12-14 version 1.0.1 of claude-opus-5-5 ran on 10.0.0.7 in the overlay-v1 build.'), []);
  assert.deepEqual(kinds('The link (https://example.com/x).'), ['url:https://example.com/x'], 'closing punctuation is not part of the link');
});

test('inline pieces: bold, code, [blanks] and values, with nothing else interpreted', () => {
  const segs = inline('**Fax**: 555-010-0199 for [Name] via `npm test`', { chips: true, placeholders: true });
  assert.deepEqual(segs.map((s) => [s.text, s.bold ? 'b' : s.code ? 'c' : s.ph ? 'ph' : s.kind ?? '']),
    [['Fax', 'b'], [': ', ''], ['555-010-0199', 'phone'], [' for ', ''], ['[Name]', 'ph'], [' via ', ''], ['npm test', 'c']]);
  assert.deepEqual(inline('[Name] 555-010-0199').map((s) => s.text), ['[Name] 555-010-0199'], 'no marks unless asked for');
});

// The chat itself is one big page script, so check the wiring is in place.
test('the chat loads reply-parts.js and uses it for "Read the rest"', () => {
  const html = fs.readFileSync(new URL('../web/ui/index.html', import.meta.url), 'utf8');
  const chat = fs.readFileSync(new URL('../web/overlay-v1.js', import.meta.url), 'utf8');
  assert.match(html, /<script src="\/reply-parts\.js"><\/script>/);
  assert.ok(html.indexOf('/reply-parts.js') < html.indexOf('/overlay.js'), 'reply-parts.js loads before overlay.js');
  assert.match(chat, /NeonReplyParts\?\.mount/);
  assert.match(chat, /finish\(\)/, 'a streamed reply is split into cards when it is sealed');
  assert.match(chat, /word: saveWord/, 'draft cards get a Word button');
  assert.ok(html.indexOf('/docx.js') > -1 && html.indexOf('/docx.js') < html.indexOf('/reply-parts.js'), 'docx.js loads before reply-parts.js');
});

// A bare-bones stand-in for the DOM, enough to build the cards and read back what came out.
function fakeDoc() {
  const node = (tag) => ({
    tag, className: '', children: [], dataset: {}, attrs: {}, listeners: {}, nodeType: 1, tabIndex: 0, title: '', type: '',
    classList: { add() {}, remove() {} },
    append(...k) { this.children.push(...k); },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(t, f) { this.listeners[t] = f; },
  });
  return { createElement: node, createTextNode: (text) => ({ nodeType: 3, text: String(text) }) };
}
const walk = (n, out = []) => { out.push(n); for (const k of n.children ?? []) walk(k, out); return out; };
const textOf = (n) => (n.nodeType === 3 ? n.text : (n.children ?? []).map(textOf).join(''));

const TWO_LETTERS = `**Letter to Acme (first draft)**
> Dear Acme Claims,
>
> Please reprocess claim ab12cd34ef56. My member ID is [member ID].
>
> Sincerely,
> [your name]

**Letter to Beta Health**
> Dear Beta Health,
>
> Please send me a copy of my file.
>
> Thank you,
> [your name]`;

test('Word buttons: one per draft plus one for all of them, only when the page can make a Word file', async () => {
  const none = box.NeonReplyParts.mount(TWO_LETTERS, 'Two letters.', { doc: fakeDoc() });
  assert.equal(none.cards.flatMap((c) => walk(c)).filter((n) => /neon-card-word/.test(n.className)).length, 0, 'no Word buttons without opts.word');

  const calls = [];
  const out = box.NeonReplyParts.mount(TWO_LETTERS, 'Two letters.', { doc: fakeDoc(), copy: async () => true, word: async (name, pages) => { calls.push({ name, pages: plain(pages) }); return true; } });
  const buttons = out.cards.flatMap((c) => walk(c)).filter((n) => /neon-card-word/.test(n.className));
  assert.equal(buttons.length, 3, 'one per letter and one for all of them');
  assert.match(textOf(buttons[2]), /All 2 drafts/);
  for (const b of buttons) await b.listeners.click();
  assert.deepEqual(calls.map((c) => [c.name, c.pages.length]), [['letter-to-acme', 1], ['letter-to-beta-health', 1], ['drafts', 2]]);
  assert.match(calls[0].pages[0], /Dear Acme Claims,/);
  assert.match(calls[2].pages[1], /Dear Beta Health,/, 'the all-drafts file has each letter on its own page');
});

test('a single draft gets a Word button but no "all drafts" one', () => {
  const out = box.NeonReplyParts.mount('**Short note**\n> Hi Sam,\n>\n> Running late, start without me.\n> Pat', 'Done.', { doc: fakeDoc(), word: () => true });
  const labels = out.cards.flatMap((c) => walk(c)).filter((n) => /neon-card-word/.test(n.className)).map(textOf);
  assert.deepEqual(plain(labels), ['Word']);
});

// The prompt asks the model for exactly this shape, so the parser must turn it into a draft card and one question bubble.
test('the reply shape the system prompt asks for comes out as draft cards and one ask bubble', async () => {
  const { buildSystemPrompt } = await import('../src/sessions/budget.mjs');
  const prompt = buildSystemPrompt({ page: 'chat' });
  assert.match(prompt, /<<<DETAIL>>>/);
  assert.match(prompt, /block quote/);
  assert.match(prompt, /\*\*What I need from you\*\*/);

  const reply = `${TWO_LETTERS}

**What I need from you**
- Which member ID goes on the Acme letter?
- Should the Beta Health letter go by fax or by mail?`;
  const p = parse(reply, 'Two letters are ready.');
  assert.deepEqual(p.drafts.map((d) => d.title), ['Letter to Acme', 'Letter to Beta Health']);
  assert.deepEqual(p.questions, ['Which member ID goes on the Acme letter?', 'Should the Beta Health letter go by fax or by mail?']);
  assert.equal(p.rest.trim(), '', 'nothing is left over in Read the rest');
});
