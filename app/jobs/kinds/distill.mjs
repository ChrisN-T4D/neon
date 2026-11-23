// Distill sessions: the LOCAL model reads finished conversations and proposes what is worth remembering. Nothing is kept until you approve it in
// Settings > Memory. Privacy: the model only ever sees the archive rendering (normal-class events only, the same filter as the chat archive), and only
// the local model is used, never a cloud engine. A conversation is read again only when it changed.
import { readSegments } from '../../memory/archive.mjs';

const SYSTEM = `You read one conversation between a person and their assistant, Neon, and pick out what is worth remembering for later conversations.
Keep only DURABLE knowledge: decisions and their reasons, the person's stated preferences and rules, how a machine, service or project is set up,
procedures that worked, and constraints. Skip chit-chat, one-off tasks, anything already obvious, and anything that will be stale within weeks.
NEVER include secrets (passwords, tokens, keys, private URLs with credentials), student or roster data, health or money details, or other people's
personal information. When in doubt, leave it out; an empty list is a good answer.
Reply with JSON only: {"notes":[{"title":"short title","body":"the fact in 1-5 sentences, and why it matters","kind":"fact","scope":"global"}]}
kind is one of fact, rule, procedure, pointer, decision, constraint.
scope is "global" unless the note is clearly about one area of work: then "profile:<area>" (code, writing, home, teaching, ops).`;

const KINDS = new Set(['fact', 'rule', 'procedure', 'pointer', 'decision', 'constraint']);
export function parseNotes(text, max) {
  const m = /\{[\s\S]*\}/.exec(String(text ?? '')); if (!m) return [];
  let v; try { v = JSON.parse(m[0]); } catch { return []; }
  return (Array.isArray(v?.notes) ? v.notes : []).filter((n) => n && typeof n.title === 'string' && typeof n.body === 'string' && n.title.trim() && n.body.trim())
    .slice(0, max).map((n) => ({ title: n.title.trim().slice(0, 120), body: n.body.trim().slice(0, 4000), kind: KINDS.has(n.kind) ? n.kind : 'fact', scope: /^(global|profile:[a-z0-9-]{1,30}|project:[a-z0-9-]{1,60})$/.test(n.scope) ? n.scope : 'global' }));
}

export async function askLocal(llm, md, { fetchImpl = fetch, timeoutMs = 300000, system = SYSTEM } = {}) {
  const r = await fetchImpl(`${llm.url.replace(/\/$/, '')}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json', ...(llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : {}) },
    body: JSON.stringify({ model: llm.model, temperature: 0.2, max_tokens: 3000, messages: [{ role: 'system', content: system }, { role: 'user', content: md }] }) });
  if (!r.ok) throw new Error(`local model answered HTTP ${r.status}`);
  const j = await r.json(); return j?.choices?.[0]?.message?.content ?? '';
}

export const distillSessions = {
  id: 'distill-sessions', builtin: true, label: 'Distill sessions into memory', schedule: { cron: '30 21 * * *' }, needs: 'the Memory module and a local model',
  about: 'Every evening the local model reads the day\'s finished conversations and proposes notes worth remembering. You keep or drop each one in Settings > Memory.',
  settings: [{ key: 'maxSessions', label: 'Conversations per run', type: 'number', default: 6, min: 1, max: 30 }, { key: 'maxNotes', label: 'Notes per conversation, at most', type: 'number', default: 3, min: 1, max: 10 }],
  available: (ctx) => !!(ctx.memory && ctx.llm && ctx.propose && ctx.chatLog),
  async run({ settings, state, ctx, now }) {
    const done = { ...(state.done ?? {}) }, quiet = now().getTime() - 30 * 60000; // a conversation still going is left for the next run
    const todo = readSegments(ctx.chatLog).segments.filter((s) => done[s.name] !== s.hash && Date.parse(s.last) < quiet).sort((a, b) => Date.parse(a.last) - Date.parse(b.last)).slice(0, settings.maxSessions);
    if (!todo.length) return { ok: true, detail: 'no new conversations', state: { done } };
    let proposed = 0, failed = 0;
    for (const s of todo) {
      try {
        const notes = parseNotes(await askLocal(ctx.llm, s.md.slice(0, 24000), { fetchImpl: ctx.fetchImpl }), settings.maxNotes);
        for (const n of notes) { await ctx.propose({ ...n, agent: 'neon-distill', sources: [`_chat-archive/${s.name}.md`] }); proposed++; }
        done[s.name] = s.hash;
      } catch (e) { failed++; if (/inbox is full/i.test(e.message)) break; }
    }
    const keep = Object.fromEntries(Object.entries(done).slice(-500));
    return { ok: !failed, detail: `${todo.length - failed} conversation${todo.length - failed === 1 ? '' : 's'} read, ${proposed} note${proposed === 1 ? '' : 's'} proposed${failed ? `, ${failed} failed` : ''}`, state: { done: keep } };
  },
};
