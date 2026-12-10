import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Each turn gets its own private `opencode serve`. Server mode, unlike `opencode run`, streams thinking and replies as
// they are written and accepts a message for a turn that is already running. `--stdio` ties the server to our stdin
// pipe, so it cannot outlive Neon.

const START_TIMEOUT_MS = 30000;
const MCP_WAIT_MS = 8000;
const MCP_QUIET_MS = 400;
const BEGIN_TIMEOUT_MS = 60000;
const PICKUP_GRACE_MS = 15000;
const CALL_TIMEOUT_MS = 30000;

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

  const call = (method, route, body, timeout = CALL_TIMEOUT_MS) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request(base + route, {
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
    });
    req.setTimeout(timeout, () => req.destroy(new Error(`OpenCode did not answer ${method} ${route}`)));
    req.on('error', reject);
    req.end(data ?? undefined);
  });

  // This stream stays open for the whole turn. node:http sets no overall limit (fetch gives up after about 5 minutes).
  const subscribe = (onEvent, onClose) => new Promise((resolve, reject) => {
    const req = http.get(`${base}/api/event`, { agent: false, headers }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`OpenCode event stream returned HTTP ${res.statusCode}`));
        return;
      }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let end;
        while ((end = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, end);
          buf = buf.slice(end + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let ev;
            try { ev = JSON.parse(line.slice(5)); } catch { continue; }
            onEvent(ev);
          }
        }
      });
      res.on('error', () => {});
      res.on('close', onClose);
      resolve(() => req.destroy());
    });
    req.on('error', reject);
  });

  return { call, subscribe };
}

// MCP servers connect after the server starts. A prompt sent before then goes to the model without their tools. "Connected" is not enough:
// OpenCode lists a server's tools a moment later, and again when another server finishes connecting, so also wait until its MCP events go quiet.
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

function runTurn({ child, password, workdir, resume, systemPrompt, prompt, files, modelId, mcpNames, autoApprove, cleanup }) {
  const out = eventQueue();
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
  const family = new Set(); // this session and the subagent sessions under it
  const inflight = new Set(); // added messages still being posted
  const pending = new Set(); // added messages the server accepted but has not given to the model yet
  const delivered = new Set();
  const toolNames = new Map();
  const calledTools = new Set();
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });

  const shutdown = () => {
    dropStream?.();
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
    if (!pending.size) { finish(); return; }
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
    out.push({ type: 'text_delta', text: chunk });
  };

  const toolUse = (id, input) => {
    if (calledTools.has(id)) return;
    calledTools.add(id);
    out.push({ type: 'tool_use', id, name: toolNames.get(id) || 'tool', input });
  };

  const toolResult = (id, isError, output) => {
    toolUse(id);
    out.push({ type: 'tool_result', id, isError, output: String(output || '').slice(0, 1200) });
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

    if (ev.type === 'permission.asked') {
      client.call('POST', `/api/session/${owner}/permission/${d.id}/reply`, { decision: autoApprove ? 'once' : 'reject' }).catch(() => {});
      return;
    }
    // Nobody can fill in a form from here, so cancel it instead of waiting forever.
    if (ev.type === 'form.created') {
      client.call('DELETE', `/api/session/${owner}/form/${d.form.id}`).catch(() => {});
      return;
    }
    if (owner !== sessionId) return;

    switch (ev.type) {
      case 'session.execution.started':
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
        out.push({ type: 'error', message: d.error?.message || 'OpenCode could not finish the turn' });
        settle();
        break;
      case 'session.execution.interrupted':
        executing = false;
        if (stopping) break;
        out.push({ type: 'error', message: 'OpenCode interrupted the turn' });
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
        textStreamed = false;
        break;
      case 'session.text.delta':
        say(d.delta);
        break;
      case 'session.text.ended':
        if (!textStreamed) say(d.text);
        break;
      case 'session.tool.input.started':
        toolNames.set(d.id, d.name);
        calledTools.delete(d.id);
        break;
      case 'session.tool.called':
        toolUse(d.id, d.input);
        break;
      case 'session.tool.success':
        toolResult(d.id, false, (d.content || []).map((c) => c.text || '').join('\n'));
        break;
      case 'session.tool.failed':
        toolResult(d.id, true, d.error?.message);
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
    dropStream = await client.subscribe(onEvent, () => { if (!stopping) finish('Lost the connection to OpenCode'); });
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
      await client.call('POST', `/api/session/${sessionId}/model`, { model });
    } else {
      const res = await client.call('POST', '/api/session', { model, location: { directory } });
      if (res.status !== 200 || !res.data?.id) throw new Error(`OpenCode could not create a session (HTTP ${res.status})`);
      sessionId = res.data.id;
    }
    if (closed || stopping) return;
    family.add(sessionId);
    out.push({ type: 'session', threadId: sessionId });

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
    tier: spec.tier || 'local',
    contextCap: spec.contextCap || 48000,
    supportsSteer: true,

    start({ prompt, cwd, systemPrompt, resume, mcpConfig, model, env = {}, attachments = [], nativeTools = true }) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-opencode-'));
      const configDir = path.join(tmpDir, 'opencode');
      fs.mkdirSync(configDir, { recursive: true });

      const baseUrl = spec.baseUrl || 'http://127.0.0.1:11434/v1';
      const targetModel = model || spec.model || 'local/default';
      const modelId = targetModel.includes('/') ? targetModel.split('/').slice(1).join('/') : targetModel;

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
        mcp,
        // Ordinary chat should answer directly and avoid retrying a failed tool indefinitely.
        ...(nativeTools === false ? {
          agents: {
            build: {
              mode: 'primary',
              system: 'Answer the user directly. Use the supplied MCP tools only when needed. After getting enough information, stop calling tools and give the answer. If a tool fails, explain the limitation instead of repeatedly retrying it.',
            },
          },
        } : {}),
        // There is no way to answer a question dialog from Neon: the model asks in its reply instead.
        // Outside project scopes (nativeTools === false), deny host shell/file tools while keeping MCPs available.
        // Use current tool policies: legacy `permission.bash` misses the CLI's `shell` tool.
        policies: [
          'question',
          ...(nativeTools === false ? ['shell', 'bash', 'read', 'edit', 'write', 'glob', 'grep', 'webfetch', 'subagent'] : []),
        ].map((resource) => ({ action: 'tool.use', resource, effect: 'deny' })),
      };
      const ocConfigPath = path.join(configDir, 'opencode.json');
      fs.writeFileSync(ocConfigPath, JSON.stringify(ocConfig, null, 2), { mode: 0o600 });

      const workdir = path.resolve(cwd || process.cwd());
      const password = crypto.randomBytes(24).toString('base64url');
      const child = spawn(spec.bin, ['serve', '--stdio', '--port', '0'], {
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
        mcpNames: Object.keys(mcp),
        autoApprove: spec.autoApprove !== false,
        cleanup: () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} },
      });
    },
  };
}
