'use strict';
// Reply parts for the chat. A reply's detail is one long piece of text; this lays it out so it can be read. The rule: everything is on screen,
// in the order it was written. Only a section that is plainly labelled as a record of checking ("What I checked", "Verified", "Evidence",
// "Background") is collapsed. No other guess about what matters is made: guessing from headings hid things that were needed to answer.
//  - text: headings, lists, tables, quotes and paragraphs are drawn as such.
//  - plans: a section headed as a plan, options, a proposal, a mapping or the next steps is framed as its own card, where it stands. No
//    questions or details are plucked out of it.
//  - drafts and code: a quoted block (`> ...`) or a fenced block, with the line above it as its title, becomes a card with its own Copy.
//    [Bracketed blanks] in a draft are highlighted, so it is clear what is left to fill in.
//  - questions: what the assistant needs from you (a "What I still need" section, list items that end in "?", a closing "Tell me ..."
//    paragraph) is moved into its own bubble after the text. No need, no bubble: courtesy closers ("any questions?") and "nothing needed"
//    are not questions.
//  - details: links, e-mail addresses, phone and fax numbers, amounts and ID-like codes are highlighted wherever they appear (tap to
//    copy), and gathered into one card when there are several; a section that is only such values ("Claim IDs, ready to paste") becomes
//    that card.
// All of it is plain code on the finished text (no model in the loop), so it behaves the same every time. Nothing is dropped, and the
// message's Copy button still copies the whole original text.
// parse() is pure and runs under node (v1/test/reply-parts.test.mjs); mount() builds the DOM and is the only part that needs a page.
(function (root) {
  const clean = (s) => String(s ?? '').replace(/\*\*|__/g, '').replace(/`/g, '').replace(/\s+/g, ' ').trim();
  const stripBold = (s) => String(s ?? '').replace(/\*\*|__/g, '');

  // ---------- values worth highlighting ----------
  const PATTERNS = [
    ['url', /https?:\/\/[^\s<>"`]+/g],
    ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g],
    ['phone', /(?<![\w-])(?:\+?1[ .-])?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\w-])/g],
    ['money', /(?<![\w$])\$\d[\d,]*(?:\.\d{2})?(?!\w)/g],
    ['id', /(?<![\w-])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{8,}(?![\w-])/g],
  ];
  const KIND_LABEL = { url: 'Link', email: 'Email', phone: 'Phone', money: 'Amount', id: 'ID' };

  /** Non-overlapping spans {start, end, kind, text} of values in one piece of text, in order. */
  function scan(text) {
    const s = String(text ?? '');
    const spans = [];
    const free = (a, b) => spans.every((x) => b <= x.start || a >= x.end);
    for (const [kind, re] of PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s))) {
        let v = m[0];
        if (kind === 'url') v = v.replace(/[.,;:!?)\]}'*]+$/, ''); // sentence punctuation is not part of the link
        if (!v) continue;
        const start = m.index, end = start + v.length;
        if (free(start, end)) spans.push({ start, end, kind, text: v });
      }
    }
    return spans.sort((a, b) => a.start - b.start);
  }

  /**
   * Splits one line of text into display pieces: {text, bold?, code?, ph?, kind?}. `kind` marks a value to highlight (chips: true);
   * `ph` marks a [bracketed blank] (placeholders: true). **bold** and `code` are honoured; nothing else is interpreted.
   */
  function inline(text, opts = {}) {
    const out = [];
    const plain = (s, bold) => {
      if (!s) return;
      const marks = [];
      if (opts.placeholders) for (const m of s.matchAll(/\[[^\]\n]{1,60}\]/g)) marks.push({ start: m.index, end: m.index + m[0].length, ph: true });
      if (opts.chips) for (const sp of scan(s)) if (marks.every((x) => sp.end <= x.start || sp.start >= x.end)) marks.push(sp);
      marks.sort((a, b) => a.start - b.start);
      let at = 0;
      for (const mk of marks) {
        if (mk.start > at) out.push({ text: s.slice(at, mk.start), ...(bold ? { bold: true } : {}) });
        out.push({ text: s.slice(mk.start, mk.end), ...(bold ? { bold: true } : {}), ...(mk.ph ? { ph: true } : { kind: mk.kind }) });
        at = mk.end;
      }
      if (at < s.length) out.push({ text: s.slice(at), ...(bold ? { bold: true } : {}) });
    };
    const src = String(text ?? '');
    const re = /`([^`\n]+)`|\*\*([^*\n]+?)\*\*/g;
    let last = 0, m;
    while ((m = re.exec(src))) {
      if (m.index > last) plain(src.slice(last, m.index), false);
      if (m[1] !== undefined) out.push({ text: m[1], code: true }); else plain(m[2], true);
      last = m.index + m[0].length;
    }
    if (last < src.length) plain(src.slice(last), false);
    return out;
  }

  // ---------- blocks ----------
  const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/;
  const FENCE_OPEN = /^\s*```(\S*)\s*$/;
  const FENCE_CLOSE = /^\s*```\s*$/;

  function headingOf(line) {
    const t = line.trim();
    let m;
    if ((m = /^#{1,6}\s+(.+?)\s*#*$/.exec(t))) return m[1];
    if ((m = /^\*\*([^*]+)\*\*\s*:?$/.exec(t)) || (m = /^__([^_]+)__\s*:?$/.exec(t))) return m[1].replace(/:$/, '');
    if (t.length <= 70 && t.endsWith(':') && !/^[-*>\d]/.test(t)) return t.slice(0, -1);
    return null;
  }

  // Splits text into blocks: heading, list, quote, fence, para. `gap` says a blank line came before the block, so the text can be put back together as it was.
  function blocksOf(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0, gap = false;
    const startsOther = (l) => FENCE_OPEN.test(l) || /^\s*>/.test(l) || LIST_ITEM.test(l) || headingOf(l) !== null;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { gap = true; i++; continue; }
      let b;
      let fenceEnd = -1;
      const fo = FENCE_OPEN.exec(line);
      if (fo) for (let j = i + 1; j < lines.length; j++) if (FENCE_CLOSE.test(lines[j])) { fenceEnd = j; break; }
      if (fo && fenceEnd > 0) {
        b = { t: 'fence', lang: fo[1], lines: lines.slice(i + 1, fenceEnd), raw: lines.slice(i, fenceEnd + 1) };
        i = fenceEnd + 1;
      } else if (/^\s*>/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++]);
        b = { t: 'quote', lines: q.map((l) => l.replace(/^\s*>\s?/, '')), raw: q };
      } else if (LIST_ITEM.test(line)) {
        const items = [];
        while (i < lines.length) {
          const mm = LIST_ITEM.exec(lines[i]);
          if (mm) { items.push({ text: mm[1].trim(), raw: [lines[i]] }); i++; continue; }
          if (items.length && lines[i].trim() && /^\s+\S/.test(lines[i])) { const it = items.at(-1); it.text += ` ${lines[i].trim()}`; it.raw.push(lines[i]); i++; continue; }
          if (items.length && !lines[i].trim() && i + 1 < lines.length && LIST_ITEM.test(lines[i + 1])) { i++; continue; } // a loose list: blank between items
          break;
        }
        b = { t: 'list', items };
      } else if (headingOf(line) !== null && !LIST_ITEM.test(line)) {
        b = { t: 'heading', text: headingOf(line), raw: [line] };
        i++;
      } else {
        const p = [];
        while (i < lines.length && lines[i].trim() && (p.length === 0 || !startsOther(lines[i]))) p.push(lines[i++]);
        b = { t: 'para', lines: p, raw: p };
      }
      b.gap = gap; gap = false; b.n = out.length;
      out.push(b);
    }
    return out;
  }

  const rawOf = (b) => (b.t === 'list' ? b.items.flatMap((it) => it.raw) : b.raw);
  function rebuild(blocks) {
    let s = '', prev = null;
    for (const b of blocks) {
      const r = rawOf(b).join('\n');
      s += prev ? (b.gap || b.n !== prev.n + 1 ? '\n\n' : '\n') + r : r;
      prev = b;
    }
    return s;
  }

  function titleParts(heading) {
    const t = clean(heading);
    const m = /^(.*?)\s*\(([^()]{3,})\)\s*$/.exec(t);
    return m && m[1] ? { title: m[1], note: m[2] } : { title: t, note: '' };
  }

  const nonBlank = (lines) => lines.filter((l) => l.trim()).length;
  const trimLines = (lines) => {
    const a = lines.slice();
    while (a.length && !a[0].trim()) a.shift();
    while (a.length && !a.at(-1).trim()) a.pop();
    return a.join('\n').replace(/\n{3,}/g, '\n\n');
  };

  const ASK_HEAD = /\b(?:still need|need from you|need to know|(?:i|we) (?:need|would need|'d need)|things i need|what i need|before i can|questions?|please confirm|to confirm|open items?)\b/i;
  const REQUEST_START = /^(?:tell me|send me|let me know|please (?:tell|send|confirm|let|share)|can you|could you|would you|do you|which |what |who |when |where |how |if you (?:tell|send|give|let|confirm|can))/i;
  const DATA_HEAD = /paste|copy|ready|\bids?\b|\bnumbers?\b|\blinks?\b|\burls?\b|\bemails?\b|\bcodes?\b/i;
  const endsAsk = (s) => /\?["')*_\s]*$/.test(s);
  // Headings of things you act on. Records of what was done or seen ("What I found") are not plans, and a heading that plainly asks isn't either.
  const PLAN_HEAD = /\b(?:plan|options?|propos\w*|recommend\w*|next steps?|steps|approach|design|mapping|choices|phases?|the build)\b|\bbuild (?:order|once|steps)\b|\b(?:could|would) (?:work|map|look|fit)\b/i;
  const RECORD_HEAD = /^(?:what (?:i|we) (?:checked|found|verified|did|saw|tested|changed|confirmed)|what happened|what'?s (?:there|done)|observed|verified|verification|evidence|background)\b|\bsteps (?:(?:i|we) (?:took|ran|tried|did)|taken)\b/i;
  // The only headings whose section is collapsed: how something was checked, and background. What was found or changed stays on screen.
  const BACKGROUND_HEAD = /^(?:what (?:i|we) (?:checked|verified|tested|confirmed)|how (?:i|we) (?:checked|verified|tested)|verified|verification|evidence|background)\b|\bsteps (?:(?:i|we) (?:took|ran|tried|did)|taken)\b/i;
  const isBackground = (t) => BACKGROUND_HEAD.test(t) && !/\byou(?:r)?\b/i.test(t); // "Verification steps for you" is something to do
  const NEED_HEAD = /\b(?:need from you|still need|need to know|before i can|things i need|what i need|questions?|please confirm|open items?)\b/i;
  const SUB_STEP = /^(?:\d+[.)]|step\b|phase\b|option\b)/i;
  // Courtesy closers and "nothing needed": not things you are being asked for.
  const COURTESY = /^(?:(?:just )?(?:let me know|tell me)(?: if|,? should| whether)? (?:you (?:have (?:any )?(?:more |other |further )?questions|(?:'d like|would like|want) (?:more|any|anything|further)|need anything)|anything (?:looks|seems|is)|there(?:'s| is) anything)|any (?:other )?questions\b|anything else\b|(?:does (?:that|this) )?(?:help|make sense)\?)/i;
  const NOTHING = /^(?:nothing|none|n\/a|no (?:questions?|action|input|decision)s?)\b[^?]*$/i;
  const isAsk = (s) => !COURTESY.test(s) && (REQUEST_START.test(s) || endsAsk(s));

  /**
   * Takes a finished reply's detail apart. Returns
   *   { body: [segment], plans: [segment], drafts: [segment], questions: [string], facts: { title, rows: [{label, value, kind}] } | null,
   *     rest: string }
   * `body` is what is on screen, in order: {kind: 'text', text}, {kind: 'plan', title, note, text, items}, {kind: 'draft'|'code', title,
   * note, lang, text} and {kind: 'facts'} (where the details card goes). `rest` is the collapsed background. `head` (optional) is the
   * spoken head, scanned for values too.
   */
  function parse(detail, head = '') {
    const original = String(detail ?? '').trim();
    const blocks = blocksOf(original);
    blocks.forEach((b) => { b.as = 'text'; }); // then: 'back', 'card', 'title', 'plan', 'planned', 'ask' or 'facts'
    const drafts = [], plans = [], found = [];
    let plucked = false;
    const ask = (at, text) => { const q = clean(text); if (q) found.push({ at, q }); }; // `at`: where in the reply it was, so the questions keep their order
    const after = (b) => blocks.slice(blocks.indexOf(b) + 1);
    const levelOf = (h) => /^\s*(#{1,6})\s/.exec(h.raw[0])?.[1].length ?? 0;
    const strong = (h) => /^\s*(?:#{1,6}\s|\*\*|__)/.test(h.raw[0]); // "Then run:" is only a lead-in: it doesn't end a section
    // The blocks under a heading. A bold heading's section ends at the next heading (numbered steps and "Option B" stay in it); a ###
    // heading's section also takes in the bold sub-headings under it.
    const sectionOf = (h, stop) => {
      const level = levelOf(h), out = [];
      for (const nb of after(h)) {
        if (nb.t === 'heading') {
          const t = clean(nb.text), l = levelOf(nb);
          if (NEED_HEAD.test(t) || RECORD_HEAD.test(t) || (level ? l > 0 && l <= level : strong(nb) && !SUB_STEP.test(t))) break;
        }
        if (stop(nb, out)) break;
        out.push(nb);
      }
      return out;
    };
    const segments = (list) => {
      const out = [];
      let run = [];
      const flush = () => { if (run.length) out.push({ kind: 'text', text: rebuild(run) }); run = []; };
      for (const b of list) {
        if (b.as === 'text') run.push(b);
        else if (b.seg && (b.as === 'card' || b.as === 'plan' || b.as === 'facts')) { flush(); out.push(b.seg); }
      }
      flush();
      return out;
    };

    // 0. Background. A paragraph standing on its own after the section is not part of it: a caveat or an assumption stays on screen.
    for (const h of blocks) {
      if (h.t !== 'heading' || h.as !== 'text' || !isBackground(clean(h.text))) continue;
      const section = sectionOf(h, (nb, out) => nb.t === 'para' && nb.gap && out.some((x) => x.t !== 'heading'));
      if (!section.length) continue;
      h.as = 'back'; section.forEach((b) => { b.as = 'back'; });
    }

    // 1. Drafts and code: quoted or fenced blocks. A short quoted phrase stays where it is.
    blocks.forEach((b, k) => {
      if (b.as !== 'text' || (b.t !== 'quote' && b.t !== 'fence')) return;
      const text = trimLines(b.lines);
      if (!text || (b.t === 'quote' && nonBlank(b.lines) < 2 && text.length < 80)) return;
      const kind = b.t === 'quote' ? 'draft' : 'code', lang = b.t === 'fence' ? b.lang : '';
      let tp = { title: kind === 'draft' ? 'Draft' : (lang || 'Code'), note: '' };
      const prev = blocks[k - 1];
      if (prev && prev.t === 'heading' && prev.as === 'text') { tp = titleParts(prev.text); prev.as = 'title'; } // the line above it is its title
      b.as = 'card';
      b.seg = { kind, title: tp.title || (kind === 'draft' ? 'Draft' : 'Code'), note: tp.note, lang, text };
      drafts.push(b.seg);
    });

    // 1b. Plans and options: the whole section under the heading, framed where it stands.
    for (const h of blocks) {
      if (h.t !== 'heading' || h.as !== 'text' || !PLAN_HEAD.test(h.text) || RECORD_HEAD.test(clean(h.text)) || NEED_HEAD.test(h.text)) continue;
      const section = sectionOf(h, (nb) => nb.as === 'back');
      // "Shall I go ahead?" closing the whole reply is a question for you, not a line of the plan.
      const last = section.at(-1);
      if (last && last.t === 'para' && after(last).every((b) => b.as !== 'text') && isAsk(last.lines.join(' ').trim())) section.pop();
      if (!section.some((b) => b.as === 'text' || b.as === 'card')) continue;
      h.seg = { kind: 'plan', ...titleParts(h.text), text: rebuild(section), items: segments(section) };
      h.as = 'plan'; section.forEach((b) => { b.as = 'planned'; });
      plans.push(h.seg);
    }

    // 2a. A section that asks for something: the list (or the one paragraph) right under its heading holds the questions. A closing sentence after the list is not one.
    for (const h of blocks) {
      if (h.t !== 'heading' || h.as !== 'text' || !ASK_HEAD.test(h.text)) continue;
      const at = blocks.indexOf(h);
      const first = after(h).find((x) => x.as === 'text');
      if (!first || (first.t !== 'list' && first.t !== 'para')) continue;
      const body = [first];
      if (first.t === 'para' && first.lines.join(' ').trim().endsWith(':')) { // "Please send:" and then the list
        const next = after(first).find((x) => x.as === 'text');
        if (next && next.t === 'list') body.push(next);
      }
      for (const nb of body) {
        const needs = (s) => { if (!NOTHING.test(clean(s))) ask(at, s); };
        if (nb.t === 'list') nb.items.forEach((it) => needs(it.text));
        else if (!(body.length > 1 && nb === first)) needs(nb.lines.join(' '));
        nb.as = 'ask';
      }
      h.as = 'ask';
    }

    // 2b. A list item that is a question, in the background too: a question is never left collapsed.
    for (const b of blocks) {
      if (b.t !== 'list' || (b.as !== 'text' && b.as !== 'back')) continue;
      const keep = [];
      for (const it of b.items) { if (endsAsk(it.text) && !COURTESY.test(it.text)) { ask(blocks.indexOf(b), it.text); plucked = true; } else keep.push(it); }
      if (keep.length !== b.items.length) { b.items = keep; if (!keep.length) b.as = 'ask'; }
    }

    // 2c. A closing paragraph that asks: "Tell me ...", "Send me ...", or sentences ending in "?".
    const tail = blocks.filter((b) => b.as === 'text').at(-1);
    if (tail && tail.t === 'para') {
      const text = tail.lines.join(' ').trim();
      if (REQUEST_START.test(text) && !COURTESY.test(text)) { ask(blocks.indexOf(tail), text); tail.as = 'ask'; }
      else {
        const parts = text.split(/(?<=[.!?])\s+/);
        const asking = (s) => endsAsk(s) && !COURTESY.test(s);
        const asks = parts.filter(asking);
        if (asks.length) {
          asks.forEach((a) => ask(blocks.indexOf(tail), a));
          const left = parts.filter((p) => !asking(p)).join(' ');
          if (left) { tail.lines = [left]; tail.raw = [left]; plucked = true; } else tail.as = 'ask';
        }
      }
    }

    // A heading whose content all went into the bubble goes too.
    blocks.forEach((h, k) => {
      if (h.t !== 'heading' || h.as !== 'text' || blocks[k + 1]?.as !== 'ask') return;
      const next = after(h).find((b) => b.as !== 'ask');
      if (!next || next.t === 'heading' || next.as !== 'text') h.as = 'ask';
    });

    // 3. Values. A section that is only values becomes the card; the others are gathered if there are several.
    const lineLabel = (line, sp) => {
      const before = line.slice(0, sp.start), rear = line.slice(sp.end);
      let m = /([A-Za-z][A-Za-z0-9 ]{0,24})[:=]\s*$/.exec(before);
      if (m) return m[1].trim();
      m = /^\s*\(([^()]{1,30})\)/.exec(rear);
      return m ? m[1].trim() : '';
    };
    const rowsOf = (text, seen) => {
      const rows = [];
      for (const raw of String(text).split('\n')) {
        const line = raw.replace(/\*\*|`/g, '');
        for (const sp of scan(line)) {
          if (seen.has(sp.text)) continue;
          seen.add(sp.text);
          rows.push({ label: lineLabel(line, sp), value: sp.text, kind: sp.kind });
        }
      }
      return rows;
    };
    let facts = null;
    const seen = new Set();
    for (let k = 0; k < blocks.length - 1 && !facts; k++) {
      const h = blocks[k], l = blocks[k + 1];
      if (h.t !== 'heading' || h.as !== 'text' || !DATA_HEAD.test(h.text) || l.t !== 'list' || l.as !== 'text' || !l.items.every((it) => scan(it.text.replace(/\*\*|`/g, '')).length)) continue;
      const rows = rowsOf(l.items.map((it) => it.text).join('\n'), seen);
      if (!rows.length) continue;
      facts = { title: titleParts(h.text).title, rows };
      h.as = 'facts'; h.seg = { kind: 'facts' }; l.as = 'title';
    }
    const remaining = rebuild(blocks.filter((b) => b.as === 'text' || b.as === 'back'));
    const more = rowsOf(`${head ?? ''}\n${remaining}`, seen);
    if (facts) facts.rows.push(...more.slice(0, Math.max(0, 12 - facts.rows.length)));
    else if (more.length >= 2) facts = { title: 'Details mentioned', rows: more.slice(0, 12) };

    const questions = found.sort((a, b) => a.at - b.at).map((f) => f.q);
    const untouched = !plucked && blocks.every((b) => b.as === 'text');
    const body = untouched ? (original ? [{ kind: 'text', text: original }] : []) : segments(blocks);
    if (facts && !body.some((x) => x.kind === 'facts')) body.push({ kind: 'facts' });
    return { body, plans, drafts, questions, facts, rest: rebuild(blocks.filter((b) => b.as === 'back')) };
  }

  // ---------- the page ----------
  /**
   * Builds the DOM for a finished reply's detail text. `opts.copy(text)` returns a promise of true/false. Returns
   *   { cards: [Element], rest: Element|null, ask: Element|null, say: string }
   * `cards` (the text and cards, in order) go under the spoken head, then `ask` (the question bubble), then `rest` in the collapsed
   * block (null: no background, hide it). `say` is the detail as words, for reading aloud.
   */
  function mount(detail, head, opts = {}) {
    const doc = opts.doc ?? root.document;
    const h = (tag, cls, ...kids) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      for (const k of kids.flat()) if (k !== null && k !== undefined) n.append(k.nodeType ? k : doc.createTextNode(String(k)));
      return n;
    };
    const flash = (btn, ok, good = 'Copied', bad = 'Copy failed') => { const was = btn.dataset.label ?? btn.textContent; btn.dataset.label = was; btn.textContent = ok ? good : bad; setTimeout(() => { btn.textContent = was; }, 1400); };
    const copyAction = (btn, text) => Promise.resolve(opts.copy ? opts.copy(text) : false).then((ok) => flash(btn, ok), () => flash(btn, false));
    const copyBtn = (text, label = 'Copy') => {
      const b = h('button', 'neon-card-copy', label);
      b.type = 'button'; b.setAttribute('aria-label', `${label}: ${text.slice(0, 40)}`);
      b.addEventListener('click', () => copyAction(b, text));
      return b;
    };
    // "Word": hands the draft text to opts.word(name, pages), which makes the .docx (one page per draft). Only offered when the page supplies it.
    const fileName = (t) => (String(t || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)) || 'draft';
    const wordBtn = (label, pages, title) => {
      if (!opts.word) return null;
      const b = h('button', 'neon-card-copy neon-card-word', label);
      b.type = 'button'; b.title = 'Download as a Word file'; b.setAttribute('aria-label', `${label}: ${title || 'draft'}`);
      b.addEventListener('click', () => Promise.resolve(opts.word(fileName(title), pages)).then((ok) => flash(b, ok !== false, 'Downloaded', 'Failed'), () => flash(b, false, 'Downloaded', 'Failed')));
      return b;
    };
    const nodes = (segs) => segs.map((sg) => {
      if (sg.kind) {
        const c = h('span', `neon-chip k-${sg.kind}`, sg.text);
        c.tabIndex = 0; c.setAttribute('role', 'button'); c.title = 'Tap to copy';
        const go = () => Promise.resolve(opts.copy ? opts.copy(sg.text) : false).then((ok) => { c.classList.add(ok ? 'copied' : 'failed'); setTimeout(() => c.classList.remove('copied', 'failed'), 1200); });
        c.addEventListener('click', go);
        c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
        return c;
      }
      if (sg.ph) return h('span', 'neon-ph', sg.text);
      if (sg.code) return h('code', '', sg.text);
      return sg.bold ? h('strong', '', sg.text) : doc.createTextNode(sg.text);
    });
    const lines = (text, o) => text.split('\n').flatMap((ln, i) => [i ? doc.createTextNode('\n') : null, ...nodes(inline(ln, o))]);

    // ----- markdown, only as much as replies use -----
    const span = (tag, cls, text, o) => h(tag, cls, nodes(inline(text, o)));
    const cells = (line) => {
      const t = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
      const out = [];
      let cur = '', code = false;
      for (let i = 0; i < t.length; i++) {
        if (t[i] === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
        if (t[i] === '`') code = !code;
        if (t[i] === '|' && !code) { out.push(cur.trim()); cur = ''; continue; }
        cur += t[i];
      }
      out.push(cur.trim());
      return out;
    };
    const isDivider = (l) => l !== undefined && /^[\s|:-]+$/.test(l) && l.includes('|') && l.includes('-');
    const paragraph = (src, o) => {
      const out = [];
      let run = [];
      const flush = () => { if (run.length) out.push(h('p', 'neon-md-p', lines(run.join('\n'), o))); run = []; };
      for (let i = 0; i < src.length; i++) {
        if (src[i].includes('|') && isDivider(src[i + 1])) {
          flush();
          const heads = cells(src[i]);
          const rows = [];
          for (i += 2; i < src.length && src[i].includes('|'); i++) rows.push(cells(src[i]));
          i--;
          out.push(h('div', 'neon-md-scroll', h('table', 'neon-md-table',
            h('thead', '', h('tr', '', heads.map((c) => span('th', '', c, o)))),
            h('tbody', '', rows.map((r) => h('tr', '', r.map((c) => span('td', '', c, o))))))));
        } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(src[i])) { flush(); out.push(h('hr', 'neon-md-hr')); } else run.push(src[i]);
      }
      flush();
      return out;
    };
    const list = (items, o) => {
      const out = [];
      let box = null, ordered = false;
      for (const it of items) {
        const m = /^(\s*)(?:(\d+)[.)]|[-*•])/.exec(it.raw[0]);
        const sub = !!box && m[1].length >= 2, numbered = m[2] !== undefined;
        if (!box || (!sub && numbered !== ordered)) { ordered = numbered; box = h(ordered ? 'ol' : 'ul', 'neon-md-list'); out.push(box); }
        const li = span('li', sub ? 'neon-md-sub' : '', it.text, o);
        if (numbered && !sub) li.setAttribute('value', m[2]); // the number it was written with, so "3" stays 3
        box.append(li);
      }
      return out;
    };
    const md = (text, o) => blocksOf(text).flatMap((b) => {
      if (b.t === 'list') return list(b.items, o);
      if (b.t === 'fence') return [h('pre', 'neon-md-pre', h('code', '', b.lines.join('\n')))];
      if (b.t === 'quote') return [h('blockquote', 'neon-md-q', lines(b.lines.join('\n'), o))];
      if (b.t === 'heading') return /^\s*(?:#{1,6}\s|\*\*|__)/.test(b.raw[0]) ? [span('div', 'neon-md-h', b.text, o)] : paragraph(b.raw, o);
      return paragraph(b.lines, o);
    });

    const p = parse(detail, head);
    const chips = { chips: true };

    const draftCard = (d) => {
      const copyText = stripBold(d.text);
      const blanks = d.kind === 'draft' ? new Set([...d.text.matchAll(/\[[^\]\n]{1,60}\]/g)].map((m) => m[0])).size : 0;
      const body = h('div', d.kind === 'draft' ? 'neon-card-body' : 'neon-card-body code', lines(d.kind === 'draft' ? d.text : copyText, d.kind === 'draft' ? { placeholders: true } : {}));
      return h('div', `neon-card neon-card-${d.kind}`,
        h('div', 'neon-card-h', h('span', 'neon-card-kind', d.kind === 'draft' ? 'Draft' : 'Code'), h('span', 'neon-card-title', d.title),
          d.kind === 'draft' ? wordBtn('Word', [d.text], d.title) : null, copyBtn(copyText)),
        d.note ? h('div', 'neon-card-note', d.note) : null,
        body,
        blanks ? h('div', 'neon-card-foot', `${blanks} blank${blanks === 1 ? '' : 's'} to fill in`) : null);
    };
    const planCard = (pl) => {
      const kind = /option|choice/i.test(pl.title) ? 'Options' : 'Plan';
      return h('div', 'neon-card neon-card-plan',
        h('div', 'neon-card-h', h('span', 'neon-card-kind', kind), h('span', 'neon-card-title', pl.title.toLowerCase() === kind.toLowerCase() ? '' : pl.title), copyBtn(stripBold(pl.text))),
        pl.note ? h('div', 'neon-card-note', pl.note) : null,
        h('div', 'neon-card-body md', pl.items.flatMap((s) => (s.kind === 'text' ? md(s.text, chips) : [draftCard(s)]))));
    };
    const factsCard = () => h('div', 'neon-card neon-card-facts', h('div', 'neon-card-h', h('span', 'neon-card-kind', 'Details'), h('span', 'neon-card-title', p.facts.title)),
      p.facts.rows.map((r) => h('div', 'neon-fact', h('span', 'neon-fact-label', r.label || KIND_LABEL[r.kind]), h('span', `neon-fact-value k-${r.kind}`, r.value), copyBtn(r.value))));

    const cards = p.body.map((s) => {
      if (s.kind === 'text') return h('div', 'neon-text', md(s.text, chips));
      if (s.kind === 'plan') return planCard(s);
      return s.kind === 'facts' ? factsCard() : draftCard(s);
    });

    const letters = p.drafts.filter((d) => d.kind === 'draft');
    if (letters.length >= 2 && opts.word) {
      cards.push(h('div', 'neon-cards-all', wordBtn(`All ${letters.length} drafts as one Word file, a page each`, letters.map((d) => d.text), 'drafts')));
    }

    const rest = p.rest ? h('div', 'neon-rest', md(p.rest, chips)) : null;

    let ask = null;
    if (p.questions.length) {
      const items = p.questions.length === 1
        ? h('div', 'neon-ask-one', nodes(inline(p.questions[0], { chips: true })))
        : h('ol', 'neon-ask-list', p.questions.map((q) => h('li', '', nodes(inline(q, { chips: true })))));
      ask = h('div', 'neon-m neon-ask', h('div', 'neon-ask-h', 'I need from you'), items);
    }

    // Read aloud: the words without the markup; drafts and code are for copying, not for listening.
    const words = (t) => t.split('\n').filter((l) => !/^[\s|:-]*$/.test(l))
      .map((l) => clean(l.replace(/^\s*(?:#{1,6}|>|[-*•])\s+/, '').replace(/^\s*\||\|\s*$/g, '').replace(/\s*\|\s*/g, ', '))).filter(Boolean).join('\n');
    const say = words([...p.body.filter((s) => s.kind === 'text' || s.kind === 'plan').map((s) => s.text), p.rest].join('\n'));
    return { cards, rest, ask, say };
  }

  root.NeonReplyParts = { parse, scan, inline, mount };
})(typeof window !== 'undefined' ? window : globalThis);
