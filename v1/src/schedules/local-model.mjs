// One plain completion on the local model: no tools, a time limit, and only the final answer (not the reasoning).
export async function askLocal(localModel = {}, system, user, { maxTokens = 3000, timeoutMs = 5 * 60_000 } = {}) {
  const baseUrl = String(localModel.baseUrl || '').replace(/\/$/, '');
  if (!baseUrl) throw new Error('No local model is set');
  // "fetch failed" says nothing on a phone notice, so name what is wrong.
  const unreachable = (err) => new Error(err.name === 'TimeoutError' ? 'The local model did not answer in time' : 'The local model is not reachable (is it switched off?)');
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Deep-Job': 'Neon scheduled task' },
    body: JSON.stringify({
      model: localModel.model || 'default',
      temperature: 0.2,
      max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((err) => { throw unreachable(err); });
  if (!res.ok) throw new Error(`The local model answered HTTP ${res.status}`);
  const text = String((await res.json())?.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!text) throw new Error('The local model gave an empty answer');
  return text;
}
