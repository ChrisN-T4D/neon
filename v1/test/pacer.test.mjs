import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// web/ui/pacer.js is a classic browser script (it sets NeonPacer on the page), so load it into a bare context.
const src = fs.readFileSync(new URL('../web/ui/pacer.js', import.meta.url), 'utf8');
const sandbox = {};
vm.runInNewContext(src, sandbox);
const { createPacer } = sandbox.NeonPacer;

// A fake clock: timers run in time order as the clock is advanced, the way the page would see them.
function rig(opts = {}) {
  let t = 1_000_000, nextId = 1;
  const timers = new Map();
  const writes = []; // { at, text }
  const pacer = createPacer({
    write: (text) => writes.push({ at: t, text }),
    now: () => t,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, due: t + ms }); return id; },
    clearTimer: (id) => timers.delete(id),
    ...opts,
  });
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      let next = null;
      for (const [id, x] of timers) if (x.due <= end && (!next || x.due < next.x.due)) next = { id, x };
      if (!next) break;
      timers.delete(next.id); t = Math.max(t, next.x.due); next.x.fn();
    }
    t = end;
  };
  const shown = () => writes.map((w) => w.text).join('');
  const words = (s) => (s.match(/\S+/g) || []).length;
  return { pacer, advance, writes, shown, words, timers, clock: () => t };
}
const text = (n) => Array.from({ length: n }, (_, i) => `w${i + 1}`).join(' ') + ' ';

test('a small burst comes out at about 250 words a minute, not all at once', () => {
  const r = rig();
  r.pacer.push(text(10));
  assert.equal(r.shown(), '', 'nothing before the first tick');
  r.advance(500);
  assert.ok(r.words(r.shown()) >= 1 && r.words(r.shown()) <= 3, `after half a second: ${r.words(r.shown())} words`);
  r.advance(500);
  assert.ok(r.words(r.shown()) >= 4 && r.words(r.shown()) <= 6, `after a second: ${r.words(r.shown())} words`);
  r.advance(4000);
  assert.equal(r.words(r.shown()), 10);
});

test('the reading pace follows the wpm setting', () => {
  const slow = rig({ wpm: () => 120 }), fast = rig({ wpm: () => 400 });
  slow.pacer.push(text(6)); fast.pacer.push(text(6)); // small enough that the catch-up floor (backlog / 3 s) stays under both rates
  slow.advance(2000); fast.advance(2000);
  assert.ok(fast.words(fast.shown()) > slow.words(slow.shown()), 'a higher wpm shows more in the same time');
  assert.ok(slow.words(slow.shown()) <= 5);
});

test('only whole words are ever shown, and the pieces joined are exactly what was pushed', () => {
  const full = 'The quick brown fox\n\njumps  over the   lazy dog, and then it keeps going for a good while longer. '.repeat(6);
  const r = rig();
  let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < full.length;) { const n = 1 + Math.floor(rnd() * 7); r.pacer.push(full.slice(i, i + n)); i += n; r.advance(Math.floor(rnd() * 120)); check(); }
  for (let i = 0; i < 400; i++) { r.advance(50); check(); }
  function check() {
    const s = r.shown();
    assert.ok(full.startsWith(s), 'what is shown is always the start of the text');
    assert.ok(s.length === 0 || s.length === full.length || /\s/.test(full[s.length]), `no half word: "${s.slice(-12)}|${full.slice(s.length, s.length + 6)}"`);
  }
  r.advance(5000); r.pacer.flush();
  assert.equal(r.shown(), full);
});

test('a long backlog is caught up instead of trailing the engine for minutes', () => {
  const r = rig();
  r.pacer.push(text(600)); // the engine finished a long reply in a burst; plain 250 wpm would take almost two and a half minutes
  r.advance(1000);
  assert.ok(r.words(r.shown()) > 40, `catching up already after a second: ${r.words(r.shown())}`);
  r.advance(9000);
  assert.ok(r.words(r.shown()) > 500, `most of it shown after ten seconds: ${r.words(r.shown())}`);
  r.advance(20000);
  assert.equal(r.words(r.shown()), 600);
  assert.ok(Math.max(...r.writes.map((w) => r.words(w.text))) <= 25, 'still comes out in small steps, not one dump');
});

test('a quiet stretch followed by a burst does not come out in one lump', () => {
  const r = rig();
  r.pacer.push(text(3)); r.advance(5000);
  assert.equal(r.words(r.shown()), 3);
  const before = r.writes.length;
  r.pacer.push(text(12)); r.advance(50);
  const lump = r.writes.slice(before).reduce((n, w) => n + r.words(w.text), 0);
  assert.ok(lump <= 2, `first tick after the quiet shows ${lump} words`);
});

test('a last word the engine never finishes is released after a pause', () => {
  const r = rig();
  r.pacer.push('Hello world');
  r.advance(1000);
  assert.equal(r.shown(), 'Hello', 'the word with nothing after it waits');
  r.advance(300);
  assert.equal(r.shown(), 'Hello world');
  assert.equal(r.timers.size, 0, 'no timer left running');
});

test('flush shows everything at once, in order, and leaves no timer behind', () => {
  const r = rig();
  r.pacer.push(text(30));
  r.advance(300);
  const so_far = r.shown();
  assert.ok(so_far.length < text(30).length);
  assert.equal(r.pacer.pending(), true);
  assert.equal(r.pacer.flush(), true);
  assert.equal(r.shown(), text(30));
  assert.equal(r.pacer.pending(), false);
  assert.equal(r.timers.size, 0);
  const n = r.writes.length;
  r.advance(5000);
  assert.equal(r.writes.length, n, 'nothing written after a flush');
  assert.equal(r.pacer.flush(), false, 'flushing nothing is safe');
});

test('flush also releases a half word, so a run that ends mid-word loses nothing', () => {
  const r = rig();
  r.pacer.push('The answer is forty-tw');
  r.advance(200);
  r.pacer.flush();
  assert.equal(r.shown(), 'The answer is forty-tw');
});

test('the pacer starts again after a flush', () => {
  const r = rig();
  r.pacer.push(text(5)); r.pacer.flush();
  r.pacer.push(text(5)); r.advance(3000);
  assert.equal(r.shown(), text(5) + text(5));
});

test('instant mode (hidden tab, reduced motion) writes straight away, behind anything still waiting', () => {
  let instant = false;
  const r = rig({ instant: () => instant });
  r.pacer.push('one two three four five six ');
  r.advance(100);
  instant = true;
  r.pacer.push('seven eight ');
  assert.equal(r.shown(), 'one two three four five six seven eight ');
  assert.equal(r.pacer.pending(), false);
  assert.equal(r.timers.size, 0);
});

test('pushNow (replayed history, a conversation off screen) is never animated and keeps order', () => {
  const r = rig();
  r.pacer.push('first words here ');
  r.pacer.pushNow('then the replayed part ');
  assert.equal(r.shown(), 'first words here then the replayed part ');
  assert.equal(r.timers.size, 0);
  assert.equal(r.pacer.pending(), false);
  r.pacer.pushNow(''); r.pacer.push(''); r.pacer.push(null); // empty input is ignored
  assert.equal(r.shown(), 'first words here then the replayed part ');
});

// The chat itself (web/overlay-v1.js) is one big page script with no way to load it here, so these check that the wiring is still in place.
test('the chat flushes the pacer on every event that ends the live text, and paces only live events', () => {
  const chat = fs.readFileSync(new URL('../web/overlay-v1.js', import.meta.url), 'utf8');
  const flushSet = /const PACE_FLUSH = new Set\(\[([^\]]*)\]\)/.exec(chat);
  assert.ok(flushSet, 'PACE_FLUSH exists');
  const types = [...flushSet[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const t of ['message', 'tool.call', 'thought.delta', 'run.started', 'run.finished', 'run.error']) assert.ok(types.includes(t), `${t} flushes`);
  assert.ok(!types.includes('message.delta'), 'deltas do not flush themselves');
  assert.match(chat, /if \(st\.pace && PACE_FLUSH\.has\(ev\.type\)\) st\.pace\.flush\(\)/, 'render flushes before sealing');
  assert.match(chat, /if \(face && fresh\(ev\)\) pace\.push\(chunk\); else pace\.pushNow\(chunk\)/, 'only live, on-screen text is paced');
  assert.match(chat, /document\.hidden\) views\.forEach\(\(v\) => v\.s\.pace\?\.flush\(\)\)/, 'a hidden tab flushes every conversation');
  assert.match(chat, /stop\.addEventListener\('click', \(\) => \{ cur\.s\.pace\?\.flush\(\)/, 'Stop flushes');
  assert.match(fs.readFileSync(new URL('../web/ui/index.html', import.meta.url), 'utf8'), /<script src="\/pacer\.js"><\/script>\s*<script src="\/overlay\.js"><\/script>/, 'pacer.js loads before overlay.js');
});
