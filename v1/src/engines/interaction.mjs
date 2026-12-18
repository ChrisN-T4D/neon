// The adapter contract is deliberately independent of model text. IDs describe
// native activity; no prompt, schema, or model call is needed to create them.
export function createInteraction(runId) {
  let ordinal = 0, current = null;
  const calls = new Map();
  const next = () => `${runId}:${++ordinal}`;
  return (event) => {
    const ev = { ...event, runId };
    if (ev.type === 'text_delta' || ev.type === 'thinking_delta') {
      if (!current || current.type !== ev.type || ev.start || (ev.blockId && ev.blockId !== current.native)) {
        current = { type: ev.type, native: ev.blockId, id: next() };
      }
      return { ...ev, blockId: current.id };
    }
    if (ev.type === 'tool_use') {
      current = null;
      const id = ev.id || next();
      if (calls.has(id)) return null; // replay of this call, not a second call of the same name
      calls.set(id, { name: ev.name, done: false });
      return { ...ev, id, blockId: id, parentId: ev.parentId || null };
    }
    if (ev.type === 'tool_result') {
      const id = ev.id || [...calls].find(([, c]) => !c.done && (!ev.name || c.name === ev.name))?.[0];
      const call = calls.get(id);
      if (!call || call.done) return null;
      call.done = true;
      return { ...ev, id, blockId: id, name: call.name };
    }
    return ev;
  };
}

export async function* interactionEvents(events, runId) {
  const normalize = createInteraction(runId);
  for await (const event of events) {
    const normalized = normalize(event);
    if (normalized) yield normalized;
  }
}
