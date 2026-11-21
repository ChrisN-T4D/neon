// Runner interface (thin, ACP-shaped): start -> handle { events, steer, cancel, id }.
// A runner turns one agent CLI/model into a stream of contract v1 events (see ../../contract/events.schema.json).
//
//   const runner = new SomeRunner(opts)                      runner.id, runner.klass ('cloud' | 'local')
//   const run = runner.start({ prompt, cwd, session, workspace, dataClass, allowedTools, systemPrompt, resume })
//   for await (const ev of run.events) ...                   contract events, ends after run.finished / run.error
//   run.steer('text')                                        add a user message mid-run
//   run.cancel()                                             stop the run; emits run.finished {reason:'cancelled'}
//
// Policy lives here, not in each runner: a cloud-class runner is refused for dataClass 'student'.
import { redact } from '../../policy/policy.mjs';
export class PolicyError extends Error {}

export function checkPolicy(runner, { dataClass = 'normal' }) {
  if (dataClass === 'student' && runner.klass !== 'local') {
    throw new PolicyError(`runner '${runner.id}' is ${runner.klass} class and may not handle student data`);
  }
}

// Model names. A model is chosen per role (chat/engine-roles.mjs) and handed to the CLI as `--model <name>` / `-m <name>`, so the rule is strict:
// it must start with a letter or digit (never "-", which a CLI would read as another flag), carry no spaces or shell characters, and stay short.
// "provider/model" (local/deep), aliases (opus), full ids (claude-opus-4-1, gpt-5-codex) and a context suffix (opus[1m]) all pass.
// Blank is not a model name: it means "no flag, the CLI uses its own default" (see modelOk).
// NOTE: the Board has no model-name rule to match. Its card form's Model field takes free text; ai-agent-board
// (packages/client/src/lib/agent-config.ts) only holds AGENT_MODELS, per-agent suggestion lists. This regex is the shell's own rule.
// Runners spawn with an argv array (no shell), so the character set is defence in depth; the leading-dash ban is what stops flag injection.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+[\]-]{0,99}$/;
export const isValidModelName = (name) => typeof name === 'string' && MODEL_NAME.test(name);
export const modelOk = (model) => model == null || model === '' || isValidModelName(model);
// The --model/-m arguments for a chosen model: none for a blank one. An invalid name is refused before anything is spawned.
export function modelArgs(flag, model) {
  const m = typeof model === 'string' ? model.trim() : model;
  if (m == null || m === '') return [];
  if (!isValidModelName(m)) throw new Error(`invalid model name '${String(m).slice(0, 60)}': use letters, digits and . _ : / @ + - only`);
  return [flag, m];
}

export function makeEmitter({ runnerId, klass, session, workspace, dataClass = 'normal' }) {
  let n = 0;
  const actor = { kind: 'agent', id: runnerId, class: klass };
  return (type, data = {}, extra = {}) => ({
    v: 1, id: `${runnerId}-${Date.now().toString(36)}-${++n}`, at: new Date().toISOString(),
    ...(session ? { session } : {}), ...(workspace ? { workspace } : {}), ...extra,
    type, actor, dataClass, data,
  });
}

// What a CLI said just before it failed (audit F19). A CLI often prints its real startup error as a plain line on stdout (or on stderr) and then exits 1; the runners
// parse stdout as JSON lines and used to drop every line that was not JSON, so the report was "exit 1: " with nothing after it. `keepPlain` keeps the last few such lines
// (cut to a sane length), and `exitMessage` puts the tail of stdout-plain and stderr into the run.error text. The text is redacted like any tool output and cut to the
// 300 characters errorData keeps, from the END (the last lines are the ones that say why).
export function keepPlain(lines, line, max = 20) {
  const t = String(line ?? '').trim(); if (!t) return;
  lines.push(t.length > 400 ? `${t.slice(0, 399)}…` : t); if (lines.length > max) lines.shift();
}
export function exitMessage(code, stderr, plain = [], { signal = null, max = 300 } = {}) {
  const lastLines = (s, n) => String(s ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(-n);
  const head = code != null ? `exit ${code}` : `stopped by ${signal ?? 'a signal'}`;
  const detail = redact([...plain.slice(-4), ...lastLines(stderr, 6)].join(' | '));
  if (!detail) return `${head}: the program printed nothing before it stopped`;
  const room = max - head.length - 3;
  return `${head}: ${detail.length > room ? `…${detail.slice(-(room - 1))}` : detail}`;
}

// Tiny async queue so a runner can push events from process callbacks and consumers can `for await` them.
export class EventQueue {
  #buf = []; #wait = null; #done = false;
  push(ev) { this.#buf.push(ev); this.#wait?.(); }
  end() { this.#done = true; this.#wait?.(); }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      if (this.#buf.length) { yield this.#buf.shift(); continue; }
      if (this.#done) return;
      await new Promise((r) => (this.#wait = r)); this.#wait = null;
    }
  }
}

// Codex and OpenCode have no system-prompt flag: the instructions travel in front of the message (only on a fresh session;
// a resumed session keeps what it was given).
export function withInstructions(systemPrompt, prompt) {
  return systemPrompt ? `[Instructions for this conversation]\n${systemPrompt}\n\n[The user's message]\n${prompt}` : prompt;
}
