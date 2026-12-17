// One chat request to the local model (an OpenAI-compatible endpoint, normally the Strata broker).
// `headers` carries the lease headers so the broker knows the request belongs to the run's lease.

export async function chat({ baseUrl, model, messages, tools, headers = {}, maxTokens = 4000, temperature = 0.6, timeoutMs = 240000, fetchImpl = fetch }) {
  const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', max_tokens: maxTokens, temperature }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const started = Date.now();
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`model HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  const body = await res.json();
  const choice = body.choices?.[0] || {};
  return {
    message: choice.message || {},
    finish: choice.finish_reason || null,
    usage: body.usage || {},
    ms: Date.now() - started,
  };
}

export async function listModels({ baseUrl, fetchImpl = fetch }) {
  const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/models`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`models HTTP ${res.status}`);
  const body = await res.json();
  return (body.data || []).map((m) => m.id);
}
