// The two kinds of worker a pipeline run can use.
//
// Text worker (the local model, Strata, called directly): no tools at all. Neon reads the step's files from the job's
// worktree, gives them to the model with the spec, takes back the full new contents in a fixed format, and hands them in
// with submit_result itself. Neon then writes them (ports.apply), refusing any file the step doesn't list. One request at
// a time: the local model has one slot. (Started from the dropped ask_local tool's queue.)
//
// Agent worker (Claude Code, Codex, OpenCode, Qwen, Antigravity): the engine runs headless with an engine config built
// around this run's key, so it reaches only its run's tools, behind the fence. Its built-in tools are off, as in chat.
import { redact } from '../policy/policy.mjs';
import { checkChangeText, promptFor } from './prompts.mjs';

const TEXT_SYSTEM = 'You are a careful programmer doing exactly one task. Output only what the format asks for: no preamble, no commentary, no markdown fences around the format.';
const FILE_RE = /^=== FILE: (.+?) ===\n([\s\S]*?)\n?=== END FILE ===$/gm;
const stripThink = (s) => String(s ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

// Strata effort profiles: 'strata' keeps thinking off for fast boilerplate/docs; ':low', ':medium', ':high' enable Qwen3 thinking with matching reasoning effort and token headroom.
export const STRATA_EFFORT = Object.freeze({
  strata: { thinking: false, effort: null, maxTokens: 16000 },
  'strata:low': { thinking: true, effort: 'low', maxTokens: 24000 },
  'strata:medium': { thinking: true, effort: 'medium', maxTokens: 32000 },
  'strata:high': { thinking: true, effort: 'high', maxTokens: 48000 },
});

// The text worker's answer -> { files, summary } or null. A file's body may come wrapped in ``` fences; those are removed.
export function parseFiles(text) {
  const clean = stripThink(text);
  const files = [];
  for (const m of clean.matchAll(FILE_RE)) {
    let body = m[2]; const fenced = body.match(/^```[\w-]*\n([\s\S]*?)\n?```\s*$/);
    if (fenced) body = fenced[1];
    files.push({ path: m[1].trim(), content: body.endsWith('\n') ? body : `${body}\n` });
  }
  const summary = clean.match(/^SUMMARY:\s*(.+)$/m)?.[1]?.trim() ?? '';
  return files.length ? { files, summary: summary || `Changed ${files.map((f) => f.path).join(', ')}` } : null;
}
// A text reviewer's verdict: the first JSON object in the answer.
export function parseVerdict(text) {
  const m = stripThink(text).match(/\{[\s\S]*\}/); if (!m) return null;
  try { const v = JSON.parse(m[0]); return v && (v.verdict === 'pass' || v.verdict === 'fail') ? { verdict: v.verdict, defects: Array.isArray(v.defects) ? v.defects : [] } : null; } catch { return null; }
}

// Runs fn with a signal that stops when the caller aborts or after `ms`; the error says which it was.
async function within(signal, ms, who, fn) {
  if (signal?.aborted) throw new Error('cancelled');
  const ac = new AbortController(), stop = () => ac.abort(new Error('cancelled'));
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => ac.abort(new Error(`${who} did not finish within ${Math.round(ms / 60000)} minutes`)), ms);
  const gone = new Promise((_, reject) => ac.signal.addEventListener('abort', () => reject(ac.signal.reason), { once: true }));
  try { return await Promise.race([fn(ac.signal), gone]); }
  catch (e) { throw ac.signal.aborted ? ac.signal.reason : e; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

export function createTextWorker({ llm, readFile, submit, fetchImpl = fetch, timeoutMs = 900000, maxTokens = null, log = () => {} }) {
  let tail = Promise.resolve();
  const ask = async (messages, signal, roleModel = 'strata') => {
    const mode = STRATA_EFFORT[roleModel] ?? STRATA_EFFORT.strata;
    const limit = maxTokens ?? mode.maxTokens;
    const r = await fetchImpl(`${llm().baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', ...(llm().apiKey ? { authorization: `Bearer ${llm().apiKey}` } : {}) },
      body: JSON.stringify({ model: llm().model, messages, max_tokens: limit, temperature: 0.2, stream: false,
        chat_template_kwargs: { enable_thinking: mode.thinking }, ...(mode.effort ? { reasoning_effort: mode.effort } : {}) }) });
    if (!r.ok) throw new Error(`the local model answered HTTP ${r.status}`);
    const c = (await r.json())?.choices?.[0], text = typeof c?.message?.content === 'string' ? c.message.content : '';
    if (!text.trim()) throw new Error('the local model returned an empty answer');
    if (c.finish_reason === 'length') throw new Error(`the local model's answer was cut off at ${limit} tokens`);
    return text;
  };
  async function work({ job, run, role, task, scope, signal }) {
    const s = task.step, files = [];
    for (const f of s.files) { let content = null; try { content = await readFile(task.device, `${task.root}/${f}`); } catch { /* a new file */ } files.push({ path: f, content }); }
    const cmds = s.checks.filter((c) => c.type === 'command').map((c) => c.run);
    const prompt = `Task: ${s.title}\n\n${s.spec}\n\nThe overall goal: ${task.goal}\n${cmds.length ? `It must pass: ${cmds.join(' ; ')} (run from the repo root).\n` : ''}${task.defects?.length ? `\nYour previous attempt failed. Fix exactly these:\n${task.defects.map((d) => `- ${d.what}`).join('\n')}\n` : ''}${task.guidance ? `\nGuidance for this attempt:\n${task.guidance}\n` : ''}
Current files (a file marked NEW does not exist yet):
${files.map((f) => `--- ${f.path}${f.content === null ? ' (NEW)' : ''} ---\n${f.content ?? ''}`).join('\n')}

Answer with the FULL new contents of each file you change, using exactly this format, then one summary line:
=== FILE: <path> ===
<the whole file>
=== END FILE ===
SUMMARY: <one line saying what you changed>

You may only change: ${s.files.join(', ')}.`;
    let messages = [{ role: 'system', content: TEXT_SYSTEM }, { role: 'user', content: prompt }];
    for (let tryNo = 1; ; tryNo += 1) {
      const text = await ask(messages, signal, role?.model);
      const parsed = parseFiles(text);
      let problem = !parsed ? 'I could not find any "=== FILE: <path> ===" blocks.' : null;
      if (!problem) { try { await submit(scope, 'submit_result', { summary: parsed.summary.slice(0, 3900), files: parsed.files }); return; } catch (e) { problem = e.message; } }
      if (tryNo >= 2) throw new Error(`the local model's answer could not be handed in: ${problem}`);
      log(`pipeline ${job.id}: text worker retrying (${problem.slice(0, 120)})`);
      messages = [...messages, { role: 'assistant', content: text }, { role: 'user', content: `That answer was not accepted: ${problem}\nAnswer again in exactly the format asked for.` }];
    }
  }
  async function review({ job, role, task, scope, signal }) {
    if (task.checkChange) { // a changed check (adjust.mjs): does it still prove the step?
      const text = await ask([{ role: 'system', content: TEXT_SYSTEM }, { role: 'user', content: `${checkChangeText(task)}\n\nAnswer with one JSON object only: {"verdict":"pass"|"fail","defects":[{"severity":"blocker"|"major"|"minor","what":"..."}]}` }], signal, role?.model);
      const v = parseVerdict(text); if (!v) throw new Error('the local model\'s review was not a JSON verdict');
      return void await submit(scope, 'submit_review', { verdict: v.verdict, defects: v.defects.filter((d) => d && typeof d.what === 'string').map((d) => ({ severity: ['blocker', 'major', 'minor'].includes(d.severity) ? d.severity : 'major', what: String(d.what).slice(0, 1000) })) });
    }
    const what = task.step ? `Step: ${task.step.title}\nSpec:\n${task.step.spec}` : `Quick fix: ${task.request?.text}`;
    const text = await ask([{ role: 'system', content: TEXT_SYSTEM }, { role: 'user', content: `${what}\n\nThe author says: ${task.summary ?? ''}\n\nThe change:\n${task.patch || JSON.stringify(task.diff)}\n\nReview it against the spec. Answer with one JSON object only: {"verdict": "pass" | "fail", "defects": [{"severity": "blocker" | "major" | "minor", "what": "...", "file": "...", "line": 1}]}. Fail only for blocker or major defects.` }], signal, role?.model);
    const v = parseVerdict(text); if (!v) throw new Error('the local model\'s review was not a JSON verdict');
    await submit(scope, 'submit_review', { verdict: v.verdict, defects: v.defects.filter((d) => d && typeof d.what === 'string').map((d) => ({ severity: ['blocker', 'major', 'minor'].includes(d.severity) ? d.severity : 'major', what: String(d.what).slice(0, 1000), ...(typeof d.file === 'string' && d.file ? { file: d.file.slice(0, 300) } : {}), ...(Number.isInteger(d.line) && d.line > 0 ? { line: d.line } : {}) })) });
  }
  return {
    // One question, one answer (herdr-review.mjs). It waits its turn behind the other runs on the local model.
    answer({ system, prompt, signal = null, roleModel = 'strata:low', timeoutMs: ms = timeoutMs }) {
      const done = tail.then(() => within(signal, ms, 'the local model', (s) => ask([{ role: 'system', content: system }, { role: 'user', content: prompt }], s, roleModel)));
      tail = done.then(() => {}, () => {});
      return done;
    },
    run({ job, run, role, task, scope }) {
      const ac = new AbortController(), go = run.purpose === 'work' ? work : run.purpose === 'review' ? review : null;
      if (!go) return { done: Promise.resolve({ ok: false, error: `a text worker can't do a ${run.purpose} run; give that role an agent engine` }), cancel: () => {} };
      let timer = null;
      const done = (tail = tail.then(async () => {
        // The clock starts when this run's turn on the local model comes, not while it waits behind other runs.
        timer = setTimeout(() => ac.abort(new Error('timeout')), timeoutMs);
        try { await go({ job, run, role, task, scope, signal: ac.signal }); return { ok: true }; }
        catch (e) { return { ok: false, error: ac.signal.aborted ? `the local model did not finish within ${Math.round(timeoutMs / 60000)} minutes` : redact(e.message) }; }
        finally { clearTimeout(timer); }
      }));
      tail = done.then(() => {}, () => {});
      return { done, cancel: () => ac.abort(new Error('cancelled')) };
    },
  };
}

// Engines and the runner id each one has in runners.mjs.
export const RUNNER_ID = { claude: 'claude-code', codex: 'codex', opencode: 'opencode', qwen: 'qwen', agy: 'agy' };
export const ENGINE_USERS = ['claude', 'codex', 'opencode', 'qwen', 'agy', 'directlocal'];

// forRun(id, tokens) -> { factories, cleanup } (runners.mjs). Every engine's config gets this run's key; only one is used.
export function createAgentWorker({ forRun, allowedTools = ['mcp__shell'], log = () => {} }) {
  return {
    // One question, one answer, from a run of its own on a key that opens no gateway tools (herdr-review.mjs).
    async answer({ job, run, role, key, system, prompt, signal = null, timeoutMs = 5 * 60000 }) {
      const rid = RUNNER_ID[role.engine]; if (!rid) throw new Error(`no agent runner for the ${role.engine} engine`);
      const { factories, cleanup } = forRun(run, Object.fromEntries(ENGINE_USERS.map((u) => [u, key])));
      let h = null;
      const stop = () => { try { h?.cancel?.(); } catch {} };
      try {
        return await within(signal, timeoutMs, `the ${role.engine} engine`, async (s) => {
          const runner = factories[rid](); if (!runner) throw new Error(`the ${role.engine} engine is not available here`);
          h = runner.start({ prompt, systemPrompt: system, session: `pipeline-${run}`, workspace: 'pipeline', dataClass: 'normal', allowedTools, ...(role.model && role.model !== 'default' ? { model: role.model } : {}) });
          s.addEventListener('abort', stop, { once: true });
          const said = []; let error = null;
          for await (const ev of h.events) {
            if (ev?.type === 'message' && ev.data?.role === 'assistant' && ev.data?.text) said.push(ev.data.text);
            if (ev?.type === 'run.error') error = ev.data?.message ?? ev.data?.error ?? 'the engine reported an error';
          }
          if (error) throw new Error(String(error).slice(0, 500));
          if (!said.length) throw new Error(`the ${role.engine} engine gave no answer`);
          return said.join('\n');
        });
      } finally { try { cleanup(); } catch (e) { log(`pipeline ${job.id}: cleanup failed: ${e.message}`); } }
    },
    run({ job, run, role, key, task }) {
      const rid = RUNNER_ID[role.engine]; if (!rid) throw new Error(`no agent runner for the ${role.engine} engine`);
      const { factories, cleanup } = forRun(run.id, Object.fromEntries(ENGINE_USERS.map((u) => [u, key])));
      let h;
      try {
        const runner = factories[rid](); if (!runner) throw new Error(`the ${role.engine} engine is not available here`);
        const { system, prompt } = promptFor(run.purpose, { job, task, role });
        h = runner.start({ prompt, systemPrompt: system, session: `pipeline-${job.id}`, workspace: 'pipeline', dataClass: job.local ? 'student' : 'normal', allowedTools, ...(role.model && role.model !== 'default' ? { model: role.model } : {}) });
      } catch (e) { cleanup(); throw e; }
      const done = (async () => {
        let error = null;
        try { for await (const ev of h.events) if (ev?.type === 'run.error') error = ev.data?.message ?? ev.data?.error ?? 'the engine reported an error'; }
        catch (e) { error = e.message; }
        finally { try { cleanup(); } catch (e) { log(`pipeline ${job.id}: cleanup failed: ${e.message}`); } }
        return error ? { ok: false, error: String(error).slice(0, 500) } : { ok: true };
      })();
      return { done, cancel: () => { try { h.cancel?.(); } catch {} } };
    },
  };
}
