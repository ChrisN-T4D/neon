// Times the hops of one /phone/ask turn on this side, so the wait between "the phone asked" and "the first spoken sentence left"
// can be split into the engine starting, its first words and the held-back wait for a whole sentence (spoken-stream.mjs).
// Logged as one `phone-timing` line per turn (journalctl --user -u neon1 | grep phone-timing); the gateway logs a `voice-timing` line
// for the same turn with the hops on its side.
//   first_event_ms  any engine event (the engine is up)       first_tool_ms   the first tool call
//   first_text_ms   the engine's first words                  first_piece_ms  the first sentence sent on to the phone
//   done_ms         the turn finished                         tools           how many tool calls

export function createAskTiming(now = Date.now) {
  const t0 = now();
  const marks = {};
  let tools = 0;
  return {
    mark(name) { marks[name] ??= now() - t0; },
    has(name) { return marks[name] !== undefined; },
    tool() { tools += 1; this.mark('first_tool'); },
    line() {
      const parts = ['first_event', 'first_tool', 'first_text', 'first_piece', 'done']
        .filter((k) => marks[k] !== undefined).map((k) => `${k}_ms=${marks[k]}`);
      if (tools) parts.push(`tools=${tools}`);
      return `phone-timing ${parts.join(' ')}`;
    },
  };
}
