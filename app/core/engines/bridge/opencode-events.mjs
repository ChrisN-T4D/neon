// Turns OpenCode 2 server events (GET /api/event, server-sent events) into the bridge's JSON lines, so Neon shows an OpenCode turn
// as it happens: reply text as it is written, the model's thinking, and each tool it calls. Pure: no I/O, one translator per turn.
//
// Bridge lines out (runners/opencode-v2.mjs turns them into contract events):
//   { kind: 'delta', id, text }           a piece of reply text           -> message.delta
//   { kind: 'message', text }             a finished reply text block     -> message (settles the live bubble)
//   { kind: 'thought.delta', id, text }   a piece of the model's thinking -> thought.delta
//   { kind: 'reasoning', text }           a finished thinking block       -> thought.summary
//   { kind: 'tool', phase: 'start', tool } / { kind: 'tool', phase: 'end', tool, ok }  -> tool.call / tool.result
//
// What OpenCode 2.4.2 actually sends (recorded 2026-11-27):
// - The model gets one tool, `execute`, and writes code that calls the real tools (`tools.shell.device_status({})`). The real names arrive
//   only in `session.tool.progress` (metadata.toolCalls[i] = { tool: 'shell.device_status', status }), so those are what Neon shows.
//   `search` is the code tool's own tool finder: bookkeeping, not shown.
// - A thinking block's `reasoning.ended` can come after its reply text has started. The chat closes the thinking card when text or a tool
//   starts, so the block is settled at that moment (from the deltas so far) and the late `ended` is dropped; otherwise a second card appears.
// - The wait endpoint answers a moment before the last text and `session.execution.succeeded` arrive here, so the bridge reads on until
//   `busy` is false (see settle in the bridge).
// - Anything that would wait for a person inside OpenCode's own UI (its `question` form, a permission prompt) would hang the turn unseen:
//   Neon turns its `question` tool off (runners.mjs), and as a safety net a form is shown in chat as text and then cancelled, and a
//   permission prompt is refused. The bridge does the cancelling: lines whose kind starts with `_` are actions for it, never sent on.
export const THOUGHT_MAX = 6000; // the thought.summary cut the runners share
const HIDDEN_TOOLS = new Set(['search', 'question']);

// An OpenCode question form as chat text, so the person sees what was asked and can answer in their next message.
export function formText(form) {
  const lines = [];
  for (const f of Array.isArray(form?.fields) ? form.fields : []) {
    if (!f || f.hidden || f.type === 'external') continue;
    const ask = String(f.description || f.title || f.key || '').trim();
    if (ask) lines.push(`**${ask}**`);
    for (const o of Array.isArray(f.options) ? f.options : []) {
      const label = String(o?.label ?? o?.value ?? '').trim();
      if (label) lines.push(`- ${label}${o?.description ? ` (${String(o.description).trim()})` : ''}`);
    }
  }
  if (!lines.length) lines.push(`**${String(form?.title || 'OpenCode asked a question')}**`);
  return `${lines.join('\n')}\n\nReply here with your answer.`.slice(0, 4000);
}
const FINAL = (status) => status && status !== 'running' && status !== 'pending';
export const nestedToolName = (raw) => { const s = String(raw ?? ''); const i = s.indexOf('.'); return i > 0 ? `mcp__${s.slice(0, i)}__${s.slice(i + 1)}` : s; };

export function createTranslator() {
  let sessionID = null, thought = null, busy = false, terminal = null, lastError = null, asked = false;
  const settledThoughts = new Set(), saidBlocks = new Set(), saidTexts = new Set();
  const streamed = new Map(); // text block key -> text streamed so far
  const direct = new Map(); // call id -> tool name, for tools called without the code wrapper
  const nested = new Map(); // `${callId}:${index}` -> { tool, done }
  const keyOf = (d) => `${d.assistantMessageID}:${d.ordinal ?? 0}`;

  function settleThought(out, finalText) {
    if (!thought) return;
    const text = String(finalText ?? thought.text).slice(0, THOUGHT_MAX);
    if (text.trim()) out.push({ kind: 'reasoning', text });
    settledThoughts.add(thought.key); thought = null;
  }
  function endNested(out, callId, ok) {
    for (const [k, n] of nested) if (k.startsWith(`${callId}:`) && !n.done) { n.done = true; out.push({ kind: 'tool', phase: 'end', tool: n.tool, ok }); }
  }

  function handle(ev) {
    const out = [], d = ev?.data ?? {};
    const type = String(ev?.type ?? '');
    if (type === 'form.created') {
      const form = d.form;
      if (!sessionID || form?.sessionID !== sessionID || !form?.id) return out;
      settleThought(out);
      const text = formText(form);
      saidTexts.add(text.trim()); asked = true;
      out.push({ kind: 'message', text }, { kind: '_cancelForm', id: String(form.id) });
      return out;
    }
    if (type === 'permission.asked') {
      if (!sessionID || d.sessionID !== sessionID || !d.id) return out;
      out.push({ kind: '_rejectPermission', id: String(d.id) });
      return out;
    }
    if (!type.startsWith('session.')) return out;
    if (!sessionID || d.sessionID !== sessionID) return out;
    switch (type) {
      case 'session.execution.started': busy = true; terminal = null; break;
      case 'session.execution.succeeded': settleThought(out); busy = false; terminal = { type: 'succeeded' }; break;
      case 'session.execution.failed': settleThought(out); busy = false; terminal = { type: 'failed', message: String(d.error?.message ?? d.error?.type ?? 'OpenCode turn failed') }; break;
      case 'session.execution.interrupted': settleThought(out); busy = false; terminal = { type: 'interrupted', reason: String(d.reason ?? 'unknown') }; break;
      case 'session.step.failed': case 'session.retry.scheduled': if (d.error?.message) lastError = String(d.error.message); break;
      case 'session.step.ended': settleThought(out); break;

      case 'session.reasoning.started': settleThought(out); thought = { key: keyOf(d), text: '' }; break;
      case 'session.reasoning.delta': {
        const key = keyOf(d);
        if (settledThoughts.has(key) || typeof d.delta !== 'string') break;
        if (thought?.key !== key) { settleThought(out); thought = { key, text: '' }; }
        const piece = d.delta.slice(0, Math.max(0, THOUGHT_MAX - thought.text.length));
        if (piece) { thought.text += piece; out.push({ kind: 'thought.delta', id: key, text: piece }); }
        break;
      }
      case 'session.reasoning.ended': {
        const key = keyOf(d);
        if (thought?.key === key) settleThought(out, d.text || thought.text);
        else if (!settledThoughts.has(key) && String(d.text ?? '').trim()) { settledThoughts.add(key); out.push({ kind: 'reasoning', text: String(d.text).slice(0, THOUGHT_MAX) }); }
        break;
      }

      case 'session.text.started': settleThought(out); streamed.set(keyOf(d), ''); break;
      case 'session.text.delta': {
        if (typeof d.delta !== 'string' || !d.delta) break;
        settleThought(out);
        const key = keyOf(d);
        if (saidBlocks.has(key)) break;
        streamed.set(key, (streamed.get(key) ?? '') + d.delta);
        out.push({ kind: 'delta', id: key, text: d.delta });
        break;
      }
      case 'session.text.ended': {
        settleThought(out);
        const key = keyOf(d);
        if (saidBlocks.has(key)) break;
        const text = String(d.text ?? '').trim() ? String(d.text) : (streamed.get(key) ?? '');
        if (!text.trim()) break;
        saidBlocks.add(key); saidTexts.add(text.trim());
        out.push({ kind: 'message', text });
        break;
      }

      case 'session.tool.input.started': {
        settleThought(out);
        const name = String(d.name ?? '');
        if (name && name !== 'execute' && !HIDDEN_TOOLS.has(name)) { direct.set(d.id, name); out.push({ kind: 'tool', phase: 'start', tool: name }); }
        break;
      }
      case 'session.tool.progress': {
        const calls = Array.isArray(d.metadata?.toolCalls) ? d.metadata.toolCalls : [];
        calls.forEach((c, i) => {
          const raw = String(c?.tool ?? '');
          if (!raw || HIDDEN_TOOLS.has(raw)) return;
          const k = `${d.id}:${i}`;
          let n = nested.get(k);
          if (!n) { n = { tool: nestedToolName(raw), done: false }; nested.set(k, n); out.push({ kind: 'tool', phase: 'start', tool: n.tool }); }
          if (!n.done && FINAL(c.status)) { n.done = true; out.push({ kind: 'tool', phase: 'end', tool: n.tool, ok: c.status === 'completed' }); }
        });
        break;
      }
      case 'session.tool.success': case 'session.tool.failed': {
        const ok = type === 'session.tool.success';
        endNested(out, d.id, ok);
        const name = direct.get(d.id);
        if (name) { direct.delete(d.id); out.push({ kind: 'tool', phase: 'end', tool: name, ok }); }
        break;
      }
      case 'session.idle': busy = false; break;
      case 'session.status': if (d.status?.type === 'idle') busy = false; else if (d.status?.type === 'busy') busy = true; break;
      default: break;
    }
    return out;
  }

  return {
    handle,
    setSession(id) { sessionID = id; },
    get busy() { return busy; },
    get terminal() { return terminal; },
    get lastError() { return lastError; },
    // A question form went to chat and was cancelled: OpenCode then stops the turn (reason "shutdown"), which is the expected end, not a failure.
    get asked() { return asked; },
    // Whether this exact reply text already went out, so the end-of-turn read of the session does not send it twice.
    said(text) { return saidTexts.has(String(text ?? '').trim()); },
  };
}

// Server-sent events parser: feed it chunks, get back the JSON of each `data:` block. `: heartbeat` comments and non-JSON blocks are skipped.
export function createSseParser() {
  let buf = '';
  return (chunk) => {
    buf += String(chunk).replace(/\r\n/g, '\n');
    const events = [];
    let at;
    while ((at = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, at); buf = buf.slice(at + 2);
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data) continue;
      try { events.push(JSON.parse(data)); } catch {}
    }
    if (buf.length > 8 << 20) buf = ''; // one runaway block must not grow without end
    return events;
  };
}
