'use strict';
// Read-speed pacer for the chat. The engine sends text in bursts; this puts it on screen a whole word at a time at about a reading pace
// (250 words a minute by default) so the bubble fills steadily instead of jumping.
//  - Only finished words are shown: a word is released once whitespace follows it, so no half words. A last word that never gets
//    followed (the engine went quiet) is released after idleMs.
//  - Nothing is ever lost or changed: the pieces written, joined, are exactly the text pushed (spacing and newlines included).
//  - It speeds up when the backlog grows: the rate is at least backlog / lagSec words a second, so the backlog drains with a time
//    constant of lagSec and a long reply from a fast engine does not trail it for minutes. A slow engine never builds a backlog,
//    so its words show as soon as they are complete.
//  - flush() writes everything left at once. The page calls it on every event that ends the text (the final message, a tool call,
//    run.finished, run.error, a new message from you, Stop), when the tab is hidden, and the pacer shows text instantly for replayed
//    history and when the user prefers reduced motion (instant()).
// Time and timers are injectable so node tests run on a fake clock.
(function (root) {
  const WORD = /\s*\S+(?=\s)/y; // one finished word, with the space before it
  const DONE = /\S+(?=\s)/g;
  const DETAIL_MARKER = '<<<DETAIL>>>';
  const DETAIL_LINE = /(?:^|\r?\n)[ \t]*<<<DETAIL>>>[ \t]*(?:\r?\n|$)/;

  // Splits a finished reply into its spoken head and optional detail block, stripping the delimiter line.
  function splitReply(text) {
    const raw = String(text ?? '');
    const m = DETAIL_LINE.exec(raw);
    if (!m) return { head: raw, detail: '', hasDetail: false };
    const head = raw.slice(0, m.index).replace(/[ \t\r\n]+$/, '');
    const detail = raw.slice(m.index + m[0].length).replace(/^(?:[ \t]*\r?\n)+/, '');
    return { head, detail, hasDetail: detail.length > 0 };
  }

  // Trailing prefix length that might become a `<<<DETAIL>>>` line as more chunks arrive.
  function markerTailLen(buf) {
    const maxCheck = Math.min(buf.length, DETAIL_MARKER.length + 4);
    for (let len = maxCheck; len >= 1; len--) {
      const tail = buf.slice(-len);
      const trimmed = tail.replace(/^\r?\n?[ \t]*/, '');
      if (!trimmed) {
        if (tail.startsWith('\n') || tail.startsWith('\r')) return len;
        continue;
      }
      if (DETAIL_MARKER.startsWith(trimmed)) return len;
      if (trimmed.startsWith(DETAIL_MARKER) && /^[ \t]*\r?$/.test(trimmed.slice(DETAIL_MARKER.length))) return len;
    }
    return 0;
  }

  // Streaming splitter for `<<<DETAIL>>>`. Text before the delimiter goes to onHead; the delimiter is stripped,
  // onSplit fires once, and everything after goes to onDetail.
  function createDetailSplitter({ onHead, onDetail = () => {}, onSplit = () => {} }) {
    let pending = '';
    let inDetail = false;
    let detailStarted = false;

    const emitDetail = (chunk) => {
      if (!chunk) return;
      if (!detailStarted) {
        chunk = chunk.replace(/^(?:[ \t]*\r?\n)+/, '');
        if (!chunk) return;
        detailStarted = true;
      }
      onDetail(chunk);
    };

    const api = {
      push(chunk) {
        const text = String(chunk ?? '');
        if (!text) return;
        if (inDetail) { emitDetail(text); return; }
        pending += text;
        const m = DETAIL_LINE.exec(pending);
        if (m) {
          const head = pending.slice(0, m.index);
          const rest = pending.slice(m.index + m[0].length);
          pending = '';
          inDetail = true;
          if (head) onHead(head);
          onSplit();
          emitDetail(rest);
          return;
        }
        const hold = markerTailLen(pending);
        const safe = pending.length - hold;
        if (safe > 0) {
          onHead(pending.slice(0, safe));
          pending = pending.slice(safe);
        }
      },
      flush() {
        if (!pending) return;
        const rest = pending;
        pending = '';
        if (inDetail) { emitDetail(rest); return; }
        const m = DETAIL_LINE.exec(rest);
        if (m) {
          const head = rest.slice(0, m.index);
          const after = rest.slice(m.index + m[0].length);
          inDetail = true;
          if (head) onHead(head);
          onSplit();
          emitDetail(after);
          return;
        }
        onHead(rest);
      },
      inDetail: () => inDetail,
    };
    return api;
  }

  function createPacer({
    write,                                  // (text) => void: add this text to the bubble
    wpm = () => 250,                        // read speed, words a minute
    instant = () => false,                  // true: no pacing (reduced motion, hidden tab)
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (t) => clearTimeout(t),
    lagSec = 3,                             // rate floor of backlog / lagSec: the backlog drains with this time constant
    tickMs = 50,
    idleMs = 1200,
  }) {
    let buf = '', credit = 0, last = 0, lastPush = 0, timer = null;

    const backlog = () => (buf.match(DONE) || []).length;
    const take = (n) => { // up to n finished words off the front of the buffer
      let end = 0, count = 0;
      while (count < n) { WORD.lastIndex = end; const m = WORD.exec(buf); if (!m) break; end += m[0].length; count++; }
      const text = buf.slice(0, end); buf = buf.slice(end);
      return { text, count };
    };
    const stop = () => { if (timer != null) { clearTimer(timer); timer = null; } };

    const tick = () => {
      timer = null;
      const t = now(), dt = Math.max(0, t - last); last = t;
      const rate = Math.max(wpm() / 60, backlog() / lagSec); // words a second
      credit += (rate * dt) / 1000;
      const { text, count } = take(Math.floor(credit));
      credit = Math.min(credit - count, 2); // unused credit is capped, so a quiet stretch does not turn the next burst into a dump
      if (text) write(text);
      if (buf && !backlog() && t - lastPush >= idleMs) { const rest = buf; buf = ''; write(rest); } // the engine went quiet on a last word
      if (buf) timer = setTimer(tick, tickMs); else last = 0;
    };

    const api = {
      push(text) {
        text = String(text ?? '');
        if (!text) return;
        if (instant()) { api.flush(); write(text); return; }
        buf += text; lastPush = now();
        if (timer == null) { last = lastPush; credit = Math.max(credit, 1); timer = setTimer(tick, tickMs); } // the first word shows on the first tick
      },
      // Show a piece right now, after anything still waiting (replayed history, off-screen conversations).
      pushNow(text) { api.flush(); if (text) write(String(text)); },
      // Write everything still waiting, at once. Safe to call when nothing is waiting.
      flush() {
        stop(); credit = 0; last = 0;
        const rest = buf; buf = '';
        if (rest) write(rest);
        return rest.length > 0;
      },
      pending: () => buf.length > 0,
    };
    return api;
  }

  root.NeonPacer = { createPacer, DETAIL_MARKER, splitReply, createDetailSplitter };
})(typeof window !== 'undefined' ? window : globalThis);
