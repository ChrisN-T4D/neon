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
const shown = (p) => p.body.filter((s) => s.kind === 'text').map((s) => s.text).join('\n\n'); // the text on screen (cards aside)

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

test('a quoted block becomes a draft card titled by the bold line above it, where it stood', () => {
  const p = parse(LETTER);
  assert.equal(p.drafts.length, 1);
  const d = p.drafts[0];
  assert.equal(d.kind, 'draft');
  assert.equal(d.title, 'Master letter');
  assert.equal(d.note, 'one per claim; one page; plain text for faxing');
  assert.ok(d.text.startsWith('[Date]'));
  assert.ok(d.text.includes('**Re: Request to reprocess claim [claim ID]**'), 'bold is kept for display, stripped only when copying');
  assert.ok(!/^>/m.test(d.text), 'the quote markers are gone');
  assert.ok(!shown(p).includes('Master letter'), 'the title line moved into the card');
  assert.ok(!shown(p).includes('I am requesting'), 'the draft text is not repeated in the text');
  assert.deepEqual(p.body.map((s) => s.kind), ['draft', 'facts', 'text'], 'the order it was written in');
  assert.equal(p.rest, '', 'nothing is collapsed');
});

test('what the assistant still needs becomes questions, and so do list items ending in ? and the closing paragraph', () => {
  const p = parse(LETTER);
  assert.deepEqual(p.questions, [
    'Is the second visit a repeat of the first?',
    'Which claim ID goes with which date.',
    'Whether anything told you to choose a dentist.',
  ]);
  assert.ok(!shown(p).includes('What I still need'));
  assert.ok(!shown(p).includes('Which claim ID goes with which date'));
  assert.ok(shown(p).includes('Send each claim as its own fax'), 'ordinary list items stay');
  assert.ok(shown(p).includes("With those, I'll write the final letters."), 'a closing sentence that asks nothing stays');
});

test('a closing "Tell me ..." paragraph is a question; its now-empty heading goes with it', () => {
  const p = parse('**Notes**\n- One thing.\n\n**To make the final letters**\nTell me which ID goes with which date, and I will fill them in.');
  assert.deepEqual(p.questions, ['Tell me which ID goes with which date, and I will fill them in.']);
  assert.equal(shown(p), '**Notes**\n- One thing.');
});

test('a section that is only values becomes the details card; other values are gathered under it', () => {
  const p = parse(LETTER, 'Fax it to 555-010-0199 today.');
  assert.equal(p.facts.title, 'Claim IDs, ready to paste');
  assert.deepEqual(p.facts.rows.slice(0, 2), [
    { label: 'Pat', value: 'ab12cd34ef56', kind: 'id' },
    { label: 'Sam', value: 'zx98wv76ut54', kind: 'id' },
  ]);
  assert.ok(p.facts.rows.some((r) => r.value === '555-010-0199' && r.kind === 'phone'), 'a value from the head is added once');
  assert.ok(!shown(p).includes('ready to paste'));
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
  assert.deepEqual(p.body, [{ kind: 'text', text: plain }]);
  assert.equal(p.rest, '');
});

test('a short quoted phrase stays inline; a fenced block of code becomes a code card', () => {
  const p = parse('Say "no" to the offer.\n\n> "I was not told."\n\n**Run this**\n```bash\nnpm test\nnpm run lint\n```\n');
  assert.equal(p.drafts.length, 1);
  assert.equal(p.drafts[0].kind, 'code');
  assert.equal(p.drafts[0].title, 'Run this');
  assert.equal(p.drafts[0].lang, 'bash');
  assert.equal(p.drafts[0].text, 'npm test\nnpm run lint');
  assert.ok(shown(p).includes('> "I was not told."'));
});

test('an unclosed fence is left alone rather than swallowing the rest', () => {
  const p = parse('Before.\n\n```js\nconst a = 1;\nconst b = 2;');
  assert.deepEqual(p.drafts, []);
  assert.ok(shown(p).includes('const b = 2;'));
});

test('an ordinary "I need" heading with no list under it is left alone', () => {
  const p = parse('**What I need to change**\n\n> not a draft\n');
  assert.deepEqual(p.questions, []);
  assert.ok(shown(p).includes('What I need to change'));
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
  assert.equal(shown(p), '', 'only the cards and the questions are left');
  assert.equal(p.rest, '');
});

// What you have to decide about must be on screen: a plan is never left under "Read the rest" while a question points at it.
const PLAN_REPLY = `**What I checked**
- The index lives in one folder.

**Plan**
1. Label each room on acme-host: 10.0.0.7.
2. Add a page per room, then call 555-010-0199 to confirm.
- Should old pages be kept? Decided during step 2.

**What I need from you**
- Do you approve this plan?`;

test('a plan section is framed where it stands: nothing is plucked from it, and checks above it are collapsed', () => {
  const p = parse(PLAN_REPLY);
  assert.deepEqual(p.plans.map((x) => x.title), ['Plan']);
  assert.ok(p.plans[0].text.includes('1. Label each room'));
  assert.ok(p.plans[0].text.includes('Should old pages be kept?'), 'a question inside the plan stays in it');
  assert.deepEqual(p.questions, ['Do you approve this plan?']);
  assert.equal(p.facts, null, 'values in a plan are not gathered into a details card');
  assert.ok(p.rest.includes('The index lives in one folder'));
  assert.ok(!shown(p).includes('Label each room'));
});

test('options and ### plans keep their sub-sections, up to what comes after them', () => {
  const p = parse('**Options to finish**\n**Option A**\nBatch the inserts.\n**Option B**\nResend the job.\n\n**What happened**\nIt timed out.');
  assert.equal(p.plans.length, 1);
  assert.ok(p.plans[0].text.includes('Batch the inserts') && p.plans[0].text.includes('Resend the job'));
  assert.equal(shown(p), '**What happened**\nIt timed out.');

  assert.deepEqual(parse('**Design questions**\n- Keep the old theme?').questions, ['Keep the old theme?'], 'a question heading is not a plan');
  assert.deepEqual(parse('**Steps I took**\n1. Read the log.').plans, [], 'a record of what was done is not a plan');
  assert.deepEqual(parse('For the other chat, once you are happy:\nPaste it there.').plans, [], 'a lead-in line is not a plan');
  assert.equal(parse('**How it would map onto ours**\nOne page per room.').plans.length, 1);

  const q = parse('### Proposed Plan\n**Wrist**\nBend it less.\n**Jump**\nShorten it.\n\n### Notes\nOld render kept.');
  assert.deepEqual(q.plans.map((x) => x.title), ['Proposed Plan']);
  assert.ok(q.plans[0].text.includes('Shorten it.'));
  assert.ok(shown(q).includes('Old render kept'));
});

test('a code block inside a plan is a card inside it, in its place', () => {
  const p = parse('**Plan**\n1. Stop the job.\nThen run:\n```\nnpm test\n```\n2. Start it again.');
  assert.deepEqual(p.body.map((s) => s.kind), ['plan']);
  assert.deepEqual(p.plans[0].items.map((s) => s.kind), ['text', 'code', 'text']);
  assert.equal(p.drafts[0].title, 'Then run');
});

test('a question closing the reply right after a plan still goes to the ask bubble', () => {
  const p = parse('**Plan**\n1. Copy the files.\n2. Restart.\n\nShall I go ahead?');
  assert.deepEqual(p.questions, ['Shall I go ahead?']);
  assert.ok(!p.plans[0].text.includes('Shall I'));
});

// The failure this guards against: what was needed to answer the questions sat collapsed, because its paragraphs had no "plan" heading.
const UNHEADED = `Start by opening front.md.

| Wing | Notes |
|---|---|
| Lab | \`acme-host\` and pipes \\| kept |
| Home | 4 rooms |

The rooms were placed by their titles only.

Sorting also turned up 2 things to fix:
- **Stale page** for the printer.
- **Two copies** of one note.

I took your "yup" to mean the drafts, not the move.

For the other chat, once you are happy:
\`\`\`
Build drafts/rooms
\`\`\`

**What I need from you**
- Are the wings right?
- Should I move the files?`;

test('everything needed to answer is on screen, in order; only labelled checks are collapsed', () => {
  const p = parse(UNHEADED);
  assert.equal(p.rest, '', 'nothing is hidden');
  assert.deepEqual(p.plans, []);
  assert.deepEqual(p.body.map((s) => s.kind), ['text', 'code']);
  for (const part of ['front.md', '| Lab |', 'titles only', '2 things to fix', '"yup"']) assert.ok(shown(p).includes(part), part);
  assert.equal(p.drafts[0].text, 'Build drafts/rooms', 'a one-line command is a card with Copy, not stray backticks');
  assert.deepEqual(p.questions, ['Are the wings right?', 'Should I move the files?']);

  const checked = parse('Done.\n\n**What I checked**\n\n- One.\n- Two.\n\nOne thing I could not check: the phone.\n\n**Verification**\n```\nok 12\n```\n\n**Verification steps for you**\n- Open the page.\n\n**What I found**\n- A stale lock.');
  assert.ok(checked.rest.includes('- Two.') && checked.rest.includes('ok 12'));
  for (const part of ['could not check', 'Open the page', 'A stale lock']) assert.ok(shown(checked).includes(part), part);
  assert.deepEqual(checked.drafts, [], 'output under a check stays collapsed with it');

  assert.deepEqual(parse('**What I checked**\n- Is it still needed?\n- Yes.').questions, ['Is it still needed?'], 'a question is never left collapsed');
});

test('the page draws tables, lists and headings, and says the words without the markup', () => {
  const out = box.NeonReplyParts.mount(UNHEADED, 'Ready.', { doc: fakeDoc(), copy: async () => true });
  const all = out.cards.flatMap((c) => walk(c));
  const tags = all.map((n) => n.tag);
  assert.equal(tags.filter((t) => t === 'table').length, 1);
  assert.deepEqual(plain(all.filter((n) => n.tag === 'th').map(textOf)), ['Wing', 'Notes']);
  assert.equal(all.filter((n) => n.tag === 'td').length, 4);
  assert.ok(all.some((n) => n.tag === 'td' && textOf(n) === 'acme-host and pipes | kept'), 'an escaped pipe stays in its cell');
  assert.equal(all.filter((n) => n.tag === 'li').length, 2);
  assert.ok(!textOf(out.cards[0]).includes('|---'), 'no raw table rows');
  assert.equal(out.rest, null, 'no background, so nothing to collapse');
  assert.match(out.say, /Lab, acme-host/);
  assert.ok(!/\||\*\*|```/.test(out.say.replace('pipes | kept', '')), out.say);

  const numbered = box.NeonReplyParts.mount('1. One\n   - part\n2. Two\n\nText.\n\n3. Three', 'x', { doc: fakeDoc() });
  const nodes = numbered.cards.flatMap((c) => walk(c));
  assert.deepEqual(plain(nodes.filter((n) => n.tag === 'li').map((n) => n.attrs.value ?? n.className)), ['1', 'neon-md-sub', '2', '3']);
});

test('nothing needed means no ask bubble: courtesy closers and "Nothing right now" are not questions', () => {
  for (const reply of [
    'All done.\n\nLet me know if you have any questions.',
    'All done.\n\nTell me if anything looks off.',
    'All done.\n\nAnything else?',
    '**Result**\nIt passed.\n\n**What I need from you**\nNothing right now.',
    '**Result**\nIt passed.\n\n**What I need from you**\n- None, this one is finished.',
  ]) assert.deepEqual(parse(reply).questions, [], reply);
  assert.deepEqual(parse('Built.\n\nLet me know if you want me to restart it.').questions, ['Let me know if you want me to restart it.'], 'a real decision is still asked');
});

test('the plan card stands first after the collapsed checks, and the prompt says what gets collapsed', async () => {
  const out = box.NeonReplyParts.mount(PLAN_REPLY, 'A plan is ready.', { doc: fakeDoc(), copy: async () => true });
  assert.equal(out.cards[0].className, 'neon-card neon-card-plan');
  assert.match(textOf(out.cards[0]), /Label each room/);
  assert.ok(out.rest, 'the checks are there to open');
  const chat = fs.readFileSync(new URL('../web/overlay-v1.js', import.meta.url), 'utf8');
  assert.match(chat, /cards, askSlot, detailEl/, 'what you act on comes before the background');
  const { buildSystemPrompt } = await import('../src/sessions/budget.mjs');
  const prompt = buildSystemPrompt({ page: 'chat' });
  assert.match(prompt, /\*\*Plan\*\*/);
  assert.match(prompt, /If you need nothing, leave that heading out/);
  assert.match(prompt, /except sections headed \*\*What I checked\*\*, \*\*Verified\*\*, \*\*Evidence\*\* or \*\*Background\*\*/);
});
