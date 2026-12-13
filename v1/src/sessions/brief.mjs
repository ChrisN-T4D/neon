export function fallbackBrief(messages = []) {
  const turns = messages.filter((m) => m.type === 'user' || m.type === 'assistant');
  const lastUser = [...turns].reverse().find((m) => m.type === 'user');
  const snippet = lastUser ? String(lastUser.text || '').trim().slice(0, 220) : '';
  return {
    text: `Previous segment had ${turns.length} messages.${snippet ? ` Last user request: "${snippet}"` : ''}`,
    openQuestions: [],
    source: 'fallback',
    createdAt: Date.now(),
  };
}

export async function generateBriefLLM(messages = [], localModel = {}) {
  const turns = messages
    .filter((m) => m.type === 'user' || m.type === 'assistant')
    .slice(-30)
    .map((m) => `${m.type.toUpperCase()}: ${String(m.text || '').slice(0, 700)}`)
    .join('\n');

  if (!turns) return fallbackBrief(messages);

  const baseUrl = (localModel.baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/$/, '');
  const model = localModel.briefModel || localModel.model || 'default';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Deep-Job': 'Neon brief' },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content:
              'Summarize this conversation segment into JSON: {"text": "concise 3-5 sentence summary of decisions and current state", "openQuestions": ["short open question"]}. Return ONLY valid JSON.',
          },
          { role: 'user', content: turns },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || '';
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('non-JSON brief');
    const parsed = JSON.parse(match[0]);
    return {
      text: String(parsed.text || '').slice(0, 1000) || fallbackBrief(messages).text,
      openQuestions: Array.isArray(parsed.openQuestions)
        ? parsed.openQuestions.map((q) => String(q).slice(0, 180)).slice(0, 5)
        : [],
      source: 'local_llm',
      createdAt: Date.now(),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Non-blocking brief helper (ported from Neon's 1500ms wait + async upgrade pattern).
 */
export async function makeBriefFast(messages, localModel, { waitMs = 1500, onUpgrade = null } = {}) {
  const fb = fallbackBrief(messages);
  let settled = false;

  const llmPromise = generateBriefLLM(messages, localModel)
    .then((b) => {
      if (settled && typeof onUpgrade === 'function') onUpgrade(b);
      return b;
    })
    .catch(() => fb);

  const timeoutPromise = new Promise((resolve) => {
    setTimeout(() => {
      settled = true;
      resolve(fb);
    }, waitMs);
  });

  const winner = await Promise.race([llmPromise, timeoutPromise]);
  settled = true;
  return winner;
}
