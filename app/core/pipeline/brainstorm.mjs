// The brainstorm lane in the main chat (docs/NEON-PIPELINE-PLAN.md, "Lanes: brainstorm"). `/brainstorm <topic>` starts a
// thread; from then on every main-chat message goes to the thinker (Codex by default; Strata once the thread touches student
// data) on a read-only key, until the thread ends (/chat) or becomes a build. What happens is decided in code, not by the model:
//   - "build it", "let's do it" (or /build): the thinker writes the brief (submit_brief) and Neon shows the Build card.
//     Nothing is built without the tap. A phrase only counts when the decider (Strata) agrees it means "build it now".
//   - "ask Claude", "what does Gemini think": that one question goes to that model alone, on its own read-only key.
//   - /panel [question]: every panel member answers at once; each answer posts under its model's name.
//   - /save: the thinker writes up what was settled, and Neon proposes it as a vault note (Settings > Memory reviews it).
// Each turn is a fresh engine run, so the conversation so far is kept per thread (brainstorm.jsonl) and sent with each turn.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { ENGINES, ENGINE_MODELS } from './config.mjs';
import { SUBMIT_TOOLS } from './contracts.mjs';
import { ENGINE_USERS, RUNNER_ID } from './workers.mjs';
import { makeEmitter } from '../engines/runners/types.mjs';

const MODEL_NAME = { strata: 'Strata (fast)', 'strata:low': 'Strata (low)', 'strata:medium': 'Strata (medium)', 'strata:high': 'Strata (high)', 'local/strata': 'Strata', 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-fable-5-2': 'Fable 5.2', 'claude-haiku-5-5': 'Haiku 5.5' };
const ENGINE_NAME = { local: 'Strata', opencode: 'OpenCode', claude: 'Claude', codex: 'Codex', qwen: 'Qwen', agy: 'Gemini' };
export const modelLabel = (engine, model) => (engine === 'local' || model === 'local/strata' ? 'Strata' : `${ENGINE_NAME[engine] ?? engine}${model && model !== 'default' ? ` ${MODEL_NAME[model] ?? model}` : ''}`);
// Words that might mean "build it" or name a model. Only then is the decider asked (it costs the local model a turn).
export const BUILD_HINT = /\b(build (it|this|that)|let'?s (do|build|make|ship) (it|this|that)|go ahead|make (it|that) (happen|so)|start building|do it)\b/i;
export const CONSULT_HINT = /\b(claude|opus|sonnet|fable|gemini|gpt|chatgpt|codex|strata|local model)\b/i;
const CONSULT_ENGINE = { claude: 'claude', codex: 'codex', gemini: 'agy', strata: 'local' };
const IN_THREAD = /^\/(chat|end|build|panel|save)\b\s*([\s\S]*)$/i;

const THINK_SYSTEM = `You are the thinker in Neon's brainstorm lane. Think the idea through with the user: options, trade-offs, risks, what you'd pick and why, and the questions that decide it. Be concrete and brief, and lead with what matters most.
You can read to ground what you say (read_file and list_dir on the user's machines, the vault, the web), but you can't change files or run commands, and you never start building. When the user wants to build, Neon asks them first and hands what you settled to the builders.`;
const PANEL_SYSTEM = `You are one voice on a panel of AI models that Neon's user asked for a view during a brainstorm. Give your own view of the question in a few short paragraphs: what you'd do, why, and what could go wrong. You can read (files, the vault, the web) but not change anything.`;
const BRIEF_ASK = 'The user wants to build this now. Call submit_brief with: goal (one or two sentences), decided (what the two of you settled), open (questions still open), and suggest ("fix" if it is one small change to at most three files in one repository, otherwise "job"). Then answer with one short line. Neon shows the brief to the user before anything is built.';
const BRIEF_ASK_TEXT = 'The user wants to build this now. Answer with only one JSON object: {"goal": "one or two sentences", "decided": ["what was settled"], "open": ["questions still open"], "suggest": "fix" or "job"}. "fix" means one small change to at most three files in one repository.';
const SAVE_ASK = 'Write a note for the user\'s vault of what this brainstorm settled. First line: a title under 80 characters. Then, in Markdown: the goal, the decisions and why, and the questions still open. No preamble.';

const err = (status, message) => Object.assign(new Error(message), { status });
const short = (id) => String(id).replace(/^job-/, '');

export function createBrainstorm({ control, store, publish, cards = null, forRun, allowedTools = ['mcp__shell'], llm = () => null, decide = null, propose = null, dir, fetchImpl = fetch, turnMs = 15 * 60000, now = () => Date.now(), log = () => {} }) {
  let busy = null; // { job, cancel } while a turn, the panel or a save is going
  const iso = () => new Date(now()).toISOString(), newId = (p) => `${p}-${now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const ev = (type, data, { actor = { kind: 'system', id: 'pipeline' }, dataClass = 'normal' } = {}) => ({ v: 1, id: newId('bs'), at: iso(), workspace: 'chat', type, actor, dataClass, data });
  const cls = (job) => (job?.local ? 'student' : 'normal');
  const say = (job, text) => publish('main', ev('message', { role: 'assistant', text }, { dataClass: cls(job) }));
  const cfgOf = (job) => store.at?.(job.pipelineVersion) ?? store.get().config;

  // ---- the conversation so far, kept per thread
  const file = (id) => `${dir}/${id}/brainstorm.jsonl`;
  const turns = (id) => (existsSync(file(id)) ? readFileSync(file(id), 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
  const add = (id, who, text) => { mkdirSync(`${dir}/${id}`, { recursive: true }); appendFileSync(file(id), `${JSON.stringify({ at: iso(), who, text: String(text).slice(0, 20000) })}\n`, { mode: 0o600 }); };
  // The opening message always, then as many of the latest turns as fit.
  function transcript(id, max = 30000) {
    const all = turns(id); if (!all.length) return '';
    const line = (t) => `${t.who}: ${t.text}`, first = line(all[0]), rest = [];
    let size = first.length;
    for (let i = all.length - 1; i > 0; i -= 1) { const l = line(all[i]); if (size + l.length > max) { rest.unshift('[earlier turns left out]'); break; } rest.unshift(l); size += l.length; }
    return [first, ...rest].join('\n\n');
  }
  const prompt = (id, ask) => { const t = transcript(id); return `${t ? `[The brainstorm so far]\n${t}\n\n` : ''}${ask}`; };

  // ---- which thread is open
  const active = () => control.list().filter((j) => j.lane === 'brainstorm' && ['thinking', 'awaiting_build_card'].includes(j.state)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
  const thinkerLabel = (job) => { const r = cfgOf(job).roles.thinker; return job.local && ENGINES[r.engine]?.cls !== 'local' ? 'Strata' : modelLabel(r.engine, r.model); };
  const memberModel = (job, engine) => { const m = (cfgOf(job).panel ?? []).find((x) => x.startsWith(`${engine}:`)); return m ? m.slice(engine.length + 1) : ENGINE_MODELS[engine]?.[0] ?? 'default'; };

  // ---- running models
  async function askLocal(messages, maxTokens = 3000) {
    const c = llm(); if (!c?.baseUrl || !c?.model) throw new Error('no local model is set up (Settings > Engines)');
    const r = await fetchImpl(`${c.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(turnMs),
      headers: { 'content-type': 'application/json', ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) },
      body: JSON.stringify({ model: c.model, messages, max_tokens: maxTokens, temperature: 0.6, stream: false, chat_template_kwargs: { enable_thinking: false } }) });
    if (!r.ok) throw new Error(`the local model answered HTTP ${r.status}`);
    const text = (await r.json())?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('the local model returned an empty answer');
    return text.trim();
  }
  // An agent engine on a pipeline key. stream: its events show in the chat like any reply (working, tools, the answer).
  async function agentRun(job, { run, key, engine, model, system, text, stream, role }) {
    const rid = RUNNER_ID[engine]; if (!rid) throw new Error(`${modelLabel(engine, model)} can't run here`);
    const { factories, cleanup } = forRun(run, Object.fromEntries(ENGINE_USERS.map((u) => [u, key])), { tools: SUBMIT_TOOLS });
    let h;
    try {
      const runner = factories[rid](); if (!runner) throw new Error(`${ENGINE_NAME[engine] ?? engine} isn't available here`);
      h = runner.start({ prompt: text, systemPrompt: system, session: `brainstorm-${job.id}`, workspace: 'chat', dataClass: cls(job), allowedTools, ...(model && model !== 'default' ? { model } : {}) });
    } catch (e) { cleanup(); throw e; }
    if (busy) busy.cancel = () => { try { h.cancel?.(); } catch {} };
    const said = []; let error = null, ended = false;
    const timer = setTimeout(() => { error ??= `no answer within ${Math.round(turnMs / 60000)} minutes`; try { h.cancel?.(); } catch {} }, turnMs);
    try {
      for await (let e of h.events) {
        if (e.type === 'message' && e.data?.role === 'assistant' && e.data?.text) said.push(e.data.text);
        if (e.type === 'run.error') error = e.data?.message ?? 'the engine reported an error';
        if (e.type === 'run.finished' || e.type === 'run.error') ended = true;
        if (!stream) continue;
        const { session: _s, ...rest } = e; e = rest; // shown in the main chat, whatever the engine's own session was
        if (e.type === 'run.started') e = { ...e, data: { ...e.data, role, engine, ...(model && model !== 'default' ? { model } : {}), class: ENGINES[engine].cls } };
        publish('main', e);
      }
    } catch (x) { error ??= x.message; }
    finally { clearTimeout(timer); try { cleanup(); } catch (x) { log(`brainstorm ${job.id}: cleanup failed: ${x.message}`); } }
    if (stream && !ended) publish('main', ev('run.error', { message: `${role} stopped without an answer${error ? ` (${error})` : ''}.` }, { dataClass: cls(job) }));
    return { text: said.join('\n\n').trim(), error };
  }
  // The local model, shown in the chat the same way (it has no tools, so there's nothing to show but the answer).
  async function localRun(job, { system, text, stream, role, maxTokens }) {
    const emit = makeEmitter({ runnerId: 'direct-local', klass: 'local', workspace: 'chat', dataClass: cls(job) });
    if (stream) publish('main', emit('run.started', { runner: 'direct-local', role, engine: 'local', model: 'strata', class: 'local' }));
    try {
      const answer = await askLocal([{ role: 'system', content: system }, { role: 'user', content: text }], maxTokens);
      if (stream) { publish('main', emit('message', { role: 'assistant', text: answer })); publish('main', emit('run.finished', { reason: 'done' })); }
      return { text: answer, error: null };
    } catch (e) { if (stream) publish('main', emit('run.error', { message: `${role}: ${e.message}` })); return { text: '', error: e.message }; }
  }

  // ---- what a thread can do
  // One thinker turn. brief: the user wants to build, so the thinker hands in the brief (submit_brief) instead of chatting.
  // The prompt is built from the turns before this one; then the user's words are kept.
  async function think(id, said, { brief = false, show = true, ask = null } = {}) {
    const t = control.thinkTurn(id), job = control.get(id), role = 'Thinker'; // whichever role stands in (a local one for student data), it's the thinker here
    const base = prompt(id, ask ?? `[The user now says]\n${said}`), text = brief ? `${base}\n\n[Neon]\n${BRIEF_ASK}` : base;
    if (said && !ask) add(id, 'You', said);
    let r;
    try {
      if (ENGINES[t.role.engine]?.kind === 'text') {
        r = await localRun(job, { system: THINK_SYSTEM, text: brief ? `${base}\n\n${BRIEF_ASK_TEXT}` : text, stream: show && !brief, role, maxTokens: brief ? 1500 : 3000 });
        if (brief && r.text) { // a text model can't call tools: Neon hands its JSON in on its behalf
          const m = r.text.match(/\{[\s\S]*\}/); let v = null; try { v = m && JSON.parse(m[0]); } catch {}
          const scope = control.mcp.keys.resolve(t.key)?.pipeline;
          if (v && scope) { try { await control.mcp.submit(scope, 'submit_brief', v); } catch (e) { r.error = e.message; } }
        }
      } else r = await agentRun(job, { run: t.run, key: t.key, engine: t.role.engine, model: t.role.model, system: THINK_SYSTEM, text, stream: show, role });
    } finally { await control.thinkEnded(id, t.run); }
    if (r.text && show) add(id, role, r.text);
    return { ...r, role };
  }
  // One read-only answer from a model other than the thinker (a panel member, or a model the user named).
  async function askMember(job, engine, model, text, system) {
    const role = modelLabel(engine, model);
    if (ENGINES[engine]?.kind === 'text') return localRun(job, { system, text, stream: false, role });
    const { run, key } = control.consultKey(job.id, engine);
    try { return await agentRun(job, { run, key, engine, model, system, text, stream: false, role }); } finally { control.revokeRun(run); }
  }
  const postAnswer = (job, label, why, r) => {
    if (r.text) { say(job, `**${label}** (${why}):\n\n${r.text}`); add(job.id, `${label} (${why})`, r.text); }
    else say(job, `${label} couldn't answer${r.error ? `: ${r.error}` : '.'}`);
  };
  async function consult(id, engine, question) {
    const job = control.get(id), model = memberModel(job, engine), label = modelLabel(engine, model);
    if (job.local && ENGINES[engine]?.cls !== 'local') return say(job, `This brainstorm touches student data, so I didn't send that to ${label}: only local models see this thread.`);
    const text = prompt(id, `[The user asks]\n${question}`); add(id, 'You', question);
    say(job, `Asking ${label}, as you asked…`);
    postAnswer(job, label, 'you asked', await askMember(job, engine, model, text, PANEL_SYSTEM).catch((e) => ({ text: '', error: e.message })));
  }
  async function panel(id, question) { // question: what was typed after /panel; without one, the user's last message
    const job = control.get(id), members = cfgOf(job).panel ?? [];
    const q = question || [...turns(id)].reverse().find((t) => t.who === 'You')?.text;
    if (!members.length) return say(job, 'The panel is empty. Add members in Settings > Pipeline (the Panel box).');
    if (!q) return say(job, 'Ask the panel what? Send /panel <question>.');
    const go = members.map((m) => { const i = m.indexOf(':'); return { engine: m.slice(0, i), model: m.slice(i + 1) }; });
    const skipped = go.filter((m) => job.local && ENGINES[m.engine]?.cls !== 'local'), asked = go.filter((m) => !skipped.includes(m));
    say(job, `Asking the panel: ${asked.map((m) => modelLabel(m.engine, m.model)).join(', ') || 'nobody'}…${skipped.length ? ` (Not ${skipped.map((m) => modelLabel(m.engine, m.model)).join(', ')}: this thread touches student data.)` : ''}`);
    const text = prompt(id, `[The user asks the panel]\n${q}`); if (question) add(id, 'You', `(to the panel) ${question}`);
    const answers = await Promise.all(asked.map((m) => askMember(job, m.engine, m.model, text, PANEL_SYSTEM).catch((e) => ({ text: '', error: e.message }))));
    asked.forEach((m, i) => postAnswer(job, modelLabel(m.engine, m.model), 'panel', answers[i]));
  }
  async function build(id, said) {
    const job = control.get(id);
    say(job, 'Writing up what you settled. Nothing gets built until you pick on the card.');
    const r = await think(id, said, { brief: true });
    if (control.get(id)?.state === 'thinking') say(job, `${r.role} didn't hand in the write-up${r.error ? ` (${r.error})` : ''}, so nothing is set up to build. Send /build to try again.`);
  }
  async function save(id) {
    const job = control.get(id);
    if (job.local) return say(job, 'This brainstorm touches student data, so it can\'t go to the vault.');
    if (!propose) return say(job, 'Saving ideas needs the Memory add-on (Settings > Add-ons).');
    if (!turns(id).some((t) => t.who !== 'You')) return say(job, 'There\'s nothing to save yet.');
    const r = await think(id, '', { show: false, ask: SAVE_ASK });
    if (!r.text) return say(job, `${r.role} couldn't write the note${r.error ? `: ${r.error}` : '.'}`);
    const [head, ...body] = r.text.split('\n'), title = head.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim().slice(0, 120) || `Brainstorm ${short(id)}`;
    try { await propose({ scope: 'global', title, body: body.join('\n').trim().slice(0, 7500) || r.text.slice(0, 7500), agent: 'neon-brainstorm', kind: 'decision' }); say(job, `Proposed "${title}" for your vault. Review it in Settings > Memory.`); }
    catch (e) { say(job, `The note didn't go through: ${e.message}`); }
  }
  // An ordinary message: the thinker answers it, unless the decider says it means "build it" or names another model.
  async function route(id, said) {
    if (decide && (BUILD_HINT.test(said) || CONSULT_HINT.test(said))) {
      const d = await Promise.resolve(decide(said)).catch(() => null);
      if (d?.ok && d.decision.build) return build(id, said);
      const engine = d?.ok ? CONSULT_ENGINE[d.decision.consult] : null, job = control.get(id);
      if (engine && engine !== cfgOf(job).roles.thinker.engine) return consult(id, engine, said);
    }
    return think(id, said);
  }
  // Runs one piece of work in the background; the chat shows its progress. One at a time per thread.
  function work(job, fn) {
    busy = { job: job.id, cancel: () => {} };
    Promise.resolve().then(fn).catch((e) => { log(`brainstorm ${job.id}: ${e.message}`); say(job, `The brainstorm hit a problem: ${e.message}`); }).finally(() => { busy = null; });
  }
  const showUser = (job, text, user) => publish('main', ev('message', { role: 'user', text }, { actor: { kind: 'user', id: user }, dataClass: cls(job) }));

  return {
    active: () => active()?.id ?? null,
    isBusy: () => !!busy,
    // The in-thread commands; any other /command goes to the chat as usual.
    handles: (text) => IN_THREAD.test(String(text ?? '').trim()),
    // /student in the chat while a thread is open: the thread goes local-only too.
    markLocal: async () => { const a = active(); if (a && !a.local) { await control.markLocal(a.id); say(control.get(a.id), 'This brainstorm now stays on local models (student data).'); } },
    // `/brainstorm <topic>`. local: the chat is on a private or local engine, so the thread starts local-only.
    // echo: false when the message is already in the chat (live intake handed it over).
    async start(topic, user = 'owner', { local = false, echo = true } = {}) {
      const t = String(topic ?? '').trim();
      if (!t) throw err(400, 'Say what to think about: /brainstorm <topic>');
      if (busy) throw err(409, 'The brainstorm is still answering. Send again when it has finished, or press Stop.');
      const old = active(); if (old) await control.endBrainstorm(old.id, 'Brainstorm ended: you started a new one.');
      const id = await control.start({ lane: 'brainstorm', request: { text: t, from: user }, local });
      const job = control.get(id), members = (cfgOf(job).panel ?? []).map((m) => { const i = m.indexOf(':'); return modelLabel(m.slice(0, i), m.slice(i + 1)); });
      if (echo) showUser(job, `/brainstorm ${t}`, user);
      say(job, `Brainstorming with ${thinkerLabel(job)}${job.local ? ' (local only: this touches student data)' : ''}. Everything you send goes to it until you end the thread with /chat. It can read your repos, the vault and the web, but it won't change anything.\n\n`
        + `- Say "build it" (or /build) when you're ready, and you'll get a card to start the build.\n- /panel asks the panel${members.length ? ` (${members.join(', ')})` : ''}; name a model ("what does Claude think?") to ask just that one.\n- /save proposes what you settled as a vault note.`);
      work(job, () => think(id, t));
      return id;
    },
    // A main-chat message while a thread is open.
    async message(text, user = 'owner', { local = false, attachments = [] } = {}) {
      const open = active(); if (!open) throw err(404, 'No brainstorm is open.');
      const t = String(text ?? '').trim(); if (!t) throw err(400, 'Say something to the thinker.');
      if (attachments?.length) throw err(400, 'Files can\'t go into a brainstorm yet. End it with /chat to share one in the chat.');
      if (busy) throw err(409, 'The brainstorm is still answering. Send again when it has finished, or press Stop.');
      const id = open.id;
      if (local && !open.local) await control.markLocal(id);
      let job = control.get(id);
      showUser(job, t, user);
      const [, cmd, rest] = IN_THREAD.exec(t) ?? [];
      if (cmd && ['chat', 'end'].includes(cmd.toLowerCase())) { await control.endBrainstorm(id, 'Brainstorm ended.'); say(job, `Brainstorm ${short(id)} ended. Your messages go to the chat again.`); return { ok: true, handled: 'brainstorm', job: id }; }
      if (job.state === 'awaiting_build_card' && job.card) { // typing instead of tapping means "keep brainstorming"
        const card = job.card.id; await control.answer(id, card, 'keep'); cards?.answered?.(card, 'keep', user); job = control.get(id);
      }
      const c = cmd?.toLowerCase(), arg = String(rest ?? '').trim();
      work(job, () => (c === 'build' ? build(id, arg || 'Build it.')
        : c === 'panel' ? panel(id, arg)
          : c === 'save' ? save(id)
            : route(id, t)));
      return { ok: true, handled: 'brainstorm', job: id };
    },
    // The chat's Stop button: stops the turn that's going, if there is one.
    cancel() { if (!busy) return false; try { busy.cancel(); } catch {} return true; },
  };
}
