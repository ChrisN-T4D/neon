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

  // Presentation is derived from the reply, never from instructions sent to an engine.
  // This small pure boundary selector is also used by the phone speech gateway.
  const HEAD_LIMIT = 600;
  const STRUCTURE = /^[ \t]*(?:#{1,6}(?:\s|$)|```|~~~|>|[-*+]\s+|\d+[.)]\s+|\||(?:\*\*[^\n]+\*\*|__[^\n]+__)[ \t]*:?\r?$)/m;
  function replyBoundary(raw) {
    const candidates = [];
    const marker = DETAIL_LINE.exec(raw);
    if (marker) candidates.push({ start: marker.index, end: marker.index + marker[0].length });
    const structure = STRUCTURE.exec(raw);
    if (structure) candidates.push({ start: structure.index, end: structure.index });
    const paragraph = /\r?\n[ \t]*\r?\n/.exec(raw);
    if (paragraph) candidates.push({ start: paragraph.index, end: paragraph.index + paragraph[0].length });
    if (raw.length > HEAD_LIMIT) {
      const prefix = raw.slice(0, HEAD_LIMIT);
      const word = prefix.search(/\s+\S*$/);
      const at = word > 0 ? word : 0;
      candidates.push({ start: at, end: at });
    }
    return candidates.sort((a, b) => a.start - b.start)[0] ?? null;
  }
  function splitReply(text) {
    const raw = String(text ?? '');
    const b = replyBoundary(raw);
    if (!b) return { head: raw, detail: '', hasDetail: false };
    const head = raw.slice(0, b.start).trimEnd();
    const detail = raw.slice(b.end).trimStart().replace(/^<<<DETAIL>>>[ \t]*(?:\r?\n|$)/, '').trimStart();
    return { head, detail, hasDetail: detail.length > 0 };
  }
  function speechHead(text) {
    return splitReply(text).head.trim();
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

  // Keep raw offsets so chunking cannot change the finished split. Hold only an
  // ambiguous line prefix/marker, rather than delaying ordinary prose.
  function createDetailSplitter({ onHead, onDetail = () => {}, onSplit = () => {} }) {
    let raw = '', sent = 0, inDetail = false, detailStarted = false, pendingDetail = '';
    const detail = (text, final) => {
      if (!detailStarted) {
        pendingDetail += text;
        text = pendingDetail.trimStart();
        if (!final && (DETAIL_MARKER.startsWith(text) || /^<<<DETAIL>>>[ \t]*\r?$/.test(text))) return;
        text = text.replace(/^<<<DETAIL>>>[ \t]*(?:\r?\n|$)/, '').trimStart();
        pendingDetail = '';
      }
      if (text) { detailStarted = true; onDetail(text); }
    };
    const drain = (final = false) => {
      if (inDetail) { detail(raw.slice(sent), final); sent = raw.length; return; }
      const b = replyBoundary(raw);
      if (b) {
        if (b.start > sent) onHead(raw.slice(sent, b.start));
        sent = b.end; inDetail = true; onSplit();
        detail(raw.slice(sent), final); sent = raw.length; return;
      }
      let safe = raw.length;
      if (!final) {
        safe -= markerTailLen(raw);
        const lastLine = raw.lastIndexOf('\n') + 1;
        const tail = raw.slice(lastLine);
        // A partial heading, fence, list marker, or bold title may still become structural.
        if (/^[ \t]*(?:[#*+_~>|]|\d+[.)]?$)/.test(tail)) safe = Math.min(safe, lastLine);
        const wordTail = raw.slice(0, safe).search(/\s*\S*$/);
        safe = Math.min(safe, wordTail);
        while (safe > sent && /[\r\n]/.test(raw[safe - 1])) safe--;
      }
      if (safe > sent) { onHead(raw.slice(sent, safe)); sent = safe; }
    };
    return {
      push(chunk) { raw += String(chunk ?? ''); drain(); },
      flush() { drain(true); },
      inDetail: () => inDetail,
    };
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

  root.NeonPacer = { createPacer, DETAIL_MARKER, HEAD_LIMIT, splitReply, speechHead, createDetailSplitter };
})(typeof window !== 'undefined' ? window : globalThis);
