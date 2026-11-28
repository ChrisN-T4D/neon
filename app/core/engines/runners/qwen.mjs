import { spawn } from 'node:child_process';
import { stopChild } from './stop.mjs';
import { errorData } from './diagnostics.mjs';
import { checkPolicy, makeEmitter, EventQueue, modelArgs, keepPlain, exitMessage } from './types.mjs';

const trunc = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Qwen Code is a Gemini-CLI fork, so it names an MCP tool `<server>__<tool>`. The other runners (and the chat's tool chips) use
// `mcp__<server>__<tool>`, so normalize here rather than teaching every caller a second convention.
export function toolName(raw) {
  const s = String(raw ?? 'unknown');
  const m = /^([A-Za-z0-9._-]+?)__(.+)$/.exec(s); // lazy: the FIRST `__` splits server from tool
  return m ? `mcp__${m[1]}__${m[2]}` : s;
}

const textOf = (content) => (Array.isArray(content) ? content.filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('') : '');

// Pure translator: one `qwen -p --output-format stream-json` line -> contract events. Kept pure and exported so the mapping can be
// tested against recorded lines without a model, the same way codex.mjs and opencode.mjs are.
//   {type:'system',subtype:'session_start',session_id,model}          -> run.started
//   {type:'assistant',message:{model,content:[{type:'text'|'tool_use'}],usage}} -> message / tool.call
//   {type:'user',message:{content:[{type:'tool_result'}]}}            -> tool.result
//   {type:'result',subtype:'success'|...,is_error,result,error,usage}  -> run.finished | run.error
export function translate(msg, emit, state = { started: false }) {
  const out = [];
  const content = msg?.message?.content;
  switch (msg?.type) {
    case 'system':
      if (!state.started) {
        state.started = true;
        const model = msg.model ?? state.model;
        out.push(emit('run.started', { runner: 'qwen', ...(model ? { model } : {}), ...(msg.session_id ? { thread: msg.session_id } : {}) }));
      }
      break;
    case 'assistant': {
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c?.type === 'text' && c.text?.trim()) out.push(emit('message', { role: 'assistant', text: c.text }));
          else if (c?.type === 'tool_use') out.push(emit('tool.call', { tool: toolName(c.name), phase: 'start', summary: trunc(JSON.stringify(c.input ?? {})) }));
          else if (c?.type === 'thinking' && c.thinking) out.push(emit('thought.summary', { summary: trunc(String(c.thinking), 6000) }));
        }
      } else if (typeof content === 'string' && content.trim()) out.push(emit('message', { role: 'assistant', text: content }));
      const usage = msg.message?.usage;
      if (usage) {
        // Each assistant message re-sends the conversation, so the LAST total is the current context size, not a sum (same rule as opencode.mjs).
        const total = (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
        if (total > 0) state.tokens = total;
      }
      break;
    }
    case 'user': {
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c?.type === 'tool_result') out.push(emit('tool.result', { tool: toolName(c.tool_use_id ?? c.name), ok: !c.is_error }));
        }
      }
      break;
    }
    case 'result': {
      const failed = msg.is_error === true || (msg.subtype != null && msg.subtype !== 'success');
      if (failed) out.push(emit('run.error', errorData(String(msg.error ?? msg.result ?? 'qwen error'), { source: 'provider', error: msg })));
      else out.push(emit('run.finished', { reason: 'done', ...(state.tokens ? { tokens: state.tokens, usage: { contextTokens: state.tokens } } : {}) }));
      break;
    }
    default:
      break;
  }
  return out;
}

// Qwen Code is one-shot like Codex and OpenCode (`-p` prints and exits), so there is no mid-run steer.
// Class follows the MODEL, exactly like OpenCode: only the `local` provider is private. A model named `local/<id>` is served by
// whatever the settings file points that provider at, which is how the strata endpoint (http://strata-mi50:8085/v1) is reached.
export const klassOfModel = (model) => (String(model).startsWith('local/') ? 'local' : 'cloud');

export class QwenRunner {
  id = 'qwen';
  supportsSteer = false;
  constructor({ bin = 'qwen', model = 'local/deep', extraArgs = [], launch = null, env = null } = {}) {
    this.bin = bin; this.model = model; this.extraArgs = extraArgs; this.launch = launch; this.env = env;
    this.klass = klassOfModel(model);
  }

  start({ prompt, cwd = process.cwd(), session, workspace, dataClass = 'normal', systemPrompt, resume, model, spawnImpl = spawn }) {
    const chosen = model || this.model, klass = klassOfModel(chosen);
    checkPolicy({ id: this.id, klass }, { dataClass });
    const emit = makeEmitter({ runnerId: this.id, klass, session, workspace, dataClass });
    // The prompt travels on stdin (qwen reads it when no -p value is given) so a long conversation brief cannot hit the argv limit;
    // the instructions travel as --append-system-prompt, which Qwen supports natively (unlike Codex/OpenCode, which need them in the message).
    const args = ['--output-format', 'stream-json', ...modelArgs('-m', chosen),
      ...(systemPrompt ? ['--append-system-prompt', systemPrompt] : []),
      ...(resume ? ['--resume', resume] : []), ...this.extraArgs];
    const L = this.launch ? this.launch(this.bin, args) : { bin: this.bin, args };
    const child = spawnImpl(L.bin, L.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], ...((L.env ?? this.env) ? { env: L.env ?? this.env } : {}) });
    const q = new EventQueue(); const state = { started: false, model: chosen, tokens: null };
    let buf = '', finished = false, cancelled = false, stderr = '', sawTerminal = false; const plain = []; // plain: last non-JSON stdout lines, for the error text
    const finish = (ev) => { if (!finished) { finished = true; if (ev) q.push(ev); q.end(); } };
    child.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { keepPlain(plain, line); continue; }
        for (const ev of translate(msg, emit, state)) { if (ev.type === 'run.finished' || ev.type === 'run.error') sawTerminal = true; q.push(ev); }
      }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => finish(emit('run.error', { message: `cannot start ${this.bin}: ${e.message}` })));
    child.on('close', (code, signal) => {
      if (buf.trim()) keepPlain(plain, buf);
      if (cancelled) finish(emit('run.finished', { reason: 'cancelled' }));
      else if (sawTerminal) finish();
      else if (code) finish(emit('run.error', errorData(exitMessage(code, stderr, plain), { source: 'runner', exitCode: code })));
      else finish(emit('run.error', errorData(code == null ? exitMessage(null, stderr, plain, { signal }) : 'qwen exited without finishing its answer (exit 0)', { source: 'runner' })));
    });
    child.stdin.on('error', () => {}); // a CLI that exits before reading its prompt must not crash the shell with an unhandled EPIPE
    child.stdin.end(prompt);
    return {
      id: `${this.id}-${Date.now().toString(36)}`, events: q,
      steer: () => { throw new Error('qwen runner cannot be steered mid-run; cancel and restart with resume'); },
      cancel: () => { cancelled = true; stopChild(child, { onForced: () => finish(emit('run.finished', { reason: 'cancelled' })) }); },
    };
  }
}
