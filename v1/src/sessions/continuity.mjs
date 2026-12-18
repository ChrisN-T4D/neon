const MAX_RAW_CHARS = 3600;
const MAX_SUMMARY_CHARS = 1000;

function fallbackExcerpt(raw, maxChars = 900) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  if (/^(no results|0 results|nothing found)\b/i.test(cleaned)) return '';
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…` : cleaned;
}

async function summarizeForRequest(prompt, rawMemory, localModel = {}, timeoutMs = 3000) {
  const baseUrl = String(localModel?.baseUrl || '').replace(/\/$/, '');
  if (!baseUrl) return { status: 'unavailable', text: '' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Deep-Job': 'Neon continuity note' },
      body: JSON.stringify({
        model: localModel.briefModel || localModel.model || 'default',
        temperature: 0,
        max_tokens: 260,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          {
            role: 'system',
            content:
              'You prepare a concise cross-session continuity note for a personal assistant. ' +
              'Given the user\'s incoming request and retrieved memory snippets, output ONLY 2-4 crisp bullet points ' +
              'of directly relevant facts, prior decisions, or preferences from the snippets. ' +
              'If none of the snippets are genuinely relevant to the incoming request, output exactly "NONE". ' +
              'Never invent facts not present in the snippets.',
          },
          {
            role: 'user',
            content: `Incoming request:\n${String(prompt).slice(0, 600)}\n\nRetrieved memory:\n${rawMemory.slice(0, MAX_RAW_CHARS)}`,
          },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { status: 'unavailable', text: '' };
    const data = await res.json();
    const out = String(data?.choices?.[0]?.message?.content || '')
      .replace(/<think>[\s\S]*?<\/think>/g, '')
      .trim();
    if (!out || /^none\.?$/i.test(out)) return { status: 'none', text: '' };
    return { status: 'ok', text: out.slice(0, MAX_SUMMARY_CHARS) };
  } catch {
    return { status: 'unavailable', text: '' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds a request-aware Memory continuity summary for a fresh conversation/segment.
 * Uses only the user's request text (never private attachments) to query read-only qmd,
 * then optionally distills a compact summary tailored to the incoming request via the local model.
 * Degrades cleanly to '' on timeout or empty results so turns are never blocked.
 */
export async function buildContinuityContext({
  prompt = '',
  memoryClient = null,
  localModel = {},
  project = null,
  kind = 'chat',
  searchTimeoutMs = 2000,
  summarizeTimeoutMs = 3000,
} = {}) {
  const cleanPrompt = String(prompt || '').trim();
  if (!memoryClient || typeof memoryClient.recall !== 'function') return '';
  if (cleanPrompt.length < 8 || cleanPrompt.startsWith('/')) return '';
  // Document chats are scoped strictly to the open Writing document.
  if (kind === 'document') return '';

  const searchQuery = project?.name
    ? `${project.name} ${cleanPrompt}`
    : cleanPrompt;

  const hit = await memoryClient.recall(searchQuery, { limit: 5, timeoutMs: searchTimeoutMs });
  if (!hit.ok || !hit.text) return '';

  const trimmedRaw = fallbackExcerpt(hit.text, MAX_RAW_CHARS);
  if (!trimmedRaw) return '';

  const distilled = await summarizeForRequest(cleanPrompt, trimmedRaw, localModel, summarizeTimeoutMs);
  if (distilled.status === 'ok') return distilled.text;
  if (distilled.status === 'none') return '';

  return fallbackExcerpt(trimmedRaw, 700);
}
