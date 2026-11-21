// Segment briefs: a short rolling summary written when a conversation segment ends, so the next segment starts with memory
// but not with the whole transcript. Written by the LOCAL model (free, private). Every brief records which events it came from.
const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const BROKER = 'http://127.0.0.1:11402/v1/chat/completions';

export function transcriptOf(events, { maxMsgs = 30, maxChars = 700 } = {}) {
  return events.filter((e) => e.type === 'message' && e.data?.text).slice(-maxMsgs).map((e) => `${e.data.role === 'user' ? 'The user' : 'Neon'}: ${trunc(e.data.text, maxChars)}`).join('\n');
}

// No model needed: what we can say for sure.
export function fallbackBrief(events) {
  const msgs = events.filter((e) => e.type === 'message' && e.data?.text);
  const lastUser = [...msgs].reverse().find((e) => e.data.role === 'user');
  return { text: msgs.length ? `${msgs.length} messages. Last thing the user said: "${trunc(lastUser?.data.text ?? '', 200)}"` : 'No messages in the previous session.', openQuestions: [], auto: true };
}

export async function makeBrief(events, { fetchImpl = fetch, url = BROKER, model = 'deep', apiKey = '', timeoutMs = 90000 } = {}) {
  if (!url) return { ...fallbackBrief(events), ...(events.length ? { sourceRange: { from: events[0].seq ?? 0, to: events.at(-1).seq ?? 0 } } : {}) }; // no local model: the plain brief
  const t = transcriptOf(events);
  const range = events.length ? { from: events[0].seq ?? 0, to: events.at(-1).seq ?? 0 } : undefined;
  if (!t) return { ...fallbackBrief(events), ...(range ? { sourceRange: range } : {}) };
  try {
    const r = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', 'x-deep-job': 'segment-brief', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model, temperature: 0, seed: 1234, max_tokens: 500, chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: 'You write a brief of a conversation so the next session can continue it. Use only what is in the transcript; do not add facts. Reply with JSON only: {"text": "2-4 sentences: what we were doing, decisions made, the next step", "openQuestions": ["questions still unanswered, max 3"]}.' },
          { role: 'user', content: t }] }) });
    if (!r.ok) throw new Error(`broker ${r.status}`);
    const m = (await r.json()).choices?.[0]?.message?.content ?? '';
    const j = JSON.parse(m.slice(m.indexOf('{'), m.lastIndexOf('}') + 1));
    if (typeof j.text !== 'string' || !j.text.trim()) throw new Error('empty brief');
    return { text: trunc(j.text.trim(), 800), openQuestions: (Array.isArray(j.openQuestions) ? j.openQuestions : []).filter((q) => typeof q === 'string').slice(0, 3).map((q) => trunc(q, 200)), ...(range ? { sourceRange: range } : {}) };
  } catch { return { ...fallbackBrief(events), ...(range ? { sourceRange: range } : {}) }; }
}
