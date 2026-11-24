import { spawn } from 'node:child_process';
import { stopChild } from './stop.mjs';
import { errorData } from './diagnostics.mjs';
import { checkPolicy, makeEmitter, EventQueue, withInstructions, modelArgs, keepPlain, exitMessage } from './types.mjs';

const trunc = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
// OpenCode names MCP tools `<server>_<tool>`; normalize to the `mcp__server__tool` shape the other runners use.
const SERVERS = ['lab-memory-propose', 'novel-engine', 'homeassistant', 'nextcloud', 'registry', 'board', 'shell', 'qmd'];
export function toolName(raw) {
  for (const s of SERVERS) if (raw.startsWith(`${s}_`)) return `mcp__${s}__${raw.slice(s.length + 1)}`;
  return raw;
}

// Pure translator: one `opencode run --format json` line -> contract events. Text parts arrive whole (no deltas).
// step_finish emits nothing itself; it records the latest step's token total in state.tokens. Each step re-sends the
// whole conversation, so the LAST step's total (input + output + cache read) is the current context size, not a sum.
export function translate(msg, emit, state = { started: false }) {
  const out = [];
  const p = msg.part ?? {};
  if (!state.started && msg.sessionID) { state.started = true; out.push(emit('run.started', { runner: 'opencode', ...(state.model ? { model: state.model } : {}), thread: msg.sessionID })); }
  switch (msg.type) {
    case 'text': if (p.text?.trim()) out.push(emit('message', { role: 'assistant', text: p.text })); break;
    case 'tool_use': {
      const tool = toolName(String(p.tool ?? 'unknown'));
      out.push(emit('tool.call', { tool, phase: 'start' }));
      out.push(emit('tool.result', { tool, ok: p.state?.status === 'completed' }));
      break;
    }
    case 'reasoning': if (p.text) out.push(emit('thought.summary', { summary: trunc(p.text, 6000) })); break;
    case 'step_finish': {
      const t = p.tokens;
      const total = Number.isFinite(t?.total) ? t.total : (t ? (t.input ?? 0) + (t.output ?? 0) + (t.cache?.read ?? 0) : NaN);
      if (Number.isFinite(total) && total > 0) state.tokens = total;
      break;
    }
    case 'error': out.push(emit('run.error', errorData(String(msg.error?.data?.message ?? msg.error?.message ?? msg.error?.name ?? 'opencode error'), { source: 'provider', error: msg.error ?? {} }))); break;
  }
  return out;
}

// OpenCode run is one-shot like Codex (no mid-run steer). Class follows the MODEL: only the local provider is local.
// start({ model }) overrides the constructor's model for one run (the role table); that run's class follows the model it actually uses.
export const klassOfModel = (model) => (String(model).startsWith('local/') ? 'local' : 'cloud');
export class OpenCodeRunner {
  id = 'opencode';
  supportsSteer = false;
  constructor({ bin = 'opencode', model = 'local/deep', extraArgs = [], launch = null, env = null } = {}) {
    this.bin = bin; this.model = model; this.extraArgs = extraArgs; this.launch = launch; this.env = env;
    this.klass = klassOfModel(model);
  }

  start({ prompt, cwd = process.cwd(), session, workspace, dataClass = 'normal', systemPrompt, resume, model, spawnImpl = spawn }) {
    const chosen = model || this.model, klass = klassOfModel(chosen); // a blank model is the runner's own default
    checkPolicy({ id: this.id, klass }, { dataClass });
    const emit = makeEmitter({ runnerId: this.id, klass, session, workspace, dataClass });
    const args = ['run', '--format', 'json', '--dir', cwd, ...modelArgs('-m', chosen), ...(resume ? ['-s', resume] : []), ...this.extraArgs, resume ? prompt : withInstructions(systemPrompt, prompt)];
    const L = this.launch ? this.launch(this.bin, args) : { bin: this.bin, args };
    const child = spawnImpl(L.bin, L.args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], ...((L.env ?? this.env) ? { env: L.env ?? this.env } : {}) });
    const q = new EventQueue(); const state = { started: false, model: chosen, tokens: null };
    // The model can spend minutes reading a big prompt (every request carries the tool list, and any attached files) before OpenCode prints its first line. Say "working" now,
    // not then, or the chat looks dead until Neon's silence limit stops the run. The real start, which carries the session id the manager keeps for resuming, follows.
    q.push(emit('run.started', { runner: 'opencode', ...(chosen ? { model: chosen } : {}) }));
    let buf = '', finished = false, cancelled = false, stderr = '', sawError = false; const plain = []; // plain: the last non-JSON stdout lines, for the error text (audit F19: a startup error such as an unknown model is printed as plain text)
    const finish = (ev) => { if (!finished) { finished = true; if (ev) q.push(ev); q.end(); } };
    child.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { keepPlain(plain, line); continue; }
        for (const ev of translate(msg, emit, state)) { if (ev.type === 'run.error') sawError = true; q.push(ev); }
      }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => finish(emit('run.error', { message: `cannot start ${this.bin}: ${e.message}` })));
    child.on('close', (code, signal) => {
      if (buf.trim()) keepPlain(plain, buf); // a last line with no newline
      if (cancelled) finish(emit('run.finished', { reason: 'cancelled' }));
      else if (code) finish(sawError ? undefined : emit('run.error', errorData(exitMessage(code, stderr, plain), { source: 'runner', exitCode: code })));
      else if (code === null && !sawError) finish(emit('run.error', errorData(exitMessage(null, stderr, plain, { signal }), { source: 'runner' }))); // killed by a signal we did not send: not a finished answer
      // usage.contextTokens is what the chat manager's context budget reads (manager.mjs), same field the Claude runner fills.
      else finish(sawError ? undefined : emit('run.finished', { reason: 'done', ...(state.tokens ? { tokens: state.tokens, usage: { contextTokens: state.tokens } } : {}) }));
    });
    return {
      id: `${this.id}-${Date.now().toString(36)}`, events: q,
      steer: () => { throw new Error('opencode runner cannot be steered mid-run; cancel and restart with resume'); },
      cancel: () => { cancelled = true; stopChild(child, { onForced: () => finish(emit('run.finished', { reason: 'cancelled' })) }); },
    };
  }
}
