// A direct, streaming call to the local model for the quick lane. No OpenCode process, no MCP setup: one HTTP request,
// with thinking switched off, so a short answer costs about as much as its words.

/**
 * Streams one chat completion. Yields:
 *   { type: 'text', text }                       a piece of the answer
 *   { type: 'tool_calls', calls: [{id, name, args}] }  the model asked for tools (ends the stream)
 *   { type: 'end', finish }                      done
 */
export async function* streamChat({
  baseUrl,
  model,
  messages,
  tools = null,
  maxTokens = 300,
  temperature = 0.5,
  signal = undefined,
  fetchFn = fetch,
  firstByteMs = 60_000,
}) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const wait = setTimeout(() => ctrl.abort(), firstByteMs);
  try {
    const res = await fetchFn(`${String(baseUrl).replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      // A person is waiting on this answer: the broker lets it run between the steps of a long agent run.
      headers: { 'content-type': 'application/json', authorization: 'Bearer local', 'X-Deep-Priority': 'high', 'X-Deep-Job': 'Neon voice quick lane' },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        max_tokens: maxTokens,
        temperature,
        // Thinking is what makes a one-line answer take five seconds. Neon's quick lane never wants it.
        chat_template_kwargs: { enable_thinking: false },
        ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
      }),
    });
    clearTimeout(wait);
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`The local model answered ${res.status}${detail ? `: ${detail}` : ''}`);
    }

    const decoder = new TextDecoder();
    let buf = '';
    let finish = null;
    const calls = new Map(); // index -> { id, name, args }
    let inThink = false;

    const handle = function* (payload) {
      let chunk;
      try { chunk = JSON.parse(payload); } catch { return; }
      const choice = chunk?.choices?.[0];
      if (!choice) return;
      const delta = choice.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        // A model that thinks anyway must not have its thoughts read aloud.
        let text = delta.content;
        if (inThink) {
          const end = text.indexOf('</think>');
          if (end < 0) text = '';
          else { inThink = false; text = text.slice(end + 8); }
        }
        if (text.includes('<think>')) {
          const start = text.indexOf('<think>');
          const end = text.indexOf('</think>', start);
          if (end < 0) { inThink = true; text = text.slice(0, start); }
          else text = text.slice(0, start) + text.slice(end + 8);
        }
        if (text) yield { type: 'text', text };
      }
      for (const tc of delta.tool_calls || []) {
        const i = tc.index ?? 0;
        const cur = calls.get(i) || { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(i, cur);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    };

    for await (const part of res.body) {
      buf += decoder.decode(part, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        yield* handle(payload);
      }
    }
    const tail = buf.trim();
    if (tail.startsWith('data:') && !tail.includes('[DONE]')) yield* handle(tail.slice(5).trim());

    if (calls.size) {
      const list = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => {
        let args = {};
        try { args = c.args ? JSON.parse(c.args) : {}; } catch { args = {}; }
        return { id: c.id || `call_${i}`, name: c.name, args };
      }).filter((c) => c.name);
      if (list.length) {
        yield { type: 'tool_calls', calls: list };
        return;
      }
    }
    yield { type: 'end', finish };
  } finally {
    clearTimeout(wait);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
