// The decision model at intake (plan, "0. Intake"), in SHADOW. Strata reads a main-chat message and answers one forced
// choice: chat, brainstorm, fix, job, or ask (not sure), plus whether a model was named (consult) and whether it says to
// go ahead and build (build). In shadow nothing acts on the answer: each one is logged, so its accuracy can be measured
// on real messages before phase 4 switches it on. It runs beside the chat, never in front of it.
// The log keeps no message text: a fingerprint and the length, so an entry can be matched to the chat log when labelling.
import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from './contracts.mjs';

export const DECIDER_SYSTEM = 'You route messages for Neon, a personal assistant that can chat, brainstorm, make small fixes to code, and plan and build bigger jobs. Answer with one JSON object and nothing else.';
export function deciderPrompt(text) {
  return `Which lane does this message belong in?
- "chat": questions, conversation, looking something up, home control, a one-off action on a machine (restart something, check a status), anything answered in a reply.
- "brainstorm": exploring ideas or options with no single answer expected ("what if", "ideas for", "how should we approach", "let's think about").
- "fix": one small, specific change to code or a file in a repository (a typo, a label, a style tweak, one function).
- "job": something to build or change across several steps or files, or that has to be built, tested and shipped.
- "ask": you can't tell.
Also answer:
- "consult": if the message asks a specific other model for its view, which one: "claude", "codex" (also ChatGPT or GPT), "gemini", or "strata" (the local model); otherwise null.
- "build": true only when the message says to go ahead and build what was discussed ("build it", "let's do it", "go ahead and make that").
- "confidence": 0 to 1. "why": at most 15 words.

Message:
"""
${String(text).slice(0, 2000)}
"""

Answer exactly like: {"lane": "chat", "consult": null, "build": false, "confidence": 0.9, "why": "a question about the weather"}`;
}

// The model's answer -> { ok, value, errors }. ChatGPT/GPT name Codex; the first JSON object in the answer counts.
export function parseDecision(raw) {
  const m = String(raw ?? '').match(/\{[\s\S]*\}/); if (!m) return { ok: false, errors: ['no JSON object in the answer'] };
  let v; try { v = JSON.parse(m[0]); } catch (e) { return { ok: false, errors: [`not JSON: ${e.message}`] }; }
  if (typeof v.consult === 'string') { const c = v.consult.toLowerCase(); v.consult = /gpt|openai/.test(c) ? 'codex' : c === 'none' || c === '' ? null : c; }
  if (v.consult === undefined) v.consult = null;
  if (typeof v.why === 'string') v.why = v.why.slice(0, 500);
  return parse('decider', v);
}

export function createIntake({ llm, file, fetchImpl = fetch, now = () => Date.now(), timeoutMs = 60000, maxQueue = 3, log = () => {} }) {
  let tail = Promise.resolve(), waiting = 0;
  async function decide(text) {
    const t0 = now(), cfg = llm(); if (!cfg?.baseUrl || !cfg?.model) return { ok: false, error: 'no local model', ms: 0 };
    try {
      const r = await fetchImpl(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json', ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
        body: JSON.stringify({ model: cfg.model, messages: [{ role: 'system', content: DECIDER_SYSTEM }, { role: 'user', content: deciderPrompt(text) }], max_tokens: 200, temperature: 0, stream: false, chat_template_kwargs: { enable_thinking: false } }) });
      if (!r.ok) return { ok: false, error: `HTTP ${r.status}`, ms: now() - t0 };
      const p = parseDecision((await r.json())?.choices?.[0]?.message?.content);
      return p.ok ? { ok: true, decision: p.value, ms: now() - t0 } : { ok: false, error: p.errors.join('; ').slice(0, 300), ms: now() - t0 };
    } catch (e) { return { ok: false, error: e?.name === 'TimeoutError' ? 'timed out' : String(e.message).slice(0, 200), ms: now() - t0 }; }
  }
  const fingerprint = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 12);
  const write = (entry) => { try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 }); } catch (e) { log(`intake: could not log: ${e.message}`); } };
  const row = (text, user, d, extra = {}) => ({ at: new Date(now()).toISOString(), user, len: String(text).length, fingerprint: fingerprint(text), ms: d.ms, ...(d.ok ? { valid: true, ...d.decision } : { valid: false, error: d.error }), ...extra });
  return {
    decide,
    // Live routing (intake-router.mjs) logs its decisions here too, with what it did, so the numbers stay complete.
    record: (text, d, { user = 'owner', acted = null } = {}) => write(row(text, user, d, { acted })),
    // Fire and forget: decide in the background, one at a time, and log it. A burst beyond the queue is skipped, not delayed.
    shadow(text, { user = 'owner' } = {}) {
      if (waiting >= maxQueue) return false;
      waiting += 1;
      tail = tail.then(async () => { write(row(text, user, await decide(text))); }).catch(() => {}).finally(() => { waiting -= 1; });
      return true;
    },
    // The latest decisions and how they split, for GET /pipeline/intake.
    recent(n = 50) {
      const rows = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(-2000).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
      const lanes = {}; for (const r of rows) { const k = r.valid ? r.lane : 'invalid'; lanes[k] = (lanes[k] ?? 0) + 1; }
      const ms = rows.filter((r) => r.valid).map((r) => r.ms).sort((a, b) => a - b);
      return { total: rows.length, lanes, medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null, recent: rows.slice(-n).reverse() };
    },
  };
}
