// The phone gateway shows and speaks every `text` line of /phone/ask as a piece of its own (it puts a space before each
// one and asks the voice service for each). Engines stream a few letters at a time, so text is held back here until a
// sentence is whole. Long silent stretches (tools, a slow local model) are filled too: the app gives up on a turn after
// 120 s with nothing to show, and the gateway after 200 s with no line at all.

// pacer.js is a universal browser/Node script: use exactly the browser's pure
// boundary rules, without a second heuristic or a model formatting request.
import '../../web/ui/pacer.js';
export const VOICE_TIMING = { tickMs: 1000, pingMs: 20_000, firstNoticeMs: 15_000, noticeMs: 90_000 };
export const DETAIL_MARKER = '<<<DETAIL>>>';
const MIN_PIECE = 20;
const { speechHead, createDetailSplitter } = globalThis.NeonPacer;
export const stripDetailForSpeech = speechHead;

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
  let spokenChars = 0;
  const flushBuffer = () => {
    const piece = toPiece(buffer);
    buffer = '';
    if (piece) { spokenChars += piece.length; say(piece); }
  };
  const splitter = createDetailSplitter({
    onHead(text) {
      buffer += text;
      let consumed = 0;
      for (let end = cutPoint(buffer.slice(consumed)); end !== -1; end = cutPoint(buffer.slice(consumed))) {
        const piece = toPiece(buffer.slice(consumed, consumed + end));
        consumed += end;
        if (piece) { spokenChars += piece.length; say(piece); }
      }
      if (consumed) buffer = buffer.slice(consumed);
    },
    onSplit() {
      flushBuffer(); inDetail = true;
      if (!spokenChars) say('The reply is available in chat.');
    },
  });
  const flush = () => { splitter.flush(); flushBuffer(); };

  const timer = setInterval(() => {
    const now = Date.now();
    if (now - lastSaid >= (said ? noticeMs : firstNoticeMs)) {
      if (inDetail) {
        line('ping');
        return;
      }
      // Stalled mid-sentence: send the whole words so far, never half of one.
      const head = toPiece(buffer); // the shared splitter already holds the unfinished word
      if (head) {
        buffer = '';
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
      splitter.push(chunk);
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
