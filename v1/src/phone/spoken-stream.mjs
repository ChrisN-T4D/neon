// The phone gateway shows and speaks every `text` line of /phone/ask as a piece of its own (it puts a space before each
// one and asks the voice service for each). Engines stream a few letters at a time, so text is held back here until a
// sentence is whole. Long silent stretches (tools, a slow local model) are filled too: the app gives up on a turn after
// 120 s with nothing to show, and the gateway after 200 s with no line at all.

export const VOICE_TIMING = { tickMs: 1000, pingMs: 20_000, firstNoticeMs: 15_000, noticeMs: 90_000 };
export const DETAIL_MARKER = '<<<DETAIL>>>';

const MIN_PIECE = 20;
const DETAIL_LINE_RE = /(?:^|\r?\n)[ \t]*<<<DETAIL>>>[ \t]*(?:\r?\n|$)/;

/** Returns only the spoken head before a `<<<DETAIL>>>` line. */
export function stripDetailForSpeech(text) {
  const raw = String(text ?? '');
  const m = DETAIL_LINE_RE.exec(raw);
  return (m ? raw.slice(0, m.index) : raw).trim();
}

// Length of any trailing substring that could be the start of a `<<<DETAIL>>>` line.
function pendingMarkerTail(buf) {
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

// Where the first sentence or line of at least MIN_PIECE characters ends, or -1 while there is none.
function cutPoint(text) {
  for (const match of text.matchAll(/[.!?…]["')\]*_`]*(?=\s)|(?=\n)/g)) {
    const end = match.index + match[0].length;
    if (end >= MIN_PIECE) return end;
  }
  return -1;
}

// Trimmed, but keeping the line breaks in front so paragraphs survive on the phone's screen.
function toPiece(raw) {
  const body = raw.trim();
  return body ? /^\s*/.exec(raw)[0].replace(/[^\n]/g, '') + body : '';
}

export function createSpokenStream(emit, timing = {}) {
  const { tickMs, pingMs, firstNoticeMs, noticeMs } = { ...VOICE_TIMING, ...timing };
  let buffer = '';
  let said = false;
  let answered = false;
  let inDetail = false;
  let lastLine = Date.now();
  let lastSaid = Date.now();

  const line = (type, payload) => {
    lastLine = Date.now();
    emit(type, payload);
  };
  const say = (text) => {
    said = true;
    lastSaid = Date.now();
    line('text', { text });
  };
  const aside = (text) => {
    const clean = String(text || '').trim();
    if (!clean) return;
    said = true;
    lastSaid = Date.now();
    line('aside', { text: clean });
  };
  const flush = () => {
    if (inDetail) {
      buffer = '';
      return;
    }
    const m = DETAIL_LINE_RE.exec(buffer);
    const raw = m ? buffer.slice(0, m.index) : buffer;
    if (m) inDetail = true;
    const piece = toPiece(raw);
    buffer = '';
    if (piece) say(piece);
  };

  const timer = setInterval(() => {
    const now = Date.now();
    if (now - lastSaid >= (said ? noticeMs : firstNoticeMs)) {
      if (inDetail) {
        line('ping');
        return;
      }
      // Stalled mid-sentence: send the whole words so far, never half of one.
      const safeLen = buffer.length - pendingMarkerTail(buffer);
      const safe = safeLen > 0 ? buffer.slice(0, safeLen) : '';
      const space = safe.search(/\s\S*$/);
      const head = space > 0 ? toPiece(safe.slice(0, space)) : '';
      if (head) {
        buffer = buffer.slice(space);
        say(head);
      } else {
        say(said ? 'Still working on it.' : 'Working on it.');
      }
    } else if (now - lastLine >= pingMs) {
      line('ping');
    }
  }, tickMs);

  return {
    line,
    say,
    aside,
    flush,
    /** True once the engine itself has written something. */
    get answered() {
      return answered;
    },
    get inDetail() {
      return inDetail;
    },
    add(chunk) {
      if (!chunk || inDetail) return;
      if (chunk.trim()) answered = true;
      buffer += chunk;
      const splitMatch = DETAIL_LINE_RE.exec(buffer);
      if (splitMatch) {
        const head = buffer.slice(0, splitMatch.index);
        buffer = '';
        inDetail = true;
        let rem = head;
        for (let end = cutPoint(rem); end !== -1; end = cutPoint(rem)) {
          const piece = toPiece(rem.slice(0, end));
          rem = rem.slice(end);
          if (piece) say(piece);
        }
        const tailPiece = toPiece(rem);
        if (tailPiece) say(tailPiece);
        return;
      }
      const hold = pendingMarkerTail(buffer);
      const safe = hold > 0 ? buffer.slice(0, buffer.length - hold) : buffer;
      let consumed = 0;
      for (let end = cutPoint(safe.slice(consumed)); end !== -1; end = cutPoint(safe.slice(consumed))) {
        const piece = toPiece(safe.slice(consumed, consumed + end));
        consumed += end;
        if (piece) say(piece);
      }
      if (consumed > 0) buffer = buffer.slice(consumed);
    },
    // What was written before a tool call goes out now, and what follows it starts a new paragraph.
    toolBreak() {
      if (inDetail) return;
      flush();
      if (answered) buffer = '\n\n';
    },
    stop() {
      clearInterval(timer);
    },
  };
}
