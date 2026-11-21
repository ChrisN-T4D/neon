import { Router, Request, Response } from 'express';
import { asyncHandler } from './helpers.js';

// AI card drafting: one line in, questions back, then a filled-out card. Stateless: the client sends the
// brief plus every question/answer so far. Talks to the local llama broker (OpenAI-compatible).
const BASE = (process.env.DRAFT_LLM_BASE_URL || 'http://ollama:11434/v1').replace(/\/+$/, '');
const MODEL = process.env.DRAFT_LLM_MODEL || 'deep';
const KEY = process.env.LLAMA_SWAP_API_KEY || '';
const MAX_ROUNDS = 2;

const SYSTEM = `You help the user write task cards for a project board that AI coding agents pick up.
The user gives a one-line idea. Decide whether you can write a good card, then reply with ONE JSON object and nothing else.

If key details are missing (what done looks like, where in the code/site, constraints, how to test, who it is for), ask:
{"status":"ask","questions":["short question 1","short question 2"]}
Ask at most 4 questions, each answerable in a sentence. Never ask what you can sensibly assume. Never repeat a question already answered.

When you have enough (or no more questions are allowed), write the card:
{"status":"ready","title":"imperative title under 80 chars","priority":"low|medium|high","description":"markdown"}
The description uses these sections, skipping any that do not apply: "Goal", "Details", "Acceptance criteria" (a checklist of "- [ ]" lines), "Notes / constraints". Under 1500 characters. State only what the user said or clearly implied; if you assumed something, put it under Notes as "Assumed: ...". Do not invent file names, commands or numbers.`;

interface QA { q: string; a: string }

function extractJson(text: string): any {
  const cleaned = text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('model did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

export function createDraftRouter(): Router {
  const router = Router();

  // POST /api/draft { brief, projectName?, answers?: [{q,a}] }
  router.post('/', asyncHandler(async (req: Request, res: Response) => {
    const { brief, projectName, answers } = req.body ?? {};
    if (typeof brief !== 'string' || !brief.trim() || brief.length > 1000) {
      res.status(400).json({ error: 'brief is required (max 1000 characters)' });
      return;
    }
    const qa: QA[] = Array.isArray(answers)
      ? answers.filter((x: any) => x && typeof x.q === 'string' && typeof x.a === 'string').slice(0, 12)
          .map((x: QA) => ({ q: x.q.slice(0, 300), a: x.a.slice(0, 600) }))
      : [];
    const rounds = Math.ceil(qa.length / 3);
    const mustFinish = rounds >= MAX_ROUNDS;

    const lines = [`Project: ${typeof projectName === 'string' ? projectName.slice(0, 100) : 'unknown'}`, `The user's one-line idea: ${brief.trim()}`];
    if (qa.length) {
      lines.push('', 'Questions already asked and answered:');
      for (const x of qa) lines.push(`Q: ${x.q}`, `A: ${x.a.trim() || '(no answer, use your best judgement)'}`);
    }
    lines.push('', mustFinish ? 'You may not ask more questions. Reply with status "ready".' : 'Reply now.');

    const r = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}`, 'X-Deep-Job': 'board card draft' },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: lines.join('\n') }],
        max_tokens: 1200,
        temperature: 0.2,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(180_000),
    }).catch((e: Error) => { throw new Error(`AI model unreachable: ${e.message}`); });
    if (!r.ok) { res.status(502).json({ error: `AI model returned ${r.status}` }); return; }
    const data: any = await r.json();
    let out: any;
    try { out = extractJson(String(data?.choices?.[0]?.message?.content ?? '')); }
    catch { res.status(502).json({ error: 'AI reply was not usable, try again' }); return; }

    if (out.status === 'ask' && !mustFinish && Array.isArray(out.questions) && out.questions.length) {
      res.json({ status: 'ask', questions: out.questions.filter((q: unknown) => typeof q === 'string').slice(0, 4).map((q: string) => q.slice(0, 300)) });
      return;
    }
    if (typeof out.title === 'string' && typeof out.description === 'string') {
      res.json({
        status: 'ready',
        title: out.title.slice(0, 120),
        priority: ['low', 'medium', 'high'].includes(out.priority) ? out.priority : 'medium',
        description: out.description.slice(0, 4000),
      });
      return;
    }
    res.status(502).json({ error: 'AI reply was not usable, try again' });
  }));

  return router;
}
