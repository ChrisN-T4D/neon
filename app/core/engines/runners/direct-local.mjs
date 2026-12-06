// Direct OpenAI-compatible local model runner. All tools go through the scoped gateway.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkPolicy, EventQueue, makeEmitter } from './types.mjs';

export function createThreadStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = (id) => { if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('invalid local thread'); return join(dir, id + '.json'); };
  return { has(id) { return existsSync(path(id)); }, get(id) { return JSON.parse(readFileSync(path(id), 'utf8')); },
    set(id, messages) { const file = path(id), temp = file + '.' + randomUUID() + '.tmp'; writeFileSync(temp, JSON.stringify(messages), { mode: 0o600 }); renameSync(temp, file); } };
}

const MAX_STEPS = 12;
const MAX_CALLS = 24;
const MAX_TOOL_TEXT = 62000;

export class DirectLocalRunner {
  id = 'direct-local';
  klass = 'local';
  supportsSteer = false;

  constructor({ baseUrl, model, apiKey = '', gatewayUrl, gatewayToken, fetchImpl = fetch,
    threads = new Map(), maxSteps = MAX_STEPS, maxCalls = MAX_CALLS } = {}) {
    if (!baseUrl || !model || !gatewayUrl || !gatewayToken) throw new Error('local model and gateway configuration are required');
    Object.assign(this, { baseUrl: baseUrl.replace(/\/$/, ''), model, apiKey, gatewayUrl, gatewayToken, fetchImpl, threads, maxSteps, maxCalls });
  }

  start({ prompt, session, workspace, dataClass = 'normal', systemPrompt, resume, attachments = [] }) {
    checkPolicy(this, { dataClass });
    if (resume && !this.threads.has(resume)) throw new Error('local conversation is unavailable; start a new segment');
    const thread = resume || randomUUID();
    const previous = resume ? this.threads.get(resume) : [];
    const messages = previous.map((m) => structuredClone(m));
    if (!resume && systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    const images = (attachments ?? []).filter((a) => a.kind === 'image' && a.path);
    const content = images.length
      ? [{ type: 'text', text: prompt }, ...images.map((a) => ({ type: 'image_url', image_url: { url: `data:${a.mime || 'image/png'};base64,${readFileSync(a.path).toString('base64')}` } }))]
      : prompt;
    messages.push({ role: 'user', content });
    const emit = makeEmitter({ runnerId: this.id, klass: this.klass, session, workspace, dataClass });
    const queue = new EventQueue(), abort = new AbortController();
    let cancelled = false, finished = false;
    const end = (type, data) => { if (finished) return; finished = true; queue.push(emit(type, data)); queue.end(); };
    const rpc = async (method, params) => {
      const response = await this.fetchImpl(this.gatewayUrl, {
        method: 'POST', signal: abort.signal, redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.gatewayToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!response.ok) throw new Error('gateway request failed');
      const body = await response.json();
      if (body.error || !body.result) throw new Error('gateway returned an invalid response');
      return body.result;
    };
    const run = async () => {
      if (!resume) this.threads.set(thread, messages);
      queue.push(emit('run.started', { runner: this.id, model: this.model, thread }));
      const catalog = await rpc('tools/list', {});
      if (!Array.isArray(catalog.tools)) throw new Error('gateway returned an invalid tool list');
      const allowed = new Set(catalog.tools.map((t) => t.name));
      const tools = catalog.tools.map((t) => ({ type: 'function', function: {
        name: t.name, description: t.description || '', parameters: t.inputSchema || { type: 'object', properties: {} },
      } }));
      let calls = 0;
      for (let step = 0; step < this.maxSteps; step++) {
        const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST', signal: abort.signal, redirect: 'error',
          headers: { 'content-type': 'application/json', ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
          body: JSON.stringify({ model: this.model, messages, tools, stream: false }),
        });
        if (!response.ok) throw new Error(`local model returned HTTP ${response.status}`);
        const payload = await response.json(), message = payload?.choices?.[0]?.message;
        if (!message || typeof message !== 'object') throw new Error('local model returned an invalid response');
        const requests = message.tool_calls || [];
        if (!Array.isArray(requests)) throw new Error('local model returned invalid tool calls');
        if (message.content != null && typeof message.content !== 'string') throw new Error('local model returned unsupported content');
        if (!requests.length) {
          if (!message.content?.trim()) throw new Error('local model returned an empty response');
          messages.push({ role: 'assistant', content: message.content });
          this.threads.set(thread, messages);
          queue.push(emit('message', { role: 'assistant', text: message.content }));
          return end('run.finished', { reason: 'done' });
        }
        if (calls + requests.length > this.maxCalls) throw new Error('local model exceeded the tool-call limit');
        const checked = requests.map((call) => {
          if (call.type !== 'function' || typeof call.id !== 'string' || !call.id || !allowed.has(call.function?.name)) throw new Error('local model requested an unknown or invalid tool');
          let args; try { args = JSON.parse(call.function.arguments); } catch { throw new Error('local model returned invalid tool arguments'); }
          if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('local model returned invalid tool arguments');
          return { id: call.id, name: call.function.name, args, raw: call };
        });
        if (new Set(checked.map((c) => c.id)).size !== checked.length) throw new Error('local model returned duplicate tool call IDs');
        messages.push({ role: 'assistant', content: message.content || null, tool_calls: checked.map((c) => c.raw) });
        for (const [index, call] of checked.entries()) {
          calls++;
          queue.push(emit('tool.call', { tool: `mcp__shell__${call.name}`, phase: 'start' }));
          const result = await rpc('tools/call', { name: call.name, arguments: call.args });
          queue.push(emit('tool.result', { tool: `mcp__shell__${call.name}`, ok: !result.isError }));
          const text = JSON.stringify(result).slice(0, MAX_TOOL_TEXT);
          messages.push({ role: 'tool', tool_call_id: call.id, content: text });
          // An approval or question pauses the gateway. Do not issue remaining calls.
          const notices = (result.content || []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n');
          if (/^(Proposed\.|Asked\.|Paused:|This needs the user's approval, so I put it on a card\.)/m.test(notices)) {
            const assistant = messages.findLast((m) => m.role === 'assistant' && m.tool_calls);
            assistant.tool_calls = assistant.tool_calls.slice(0, index + 1);
            messages.push({ role: 'assistant', content: 'I have asked for your decision and will wait for the result.' });
            this.threads.set(thread, messages);
            queue.push(emit('message', { role: 'assistant', text: 'I have asked for your decision and will wait for the result.' }));
            return end('run.finished', { reason: 'done' });
          }
        }
      }
      throw new Error('local model exceeded the tool-step limit');
    };
    run().catch((error) => cancelled
      ? end('run.finished', { reason: 'cancelled' })
      : end('run.error', { message: error?.name === 'AbortError' ? 'local request stopped' : String(error?.message || 'local runner failed').slice(0, 300) }));
    return { id: `direct-local-${thread}`, events: queue,
      steer: () => { throw new Error('direct local runner cannot be steered mid-run'); },
      cancel: () => { cancelled = true; abort.abort(); end('run.finished', { reason: 'cancelled' }); },
    };
  }
}
