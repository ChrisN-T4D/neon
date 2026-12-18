import { createOpenCodeTools } from './opencode-tools.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createLease, ModelBusyError } from './strata-lease.mjs';

// Each turn gets its own private `opencode serve`. Server mode, unlike `opencode run`, streams thinking and replies as
// they are written and accepts a message for a turn that is already running. `--stdio` ties the server to our stdin
// pipe, so it cannot outlive Neon.

const START_TIMEOUT_MS = 30000;
const MCP_WAIT_MS = 8000;
const MCP_QUIET_MS = 400;
const BEGIN_TIMEOUT_MS = 60000;
const PICKUP_GRACE_MS = 15000;
const CALL_TIMEOUT_MS = 30000;
// OpenCode's own web search. Built-in providers (exa, firecrawl, parallel, tavily, tinyfish) all work without an API key;
// the query goes to the provider named here, so spec.webSearchProvider in the engine config can change it.
const DEFAULT_WEB_SEARCH_PROVIDER = 'exa';

function eventQueue() {
  const items = [];
  let wake = null;
  let ended = false;
  return {
    push(ev) { items.push(ev); wake?.(); },
    end() { ended = true; wake?.(); },
    async *drain() {
      for (;;) {
        while (items.length) yield items.shift();
        if (ended) return;
        await new Promise((resolve) => { wake = resolve; });
        wake = null;
      }
    },
  };
}

function serverClient(base, password) {
  const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
  const requests = new Set();
  const track = (req) => {
    requests.add(req);
    req.on('close', () => requests.delete(req));
    return req;
  };

  const call = (method, route, body, timeout = CALL_TIMEOUT_MS) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = track(http.request(base + route, {
      method,
      agent: false,
      headers: data ? { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : headers,
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('error', reject);
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, data: json?.data ?? null, text });
      });
    }));
    req.setTimeout(timeout, () => req.destroy(new Error(`OpenCode did not answer ${method} ${route}`)));
    req.on('error', reject);
    req.end(data ?? undefined);
  });

  // This stream stays open for the whole turn. node:http sets no overall limit (fetch gives up after about 5 minutes).
  const subscribe = (onEvent, onClose) => new Promise((resolve, reject) => {
    const req = track(http.get(`${base}/api/event`, { agent: false, headers }, (res) => {
      req.setTimeout(0);
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`OpenCode event stream returned HTTP ${res.statusCode}`));
        return;
      }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        buf = buf.replace(/\r\n/g, '\n');
        if (buf.length > 8 * 1024 * 1024) { req.destroy(new Error('OpenCode event frame is too large')); return; }
        let end;
        while ((end = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, end);
          buf = buf.slice(end + 2);
          const data = frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
          let ev;
          try { ev = JSON.parse(data); } catch { continue; }
          onEvent(ev);
        }
      });
      res.on('error', () => {});
      res.on('close', onClose);
      resolve(() => req.destroy());
    }));
    req.setTimeout(START_TIMEOUT_MS, () => req.destroy(new Error('OpenCode event stream did not open in time')));
    req.on('error', reject);
  });

  return { call, subscribe, close() { for (const req of requests) req.destroy(); } };
}

// MCPs connect after startup; a prompt sent too soon lacks tools. OpenCode lists a server's tools a moment later, and again when another server finishes connecting, so also wait until its MCP events go quiet.
async function waitForMcp(client, directory, names, stopped, quietFor) {
  if (!names.length) return;
  const route = `/api/mcp?location%5Bdirectory%5D=${encodeURIComponent(directory)}`;
  const deadline = Date.now() + MCP_WAIT_MS;
  while (!stopped() && Date.now() < deadline) {
    const res = await client.call('GET', route).catch(() => null);
    const status = new Map((Array.isArray(res?.data) ? res.data : []).map((s) => [s.name, s.status?.status]));
    if (names.every((n) => status.has(n) && status.get(n) !== 'pending') && quietFor() >= MCP_QUIET_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function runTurn({ child, password, workdir, resume, systemPrompt, prompt, files, modelId, mcpNames, autoApprove, interactive, cleanup, lease }) {
  const out = eventQueue();
  const asks = new Map();
  const model = { providerID: 'local', id: modelId };

  let client = null;
  let sessionId = null;
  let dropStream = null;
  let timer = null;
  let closed = false; // the turn is over: nothing more is accepted
  let stopping = false; // Stop was pressed
  let began = false;
  let executing = false;
  let stderr = '';
  let reply = '';
  let contextTokens = 0;
  let thought = false;
  let lastMcpEvent = Date.now();
  let thinkStreamed = false;
  let textStreamed = false;
  let lastError = null;
  let terminalError = null;
  let asked = false;
  let revision = 0;
  let settling = null;
  let reconnecting = false;
  let textKey = null;
  let anonymousBlock = 0;
  let streamHasGap = false;
  const startsAfterGap = new Set();
  const blocks = new Map();
  const previousMessages = new Set();
  const family = new Set(); // this session and the subagent sessions under it
  const inflight = new Set(); // added messages still being posted
  const pending = new Set(); // added messages the server accepted but has not given to the model yet
  const delivered = new Set();
  const toolEvent = createOpenCodeTools((event) => out.push(event));
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });

  const shutdown = () => {
    lease?.release();
    dropStream?.();
    client?.close();
    try { child.stdin.end(); } catch {}
    setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, 3000).unref();
    setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000).unref();
  };

  const finish = (errorMessage = null) => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    markReady();
    if (errorMessage) out.push({ type: 'error', message: errorMessage });
    out.push({ type: 'done', threadId: sessionId || resume || null, text: reply, contextTokens });
    out.end();
    shutdown();
  };

  const dropInbox = async (timeout) => {
    const res = await client.call('GET', `/api/session/${sessionId}/inbox`, undefined, timeout);
    for (const item of Array.isArray(res.data) ? res.data : []) {
      await client.call('DELETE', `/api/session/${sessionId}/inbox/${item.id}`, undefined, timeout);
    }
  };

  const unreadNote = (n) => `${n === 1 ? 'A message' : `${n} messages`} sent during this turn ${n === 1 ? 'was' : 'were'} not read. Send ${n === 1 ? 'it' : 'them'} again.`;

  // An execution ended. The turn is over unless an added message is still waiting, which starts another one.
  const settle = async () => {
    while (inflight.size) await Promise.allSettled([...inflight]);
    if (closed || stopping || executing) return;
    if (!pending.size) {
      if (settling) return settling;
      const version = revision;
      settling = (async () => {
        try {
          const res = await client.call('GET', `/api/session/${sessionId}/message`);
          while (inflight.size) await Promise.allSettled([...inflight]);
          if (closed || stopping || executing || revision !== version) return;
          if (pending.size) { queueMicrotask(() => { void settle(); }); return; }
          if (res.status !== 200 || !Array.isArray(res.data)) throw new Error(`Could not read OpenCode's saved answer (HTTP ${res.status})`);
          for (const message of res.data) {
            if (message.type !== 'assistant' || previousMessages.has(message.id)) continue;
            // SSE ordinals count text parts, not every part (reasoning/tool parts
            // also appear in the persisted content array).
            let ordinal = 0;
            for (const part of message.content || []) {
              if (part.type === 'text') completeText(`${message.id}:${ordinal++}`, part.text);
            }
          }
          finish(terminalError || (!reply.trim() && !asked ? `OpenCode ended without an answer${lastError ? `: ${lastError}` : '.'}` : null));
        } catch (err) {
          if (!closed && !stopping && !executing && revision === version) finish(terminalError || err.message);
        } finally { settling = null; }
      })();
      return settling;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      const unread = pending.size;
      dropInbox(1500).catch(() => {}).finally(() => finish(unread ? unreadNote(unread) : null));
    }, PICKUP_GRACE_MS);
  };

  const think = (text) => {
    if (!text) return;
    const start = !thinkStreamed;
    out.push({ type: 'thinking_delta', text: start && thought ? `\n\n${text}` : text, ...(start ? { start: true } : {}) });
    thinkStreamed = true;
    thought = true;
  };

  const say = (text) => {
    if (!text) return;
    const chunk = !textStreamed && reply && !text.startsWith('\n') ? `\n\n${text}` : text;
    textStreamed = true;
    reply += chunk;
    out.push({ type: 'text_delta', blockId: textKey, text: chunk });
  };

  const appendText = (key, text) => {
    if (!text) return;
    if (textKey !== key) textStreamed = false;
    textKey = key;
    blocks.set(key, (blocks.get(key) || '') + text);
    say(text);
  };
  const completeText = (key, text) => {
    if (typeof text !== 'string') return;
    const seen = blocks.get(key) || '';
    if (text.startsWith(seen)) appendText(key, text.slice(seen.length));
  };
  const keyOf = (d) => `${d.assistantMessageID || 'live'}:${d.ordinal ?? anonymousBlock}`;

  // Reconnect the stream without re-posting the prompt. The independent wait request
  // recovers completion even if its terminal SSE event was lost while disconnected.
  const recoverStream = async () => {
    if (closed || stopping || reconnecting) return;
    reconnecting = true;
    streamHasGap = true;
    startsAfterGap.clear();
    thinkStreamed = false;
    think('Connection to OpenCode interrupted; reconnecting.');
    if (sessionId) {
      (async () => {
        await ready;
        if (closed || stopping) return;
        const res = await client.call('POST', `/api/experimental/session/${sessionId}/wait`, undefined, 0);
        if (closed || stopping || res.status !== 200) return;
        const version = revision;
        const inbox = await client.call('GET', `/api/session/${sessionId}/inbox`);
        if (closed || stopping || version !== revision || inbox.status !== 200 || !Array.isArray(inbox.data)) return;
        const unread = new Set(inbox.data.map((item) => item.id));
        for (const id of pending) if (!unread.has(id)) pending.delete(id);
        executing = false;
        await settle();
      })().catch(() => {});
    }
    for (let attempt = 1; attempt <= 5 && !closed && !stopping; attempt++) {
      try {
        dropStream = await client.subscribe(onEvent, () => { void recoverStream(); });
        reconnecting = false;
        if (closed || stopping) dropStream();
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
      }
    }
    reconnecting = false;
    if (!closed && !stopping) finish('Could not reconnect to OpenCode after five attempts. The turn could not be monitored.');
  };

  const answerRequest = (id, body) => {
    const task = (async () => {
      const ask = asks.get(id);
      if (!ask || closed || stopping || ask.sending) return false;
      ask.sending = true;
      try {
        const base = `/api/session/${encodeURIComponent(ask.owner)}`;
        let route, payload, method = 'POST';
        if (ask.kind === 'approval') {
          if (!['Approve', 'Deny'].includes(body.choice)) throw new Error('Choose Approve or Deny');
          route = `${base}/permission/${encodeURIComponent(ask.nativeId)}/reply`;
          payload = { decision: body.choice === 'Approve' ? 'once' : 'reject' };
        } else if (body.cancel === true) {
          route = `${base}/form/${encodeURIComponent(ask.nativeId)}`;
          method = 'DELETE';
        } else {
          if (!body.answer || typeof body.answer !== 'object' || Array.isArray(body.answer)) throw new Error('A form answer is required');
          route = `${base}/form/${encodeURIComponent(ask.nativeId)}/reply`;
          payload = { answer: body.answer };
        }
        const res = await client.call(method, route, payload);
        if (res.status < 200 || res.status >= 300) throw new Error(`OpenCode refused the answer (HTTP ${res.status})`);
        if (asks.delete(id)) out.push({ type: 'user_input_resolved', id,
          outcome: ask.kind === 'approval' ? (body.choice === 'Approve' ? 'approved' : 'denied') : body.cancel ? 'cancelled' : 'answered',
          answer: body.answer,
        });
        return true;
      } finally { ask.sending = false; }
    })();
    inflight.add(task);
    task.finally(() => inflight.delete(task)).catch(() => {});
    return task;
  };

  const onEvent = (ev) => {
    if (String(ev.type).startsWith('mcp.')) { lastMcpEvent = Date.now(); return; }
    const d = ev.data || {};
    if (ev.type === 'session.created') {
      if (family.has(d.parentID)) family.add(d.sessionID);
      return;
    }
    const owner = d.sessionID || d.form?.sessionID;
    if (closed || !family.has(owner)) return;

    if (ev.type === 'permission.asked' && !interactive) {
      client.call('POST', `/api/session/${owner}/permission/${d.id}/reply`, { decision: autoApprove ? 'once' : 'reject' }).catch((err) => finish(err.message));
      return;
    }
    if (ev.type === 'permission.asked' || ev.type === 'form.created') {
      const form = d.form;
      const id = `${owner}:${form?.id || d.id}`;
      if (asks.has(id)) return;
      asks.set(id, { owner, nativeId: form?.id || d.id, kind: form ? 'question' : 'approval' });
      asked = true;
      out.push({ type: 'user_input', id, kind: form ? 'question' : 'approval',
        automatic: !form && autoApprove,
        question: form?.title || `Allow OpenCode to ${d.permission || d.action || 'perform this action'}?`,
        fields: (form?.fields || []).filter((f) => !f.hidden), details: form ? [] : (d.patterns || d.resources || []).map(String),
      });
      // Respect the engine's existing 'Approve for me' setting, while recording the request and decision.
      if (!form && autoApprove) void answerRequest(id, { choice: 'Approve' }).catch((err) => finish(err.message));
      return;
    }
    if (['form.replied', 'form.cancelled', 'permission.replied'].includes(ev.type)) {
      const id = `${owner}:${d.requestID || d.id}`;
      if (asks.delete(id)) out.push({ type: 'user_input_resolved', id,
        outcome: ev.type === 'form.cancelled' ? 'cancelled' : ev.type === 'permission.replied'
          ? ((d.reply?.reply || d.reply?.decision || d.reply) === 'reject' ? 'denied' : 'approved') : 'answered',
        answer: d.answer,
      });
      return;
    }
    if (owner !== sessionId) return;

    switch (ev.type) {
      case 'session.execution.started':
        revision++;
        terminalError = null;
        began = true;
        executing = true;
        clearTimeout(timer);
        break;
      case 'session.inbox.delivered':
        delivered.add(d.inboxID);
        pending.delete(d.inboxID);
        break;
      case 'session.execution.succeeded':
        executing = false;
        settle();
        break;
      case 'session.execution.failed':
        executing = false;
        terminalError = d.error?.message || lastError || 'OpenCode could not finish the turn';
        settle();
        break;
      case 'session.execution.interrupted':
        executing = false;
        if (stopping) break;
        terminalError = asked ? null : `OpenCode interrupted the turn${d.reason ? ` (${d.reason})` : ''}${lastError ? `: ${lastError}` : ''}`;
        settle();
        break;
      case 'session.reasoning.started':
        thinkStreamed = false;
        break;
      case 'session.reasoning.delta':
        think(d.delta);
        break;
      case 'session.reasoning.ended':
        if (!thinkStreamed) think(d.text);
        break;
      case 'session.text.started':
        if (!d.assistantMessageID) anonymousBlock++;
        startsAfterGap.add(keyOf(d));
        textStreamed = false;
        break;
      case 'session.text.delta':
        // A continuation after reconnect may be missing its middle. Keep the
        // known prefix and recover from the complete block rather than corrupt it.
        if (!streamHasGap || startsAfterGap.has(keyOf(d))) appendText(keyOf(d), d.delta);
        break;
      case 'session.text.ended':
        completeText(keyOf(d), d.text);
        break;
      case 'session.step.failed':
        lastError = d.error?.message || d.error?.type || 'OpenCode step failed';
        thinkStreamed = false;
        think(`OpenCode step failed: ${lastError}`);
        break;
      case 'session.retry.scheduled':
        lastError = d.error?.message || lastError;
        thinkStreamed = false;
        think(`OpenCode is retrying${lastError ? `: ${lastError}` : '.'}`);
        break;
      case 'session.tool.input.started':
      case 'session.tool.called':
      case 'session.tool.progress':
      case 'session.tool.success':
      case 'session.tool.failed':
        toolEvent(ev.type, d);
        break;
      case 'session.step.ended':
        if (d.tokens) contextTokens = (d.tokens.input || 0) + (d.tokens.cache?.read || 0);
        break;
      default:
        break;
    }
  };

  const serverUrl = new Promise((resolve, reject) => {
    let buf = '';
    const wait = setTimeout(() => reject(new Error('OpenCode server did not start in time')), START_TIMEOUT_MS);
    wait.unref();
    child.stdout.on('data', (d) => {
      if (buf === null) return;
      buf += d;
      const m = buf.match(/"url"\s*:\s*"(http:\/\/[^"]+)"/);
      if (!m) return;
      clearTimeout(wait);
      buf = null;
      resolve(m[1].replace(/\/$/, ''));
    });
  });

  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  child.stdin.on('error', () => {});
  child.on('error', (err) => { finish(`Could not start OpenCode: ${err.message}`); cleanup(); });
  child.on('close', (code) => {
    if (!stopping) finish(stderr.trim().slice(-600) || `OpenCode server exited with code ${code}`);
    cleanup();
  });

  (async () => {
    const base = await serverUrl;
    if (closed || stopping) return;
    client = serverClient(base, password);
    dropStream = await client.subscribe(onEvent, () => { void recoverStream(); });
    if (closed) { dropStream(); return; }

    let existing = null;
    if (resume) {
      const res = await client.call('GET', `/api/session/${encodeURIComponent(resume)}`);
      if (res.status === 200) existing = res.data;
      else if (res.status !== 404) throw new Error(`OpenCode could not reopen the session (HTTP ${res.status})`);
    }
    const directory = existing?.location?.directory || workdir;
    await waitForMcp(client, directory, mcpNames, () => closed || stopping, () => Date.now() - lastMcpEvent);
    if (closed || stopping) return;

    if (existing) {
      sessionId = existing.id;
      // A message left behind by a stopped or crashed turn would otherwise be answered now.
      await dropInbox();
      const changed = await client.call('POST', `/api/session/${sessionId}/model`, { model });
      if (changed.status < 200 || changed.status > 299) throw new Error(`OpenCode refused the model (HTTP ${changed.status})`);
      const messages = await client.call('GET', `/api/session/${sessionId}/message`);
      if (messages.status !== 200 || !Array.isArray(messages.data)) throw new Error('Could not read the existing OpenCode session');
      for (const message of messages.data) previousMessages.add(message.id);
    } else {
      const res = await client.call('POST', '/api/session', { model, location: { directory } });
      if (res.status !== 200 || !res.data?.id) throw new Error(`OpenCode could not create a session (HTTP ${res.status})`);
      sessionId = res.data.id;
    }
    if (closed || stopping) return;
    family.add(sessionId);
    out.push({ type: 'session', threadId: sessionId });

    // The local model serves one request at a time: wait for our turn on it before the first request goes out.
    if (lease) {
      const note = setTimeout(() => think('Waiting for the local model to be free…'), 1500);
      try {
        await lease.ready;
      } catch (err) {
        if (err instanceof ModelBusyError) { finish(err.message); return; }
        throw err;
      } finally {
        clearTimeout(note);
      }
      if (closed || stopping) return;
    }

    const text = !existing && systemPrompt ? `${systemPrompt}\n\n---\n\n${prompt}` : prompt;
    const res = await client.call('POST', `/api/session/${sessionId}/prompt`, { text, ...(files.length ? { files } : {}) });
    if (res.status !== 200) throw new Error(`OpenCode refused the message (HTTP ${res.status}): ${res.text.slice(0, 300)}`);
    markReady();
    if (!began && !closed) timer = setTimeout(() => finish('OpenCode accepted the message but never started on it'), BEGIN_TIMEOUT_MS);
  })().catch((err) => {
    if (!stopping) finish(stderr.trim().slice(-600) || err.message);
  });

  const events = (async function* () {
    try {
      yield* out.drain();
    } finally {
      if (!closed) { closed = true; shutdown(); }
    }
  })();

  return {
    events,

    answer: answerRequest,

    // 'steer' is read after the step in progress; 'queue' after the whole turn. True only once OpenCode has it.
    steer(text, delivery) {
      if (closed || stopping) return Promise.resolve(false);
      const task = (async () => {
        await ready;
        if (closed || stopping) return false;
        const res = await client.call('POST', `/api/session/${sessionId}/prompt`, { text, delivery: delivery === 'queue' ? 'queue' : 'steer' });
        if (res.status !== 200 || !res.data?.id) return false;
        if (!delivered.has(res.data.id)) pending.add(res.data.id);
        return true;
      })().catch(() => false);
      inflight.add(task);
      task.finally(() => inflight.delete(task));
      return task;
    },

    cancel() {
      if (closed || stopping) return;
      stopping = true;
      clearTimeout(timer);
      markReady();
      let unread = 0;
      (async () => {
        await Promise.allSettled([...inflight]);
        unread = pending.size;
        if (client && sessionId) {
          await dropInbox(1500);
          await client.call('POST', `/api/session/${sessionId}/interrupt`, undefined, 1500);
        }
      })().catch(() => {}).finally(() => finish(unread ? `Stopped. ${unreadNote(unread)}` : 'Stopped.'));
    },
  };
}

export function createOpenCodeRunner(spec) {
  return {
    id: spec.id,
    label: spec.label,
    baseUrl: spec.baseUrl,
    tier: spec.tier || 'local',
    contextCap: spec.contextCap || 48000,
    supportsSteer: true,

    // Search is opt-in for non-private turns. Pin the provider to avoid a provider-choice dialog.
    start({ prompt, cwd, systemPrompt, resume, mcpConfig, model, env = {}, attachments = [], nativeTools = true, webSearch = false, interactive = false, lease: leaseOption }) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-opencode-'));
      const configDir = path.join(tmpDir, 'opencode');
      fs.mkdirSync(configDir, { recursive: true });

      const baseUrl = spec.baseUrl || 'http://127.0.0.1:11434/v1';
      const targetModel = model || spec.model || 'local/default';
      const modelId = targetModel.includes('/') ? targetModel.split('/').slice(1).join('/') : targetModel;

      // One reservation of the local model for the whole run. A caller can hand in one it already took (the delegated
      // worker takes it first so it can say "busy" without starting anything); otherwise the run waits for its turn.
      const lease = leaseOption === false || spec.lease === false
        ? null
        : leaseOption || createLease({ baseUrl, holder: 'neon-opencode', job: `Neon - ${spec.label || 'OpenCode'}` });

      const mcp = {};
      for (const [name, cfg] of Object.entries(mcpConfig || {})) {
        if (cfg.transport === 'http') {
          mcp[name] = {
            type: 'remote',
            url: cfg.url,
            enabled: true,
            ...(cfg.headers && Object.keys(cfg.headers).length ? { headers: cfg.headers } : {}),
          };
        } else if (cfg.transport === 'stdio') {
          mcp[name] = {
            type: 'local',
            command: [cfg.command, ...(cfg.args || [])],
            enabled: true,
            ...(cfg.env ? { environment: cfg.env } : {}),
          };
        }
      }

      const ocConfig = {
        $schema: 'https://opencode.ai/config.json',
        provider: {
          local: {
            npm: '@ai-sdk/openai-compatible',
            name: spec.label || 'Local Model',
            options: {
              baseURL: baseUrl,
              apiKey: 'local',
              headerTimeout: false,
              ...(lease ? { headers: lease.headers } : {}),
            },
            models: {
              [modelId]: {
                name: modelId,
                attachment: true,
                modalities: { input: ['text', 'image'], output: ['text'] },
                limit: { context: spec.contextCap || 48000, output: 8192 },
              },
            },
          },
        },
        model: `local/${modelId}`,
        // Private turns get no web search at all (a query would carry their text off the machine).
        websearch: webSearch ? { provider: spec.webSearchProvider || DEFAULT_WEB_SEARCH_PROVIDER } : false,
        mcp,
        agents: {
          // Neon never shows OpenCode's session title, and writing one is a model call that goes ahead of the answer
          // on a model that serves one request at a time.
          title: { disabled: true },
          // Ordinary chat should answer directly and avoid retrying a failed tool indefinitely.
          ...(nativeTools === false ? {
            build: {
              mode: 'primary',
              system: 'Answer the user directly. Use the supplied MCP tools only when needed. After getting enough information, stop calling tools and give the answer. If a tool fails, explain the limitation instead of repeatedly retrying it.',
            },
          } : {}),
        },
        // Outside project scopes (nativeTools === false), deny host shell/file tools while keeping MCPs available.
        // Use current tool policies: legacy `permission.bash` misses the CLI's `shell` tool.
        policies: [
          // Background jobs have no person-facing answer channel.
          ...(interactive ? [] : ['question']),
          ...(nativeTools === false ? ['shell', 'bash', 'read', 'edit', 'write', 'glob', 'grep', 'webfetch', 'subagent'] : []),
          ...(webSearch ? [] : ['websearch']),
        ].map((resource) => ({ action: 'tool.use', resource, effect: 'deny' })),
      };
      const ocConfigPath = path.join(configDir, 'opencode.json');
      const workdir = path.resolve(cwd || process.cwd());
      const password = crypto.randomBytes(24).toString('base64url');
      let child;
      try {
        fs.writeFileSync(ocConfigPath, JSON.stringify(ocConfig, null, 2), { mode: 0o600 });
        child = spawn(spec.bin, ['serve', '--stdio', '--port', '0'], {
          cwd: workdir,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            ...process.env,
            ...env,
            OPENCODE_CONFIG: ocConfigPath,
            XDG_CONFIG_HOME: tmpDir,
            OPENCODE_SERVER_PASSWORD: password,
            OPENCODE_PASSWORD: password,
          },
        });
      } catch (err) {
        lease?.release(); // never leave the local model reserved for a run that did not start
        throw err;
      }

      return runTurn({
        child,
        password,
        workdir,
        resume,
        systemPrompt,
        prompt,
        files: (attachments || [])
          .filter((a) => a.kind === 'image' && a.path)
          .map((a) => ({ uri: pathToFileURL(a.path).href, name: a.name || path.basename(a.path) })),
        modelId,
        interactive,
        autoApprove: spec.autoApprove !== false,
        mcpNames: Object.keys(mcp),
        lease,
        cleanup: () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} },
      });
    },
  };
}
