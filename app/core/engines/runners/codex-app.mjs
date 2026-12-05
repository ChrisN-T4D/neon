import { spawn } from 'node:child_process';
import { stopChild } from './stop.mjs';
import { errorData } from './diagnostics.mjs';
import { checkPolicy, makeEmitter, EventQueue, withInstructions } from './types.mjs';

const short = (value, limit = 6000) => String(value ?? '').slice(0, limit);
const inputText = (text) => ({ type: 'text', text, text_elements: [] });

// App-server keeps an active Codex turn open so a new user message can use turn/steer.
// The exec CLI only accepts one prompt and cannot do that while it is running.
export class CodexAppRunner {
  id = 'codex';
  klass = 'cloud';
  supportsSteer = true;

  constructor({ bin = 'codex', launch = null, env = null, model = '' } = {}) {
    this.bin = bin; this.launch = launch; this.env = env; this.model = model;
  }

  start({ prompt, cwd = process.cwd(), session, workspace, dataClass = 'normal', sandbox = 'read-only', systemPrompt, resume, persist = false, attachments = [], model, spawnImpl = spawn }) {
    checkPolicy(this, { dataClass });
    const chosen = (model ?? this.model) || '';
    const emit = makeEmitter({ runnerId: this.id, klass: this.klass, session, workspace, dataClass });
    const args = ['app-server', '--stdio'];
    const L = this.launch ? this.launch(this.bin, args, { files: attachments.map((a) => a.path) }) : { bin: this.bin, args };
    const child = spawnImpl(L.bin, L.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], ...((L.env ?? this.env) ? { env: L.env ?? this.env } : {}) });
    const q = new EventQueue();
    const tools = new Map();
    const pending = new Map();
    let seq = 0, buffer = '', stderr = '', threadId = null, turnId = null, finished = false, cancelled = false, context = 0;
    let readyResolve, readyReject;
    const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    ready.catch(() => {});

    const request = (method, params, timeoutMs = 30000) => new Promise((resolve, reject) => {
      if (finished) return reject(new Error('Codex turn already ended'));
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try { child.stdin.write(`${JSON.stringify({ id, method, params })}\n`); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
    const send = (message) => { try { child.stdin.write(`${JSON.stringify(message)}\n`); } catch {} };
    const finish = (event) => {
      if (finished) return;
      finished = true;
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Codex turn ended')); }
      pending.clear();
      if (event) q.push(event);
      q.end();
      try { child.kill('SIGTERM'); } catch {}
    };
    const toolName = (item) => item.type === 'mcpToolCall' ? `mcp__${item.server}__${item.tool}` : 'shell';
    const notification = ({ method, params: p = {} }) => {
      if (p.threadId && threadId && p.threadId !== threadId) return;
      if (p.turnId && turnId && p.turnId !== turnId) return;
      if (method === 'turn/started' && p.turn?.id) turnId = p.turn.id;
      else if (method === 'thread/tokenUsage/updated') { if (p.tokenUsage?.last?.totalTokens > 0) context = p.tokenUsage.last.totalTokens; } // the last call's total = how full the thread is
      else if (method === 'item/agentMessage/delta' && p.delta) q.push(emit('message.delta', { messageId: p.itemId, text: p.delta }));
      else if (method === 'item/started') {
        const item = p.item;
        if (item?.type === 'mcpToolCall' || item?.type === 'commandExecution') {
          const name = toolName(item); tools.set(item.id, name);
          q.push(emit('tool.call', { tool: name, phase: 'start', ...(item.type === 'commandExecution' ? { summary: short(item.command, 160) } : {}) }));
        }
      } else if (method === 'item/completed') {
        const item = p.item;
        if (item?.type === 'agentMessage' && item.text?.trim()) q.push(emit('message', { role: 'assistant', text: item.text }));
        else if (item?.type === 'mcpToolCall' || item?.type === 'commandExecution') {
          q.push(emit('tool.result', { tool: tools.get(item.id) ?? toolName(item), ok: item.type === 'commandExecution' ? item.exitCode === 0 || item.status === 'completed' : item.status === 'completed' }));
        } else if (item?.type === 'reasoning' && item.summary?.length) {
          q.push(emit('thought.summary', { summary: short(item.summary.map((x) => x.text ?? '').join('\n')) }));
        }
      } else if (method === 'turn/completed' && p.turn) {
        const status = p.turn.status;
        if (cancelled && status === 'interrupted') finish(emit('run.finished', { reason: 'cancelled' }));
        else if (status === 'completed') finish(emit('run.finished', { reason: 'done', ...(context ? { usage: { contextTokens: context } } : {}) })); // what the chat's context budget reads (manager.mjs)
        else finish(emit('run.error', errorData(p.turn.error?.message ?? `Codex turn ${status}`, { source: 'provider', error: p.turn.error ?? {} })));
      }
    };
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id != null && !message.method) {
          const p = pending.get(message.id);
          if (!p) continue;
          clearTimeout(p.timer); pending.delete(message.id);
          if (message.error) p.reject(new Error(message.error.message ?? 'Codex request failed'));
          else p.resolve(message.result);
        } else if (message.id != null && message.method) {
          // Approval policy is never; reject any interactive request instead of leaving Codex waiting.
          send({ id: message.id, error: { code: -32601, message: 'Interactive request is unavailable in Neon' } });
        } else if (message.method && !finished) notification(message);
      }
    });
    child.stderr.on('data', (chunk) => { stderr = short(stderr + chunk, 2000); });
    child.on('error', (error) => finish(emit('run.error', errorData(`Cannot start Codex app-server: ${error.message}`, { source: 'runner' }))));
    child.on('close', (code, signal) => {
      if (finished) return;
      if (cancelled) finish(emit('run.finished', { reason: 'cancelled' }));
      else finish(emit('run.error', errorData(`Codex app-server stopped (${code ?? signal ?? 'unknown'}): ${short(stderr, 300)}`, { source: 'runner', exitCode: code })));
    });
    child.stdin.on('error', () => {});

    void (async () => {
      try {
        await request('initialize', { clientInfo: { name: 'neon', title: 'Neon', version: '1' }, capabilities: null });
        send({ method: 'initialized', params: {} });
        const settings = { cwd, approvalPolicy: 'never', sandbox, ...(chosen ? { model: chosen } : {}) };
        const started = resume
          ? await request('thread/resume', { threadId: resume, ...settings }, 60000)
          : await request('thread/start', { ...settings, ephemeral: !persist }, 60000);
        threadId = started.thread.id;
        q.push(emit('run.started', { runner: 'codex', thread: threadId, ...(chosen ? { model: chosen } : {}) }));
        const text = resume ? prompt : withInstructions(systemPrompt, prompt);
        const input = [inputText(text), ...attachments.filter((a) => a.kind === 'image').map((a) => ({ type: 'localImage', path: a.path }))];
        const turn = await request('turn/start', { threadId, input, ...(chosen ? { model: chosen } : {}) }, 30000);
        turnId = turn.turn.id;
        readyResolve();
      } catch (error) {
        readyReject(error);
        finish(emit('run.error', errorData(`Codex could not start: ${error.message}`, { source: 'runner' })));
      }
    })();

    return {
      id: `${this.id}-${Date.now().toString(36)}`, events: q,
      async steer(text) {
        try {
          await ready;
          if (finished || !threadId || !turnId) return false;
          const result = await request('turn/steer', { threadId, expectedTurnId: turnId, input: [inputText(text)] }, 10000);
          return result.turnId === turnId;
        } catch { return false; }
      },
      cancel() {
        cancelled = true;
        if (threadId && turnId && !finished) {
          void request('turn/interrupt', { threadId, turnId }, 5000).catch(() => stopChild(child, { onForced: () => finish(emit('run.finished', { reason: 'cancelled' })) }));
        } else stopChild(child, { onForced: () => finish(emit('run.finished', { reason: 'cancelled' })) });
      },
    };
  }
}
