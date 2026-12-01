import { spawn } from 'node:child_process';
import { stopChild } from './stop.mjs';
import { errorData } from './diagnostics.mjs';
import { checkPolicy, makeEmitter, EventQueue, withInstructions } from './types.mjs';
import { klassOfModel, toolName } from './opencode.mjs';

const str = (v) => typeof v === 'string';
// One bridge line -> a contract event (or null). The bridge follows OpenCode's live event stream (bridge/opencode-events.mjs), so reply
// text, thinking and tool calls arrive while the turn runs; `message` and `reasoning` settle each block.
export function bridgeEvent(event, emit) {
  if (event.kind === 'message' && str(event.text)) return emit('message', { role: 'assistant', text: event.text });
  if (event.kind === 'reasoning' && str(event.text)) return emit('thought.summary', { summary: event.text });
  if (event.kind === 'delta' && str(event.text) && event.text) return emit('message.delta', { messageId: String(event.id ?? 'opencode'), text: event.text });
  if (event.kind === 'thought.delta' && str(event.text) && event.text) return emit('thought.delta', { thoughtId: String(event.id ?? 'opencode'), text: event.text });
  if (event.kind === 'tool' && str(event.tool) && event.tool) {
    const tool = toolName(event.tool);
    return event.phase === 'end' ? emit('tool.result', { tool, ok: event.ok === true }) : emit('tool.call', { tool, phase: 'start' });
  }
  return null;
}

export class OpenCodeV2Runner {
  id = 'opencode';
  supportsSteer = true;
  constructor({ model = 'local/deep', launch = null, env = null } = {}) {
    this.model = model; this.launch = launch; this.env = env; this.klass = klassOfModel(model);
  }

  start({ prompt, cwd = process.cwd(), session, workspace, dataClass = 'normal', systemPrompt, resume, model, attachments = [], spawnImpl = spawn }) {
    const chosen = model || this.model, klass = klassOfModel(chosen);
    checkPolicy({ id: this.id, klass }, { dataClass });
    const emit = makeEmitter({ runnerId: this.id, klass, session, workspace, dataClass });
    // Images go to OpenCode only while it runs on the local model (Strata reads them); on a cloud model they are never sent, whatever the caller passed.
    const images = klass === 'local' ? attachments.filter((a) => a.kind === 'image' && a.path) : [];
    const L = this.launch ? this.launch('opencode-bridge', [], { files: images.map((a) => a.path) }) : { bin: 'opencode-bridge', args: [] };
    const child = spawnImpl(L.bin, L.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], ...((L.env ?? this.env) ? { env: L.env ?? this.env } : {}) });
    const q = new EventQueue();
    q.push(emit('run.started', { runner: 'opencode', ...(chosen ? { model: chosen } : {}) }));
    let buf = '', stderr = '', finished = false, cancelled = false, seq = 0;
    const pending = new Map();
    const finish = (event) => {
      if (finished) return;
      finished = true;
      for (const p of pending.values()) { clearTimeout(p.timer); p.resolve(false); }
      pending.clear();
      if (event) q.push(event);
      q.end();
    };
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let at;
      while ((at = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, at); buf = buf.slice(at + 1);
        let event; try { event = JSON.parse(line); } catch { continue; }
        if (event.kind === 'started') q.push(emit('run.started', { runner: 'opencode', thread: event.thread, ...(chosen ? { model: chosen } : {}) }));
        else if (event.kind === 'finished') finish(emit('run.finished', { reason: 'done', ...(event.tokens ? { tokens: event.tokens, usage: { contextTokens: event.tokens } } : {}) }));
        else if (event.kind === 'error') finish(emit('run.error', errorData(event.message, { source: 'provider' })));
        else if (event.kind === 'steer.ack') { const p = pending.get(event.id); if (p) { clearTimeout(p.timer); pending.delete(event.id); p.resolve(event.accepted === true); } }
        else if (!finished) { const ev = bridgeEvent(event, emit); if (ev) q.push(ev); }
      }
    });
    child.stderr.on('data', (chunk) => { stderr = String(stderr + chunk).slice(-2000); });
    child.on('error', (error) => finish(emit('run.error', errorData(`Cannot start OpenCode bridge: ${error.message}`, { source: 'runner' }))));
    child.on('close', (code, signal) => {
      if (cancelled) finish(emit('run.finished', { reason: 'cancelled' }));
      else finish(emit('run.error', errorData(`OpenCode bridge stopped (${code ?? signal ?? 'unknown'}): ${stderr.slice(-300)}`, { source: 'runner', exitCode: code })));
    });
    child.stdin.on('error', () => {});
    child.stdin.write(`${JSON.stringify({ type: 'start', prompt: resume ? prompt : withInstructions(systemPrompt, prompt), cwd, resume, model: chosen, ...(images.length ? { attachments: images.map(({ name, mime, path }) => ({ name, mime, path })) } : {}) })}\n`);
    return {
      id: `${this.id}-${Date.now().toString(36)}`, events: q,
      steer(text) {
        if (finished) return Promise.resolve(false);
        const id = ++seq;
        return new Promise((resolve) => {
          const timer = setTimeout(() => { pending.delete(id); resolve(false); }, 15000);
          pending.set(id, { resolve, timer });
          try { child.stdin.write(`${JSON.stringify({ type: 'steer', id, text })}\n`); }
          catch { clearTimeout(timer); pending.delete(id); resolve(false); }
        });
      },
      cancel() { cancelled = true; stopChild(child, { onForced: () => finish(emit('run.finished', { reason: 'cancelled' })) }); },
    };
  }
}
