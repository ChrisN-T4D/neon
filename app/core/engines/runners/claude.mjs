import { spawn } from 'node:child_process';
import { stopChild } from './stop.mjs';
import { errorData } from './diagnostics.mjs';
import { readFileSync } from 'node:fs';
import { checkPolicy, makeEmitter, EventQueue, modelArgs, keepPlain, exitMessage } from './types.mjs';
import { CLAUDE_COMPACT_WINDOW } from '../context-cap.mjs';

const trunc = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const inputSummary = (inp) => {
  if (!inp || typeof inp !== 'object') return '';
  const k = Object.keys(inp);
  return trunc(k.length ? `args: ${k.join(', ')}` : '');
};

// Token numbers for a finished turn. `last` is the usage of the final model call (input + cached = how much context the model saw, which is the
// number to watch when trimming context); `total` is the result message's usage, summed over every call in the turn (each tool round trip re-reads
// the context, so it overstates context size and is the number to watch for quota). Counts only, never text.
export function tokenSummary(last, total) {
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const out = {};
  if (last && typeof last === 'object') out.contextTokens = n(last.input_tokens) + n(last.cache_read_input_tokens) + n(last.cache_creation_input_tokens);
  if (total && typeof total === 'object') Object.assign(out, { inputTokens: n(total.input_tokens), cacheReadTokens: n(total.cache_read_input_tokens), cacheWriteTokens: n(total.cache_creation_input_tokens), outputTokens: n(total.output_tokens) });
  return out;
}

// Live thinking. While a thinking block streams, its text goes out as `thought.delta` events so the chat card fills in as the model works. The fragments are
// small and frequent, so they are batched (about THOUGHT_CHARS characters or THOUGHT_MS milliseconds, whichever comes first) to keep the event log and the SSE
// stream light. Only when `state.streamThinking` is set: that is the run that passes `--thinking-display summarized`, where the fragments are the model's own
// summary. Without it the fragments could be raw reasoning, which is never forwarded (the finished block is, as one thought.summary, either way).
export const THOUGHT_CHARS = 60, THOUGHT_MS = 250, THOUGHT_MAX = 6000; // THOUGHT_MAX matches the thought.summary cut
export const wantsSummarizedThinking = (args = []) => args.some((a, i) => a === '--thinking-display' && args[i + 1] === 'summarized');
const flushThought = (state, emit, out) => {
  const t = state.thought;
  if (!t?.buf) return;
  out.push(emit('thought.delta', { thoughtId: t.id, text: t.buf })); t.sent += t.buf.length; t.buf = ''; t.at = (state.now ?? Date.now)();
};

// Pure translator: one Claude Code stream-json message -> zero or more contract events.
// `state` carries tool names by tool_use id between calls. Thinking is forwarded only as the model's own summary (the chat runs with --thinking-display summarized); a block with no text is skipped.
export function translate(msg, emit, state = { tools: new Map(), streamed: new Set() }) {
  const out = [];
  if (msg.type === 'system' && msg.subtype === 'init') {
    out.push(emit('run.started', { runner: 'claude-code', ...(msg.model ? { model: msg.model } : {}), ...(msg.session_id ? { thread: msg.session_id } : {}), ...(Array.isArray(msg.slash_commands) ? { commands: msg.slash_commands } : {}) })); // commands: what this CLI accepts headless (chat/commands.mjs keeps the usable ones)
  } else if (msg.type === 'stream_event') {
    const e = msg.event;
    if (e?.type === 'content_block_start' && e.content_block?.type === 'thinking') {
      state.thought = { id: `${msg.api_message_id || msg.uuid || 'thought'}:${e.index ?? 0}`, buf: '', sent: 0, at: 0 };
    } else if (e?.type === 'content_block_delta' && e.delta?.type === 'thinking_delta' && e.delta.thinking) {
      if (state.streamThinking) {
        const t = state.thought ??= { id: `${msg.api_message_id || msg.uuid || 'thought'}:${e.index ?? 0}`, buf: '', sent: 0, at: 0 };
        const room = THOUGHT_MAX - t.sent - t.buf.length;
        if (room > 0) t.buf += e.delta.thinking.slice(0, room);
        if (t.buf.length >= THOUGHT_CHARS || (state.now ?? Date.now)() - t.at >= THOUGHT_MS) flushThought(state, emit, out);
      }
    } else if (e?.type === 'content_block_stop') {
      flushThought(state, emit, out); // the tail of the block
      state.thought = null;
    } else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
      const id = msg.api_message_id || msg.uuid;
      state.streamed.add(id);
      out.push(emit('message.delta', { messageId: id, text: e.delta.text }));
    }
  } else if (msg.type === 'assistant') {
    flushThought(state, emit, out); // nothing buffered may arrive after the finished block
    state.thought = null;
    if (msg.message?.usage) state.lastUsage = msg.message.usage; // the latest model call's usage, for contextTokens
    for (const b of msg.message?.content ?? []) {
      if (b.type === 'tool_use') {
        state.tools.set(b.id, b.name);
        if (b.name === 'TodoWrite' && Array.isArray(b.input?.todos)) {
          out.push(emit('plan.set', { steps: b.input.todos.map((t) => ({ text: t.content ?? t.activeForm ?? '', status: t.status === 'in_progress' ? 'doing' : t.status === 'completed' ? 'done' : 'todo' })) }));
        } else {
          out.push(emit('tool.call', { tool: b.name, phase: 'start', summary: inputSummary(b.input) }));
        }
      } else if (b.type === 'thinking' && b.thinking?.trim()) {
        out.push(emit('thought.summary', { summary: trunc(b.thinking.trim(), 6000) }));
      } else if (b.type === 'text' && b.text?.trim()) {
        out.push(emit('message', { role: 'assistant', text: b.text }));
      }
    }
  } else if (msg.type === 'user') {
    for (const b of msg.message?.content ?? []) {
      if (b.type === 'tool_result') {
        const tool = state.tools.get(b.tool_use_id) ?? 'unknown';
        out.push(emit('tool.result', { tool, ok: !b.is_error }));
      }
    }
  } else if (msg.type === 'result') {
    if (msg.is_error) out.push(emit('run.error', errorData(String(msg.result ?? msg.subtype ?? 'error'), { source: 'provider', error: msg.error ?? {} })));
    else {
      const usage = tokenSummary(state.lastUsage, msg.usage);
      out.push(emit('run.finished', { reason: msg.stop_reason || msg.subtype || 'done', ...(msg.total_cost_usd != null ? { costUsd: msg.total_cost_usd } : {}), ...(Object.keys(usage).length ? { usage } : {}) }));
    }
  }
  return out;
}

export class ClaudeRunner {
  id = 'claude-code';
  klass = 'cloud';
  // model: '' (the default) passes no flag, so Claude Code uses its own default; start({ model }) overrides it for one run (the role table, chat/engine-roles.mjs).
  constructor({ bin = 'claude', extraArgs = [], model = '' } = {}) { this.bin = bin; this.extraArgs = extraArgs; this.model = model; }

  // attachments: [{ kind: 'image' | 'pdf', mime, name, path }]. Claude Code runs with no built-in tools (so it cannot open files), so
  // images and PDFs travel inside the message as content blocks; nothing is mounted or readable on disk for it.
  start({ prompt, cwd = process.cwd(), session, workspace, dataClass = 'normal', allowedTools = [], systemPrompt, resume, persist = false, attachments = [], model, spawnImpl = spawn }) {
    checkPolicy(this, { dataClass });
    const flags = modelArgs('--model', model ?? this.model);
    const blocks = attachments.filter((a) => a.kind === 'image' || a.kind === 'pdf').map((a) => ({ type: a.kind === 'image' ? 'image' : 'document', source: { type: 'base64', media_type: a.mime, data: readFileSync(a.path).toString('base64') }, ...(a.kind === 'pdf' ? { title: a.name } : {}) }));
    const emit = makeEmitter({ runnerId: this.id, klass: this.klass, session, workspace, dataClass });
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...flags, ...this.extraArgs];
    if (resume) args.push('--resume', resume); else if (!persist) args.push('--no-session-persistence');
    if (allowedTools.length) args.push('--allowedTools', allowedTools.join(','));
    if (systemPrompt) args.push('--append-system-prompt', systemPrompt);
    // A long run compacts itself at the context cap (context-cap.mjs); a window set in the environment wins.
    const child = spawnImpl(this.bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CLAUDE_COMPACT_WINDOW), ...process.env } });
    child.stdin.on('error', () => {}); // a CLI that exits while a steer is being written must not crash the shell with an unhandled EPIPE (audit F28)
    const q = new EventQueue();
    const state = { tools: new Map(), streamed: new Set(), streamThinking: wantsSummarizedThinking(args) };
    let buf = '', finished = false, cancelled = false, stderr = ''; const plain = []; // plain: the last non-JSON stdout lines, for the error text (audit F19)
    const finish = (ev) => { if (!finished) { finished = true; if (ev) q.push(ev); q.end(); } };
    const send = (text, extra = []) => child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [...extra, { type: 'text', text }] } }) + '\n');
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { keepPlain(plain, line); continue; }
        for (const ev of translate(msg, emit, state)) q.push(ev);
        if (msg.type === 'result') { finished = true; q.end(); child.stdin.end(); }
      }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => finish(emit('run.error', { message: `cannot start ${this.bin}: ${e.message}` })));
    child.on('close', (code, signal) => {
      if (buf.trim()) keepPlain(plain, buf); // a last line with no newline
      if (cancelled) finish(emit('run.finished', { reason: 'cancelled' }));
      else if (code) finish(emit('run.error', errorData(exitMessage(code, stderr, plain), { source: 'runner', exitCode: code })));
      // No result line and no error: a quiet exit 0, or a signal we did not send. Say so, or every screen keeps showing "working" (audit F17). A normal end has set `finished` already.
      else finish(emit('run.error', errorData(code == null ? exitMessage(null, stderr, plain, { signal }) : 'claude exited without finishing its answer (exit 0)', { source: 'runner' })));
    });
    send(prompt, blocks);
    return {
      id: `${this.id}-${Date.now().toString(36)}`,
      events: q,
      steer: (text) => { if (finished) return false; send(text); return true; }, // false: the run had already ended, so the text did not reach it (the chat manager then answers it as a new turn, audit F27)
      cancel: () => { cancelled = true; stopChild(child, { onForced: () => finish(emit('run.finished', { reason: 'cancelled' })) }); },
    };
  }
}
