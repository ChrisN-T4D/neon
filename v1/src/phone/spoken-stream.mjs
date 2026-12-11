// The phone gateway shows and speaks every `text` line of /phone/ask as a piece of its own (it puts a space before each
// one and asks the voice service for each). Engines stream a few letters at a time, so text is held back here until a
// sentence is whole. Long silent stretches (tools, a slow local model) are filled too: the app gives up on a turn after
// 120 s with nothing to show, and the gateway after 200 s with no line at all.

export const VOICE_TIMING = { tickMs: 1000, pingMs: 20_000, firstNoticeMs: 15_000, noticeMs: 90_000 };

const MIN_PIECE = 20;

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
  const flush = () => {
    const piece = toPiece(buffer);
    buffer = '';
    if (piece) say(piece);
  };

  const timer = setInterval(() => {
    const now = Date.now();
    if (now - lastSaid >= (said ? noticeMs : firstNoticeMs)) {
      // Stalled mid-sentence: send the whole words so far, never half of one.
      const space = buffer.search(/\s\S*$/);
      const head = space > 0 ? toPiece(buffer.slice(0, space)) : '';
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
    flush,
    /** True once the engine itself has written something. */
    get answered() {
      return answered;
    },
    add(chunk) {
      if (!chunk) return;
      if (chunk.trim()) answered = true;
      buffer += chunk;
      for (let end = cutPoint(buffer); end !== -1; end = cutPoint(buffer)) {
        const piece = toPiece(buffer.slice(0, end));
        buffer = buffer.slice(end);
        if (piece) say(piece);
      }
    },
    // What was written before a tool call goes out now, and what follows it starts a new paragraph.
    toolBreak() {
      flush();
      if (answered) buffer = '\n\n';
    },
    stop() {
      clearInterval(timer);
    },
  };
}
