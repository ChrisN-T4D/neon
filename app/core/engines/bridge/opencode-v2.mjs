#!/usr/bin/env node
// A private OpenCode 2 server for one Neon run. The engine agent owns this process;
// JSON lines on stdin carry steering, and JSON lines on stdout carry run events.
//
// Live output: the bridge follows OpenCode's event stream (GET /api/event) and forwards reply text, thinking and tool calls as they
// happen (opencode-events.mjs translates them). The wait endpoint stays the authority on when the turn is over, and the saved session
// is read at the end for the token count and for any reply text the stream did not deliver (it never connected, or dropped).
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createTranslator, createSseParser } from './opencode-events.mjs';

const send = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const password = randomBytes(24).toString('base64url');
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
let base, server, sessionID, accepting = true, readyResolve, readyReject;
const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
ready.catch(() => {});
const pendingSteers = new Set();
const translator = createTranslator();
let start;

async function api(method, path, body, timeout = 30000) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: { authorization, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: timeout ? AbortSignal.timeout(timeout) : undefined,
  });
  const raw = await response.text();
  let value; try { value = JSON.parse(raw); } catch { value = raw; }
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${String(raw).slice(0, 500)}`);
  return value?.data ?? value;
}

// OpenCode's wait endpoint sends nothing, not even headers, until the turn ends. Node's fetch (undici) abandons any response whose
// headers take over 5 minutes (headersTimeout 300 s, seen as "fetch failed" with http 499 in OpenCode's log), so every turn longer than
// 5 minutes died. node:http with its own agent has no such deadline; Neon's run watchdog (no output for 12 minutes) still bounds the turn.
function waitIdle() {
  return new Promise((resolve, reject) => {
    const req = request(`${base}/api/experimental/session/${sessionID}/wait`, { method: 'POST', headers: { authorization }, agent: false }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { if (raw.length < 4000) raw += chunk; });
      res.on('error', reject);
      res.on('end', () => (res.statusCode >= 200 && res.statusCode < 300 ? resolve() : reject(new Error(`POST wait: ${res.statusCode} ${raw.slice(0, 500)}`))));
    });
    req.on('error', reject);
    req.end();
  });
}

// Nothing may wait for a person inside OpenCode: Neon cannot show OpenCode's own question forms or permission prompts, so a turn that
// raised one would hang unseen. The question is already in the chat as text (the translator sent it); cancelling the form lets the turn
// end, and the person answers in their next message. A permission prompt is refused, as the Codex runner does.
function act(line) {
  const sid = encodeURIComponent(sessionID ?? '');
  if (line.kind === '_cancelForm') void api('DELETE', `/session/${sid}/form/${encodeURIComponent(line.id)}`).catch(() => {});
  else if (line.kind === '_rejectPermission') void api('POST', `/session/${sid}/permission/${encodeURIComponent(line.id)}/reply`, { decision: 'reject', message: 'Neon cannot show OpenCode permission prompts, so this was refused. Use the gateway tools instead.' }).catch(() => {});
}

// The event stream, over node:http for the same reason as waitIdle (undici's 5-minute body timeout; OpenCode sends a heartbeat every
// 15 s, but a stream must not depend on that). Resolves once OpenCode says `server.connected`, so nothing the prompt causes is missed;
// resolves null if the stream cannot be opened, and the run goes on without live output. A dropped stream is reopened a few times.
function openEvents() {
  let closed = false, current = null, drops = 0, connected;
  const firstConnect = new Promise((resolve) => { connected = resolve; });
  const connect = () => {
    if (closed) return;
    let over = false;
    const retry = () => {
      if (over) return; over = true;
      if (closed || !accepting) return connected(false);
      if (++drops > 5) return connected(false);
      setTimeout(connect, 500 * drops).unref();
    };
    const parse = createSseParser();
    current = request(`${base}/api/event`, { headers: { authorization, accept: 'text/event-stream' }, agent: false }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return retry(); }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        for (const ev of parse(chunk)) {
          if (ev?.type === 'server.connected') { connected(true); continue; }
          try { for (const line of translator.handle(ev)) (line.kind.startsWith('_') ? act(line) : send(line)); } catch {}
        }
      });
      res.on('end', retry);
      res.on('error', retry);
    });
    current.on('error', retry);
    current.end();
  };
  connect();
  const timer = setTimeout(() => connected(false), 5000); timer.unref();
  return firstConnect.then((ok) => {
    clearTimeout(timer);
    if (!ok) { closed = true; try { current?.destroy(); } catch {} return null; }
    return {
      // The wait reply comes a moment before the turn's last events: read on until OpenCode says the turn ended (bounded).
      async settle(ms = 5000) { const until = Date.now() + ms; while (translator.busy && Date.now() < until) await new Promise((r) => setTimeout(r, 25)); },
      close() { closed = true; try { current?.destroy(); } catch {} },
    };
  });
}

async function serve() {
  server = spawn('/opt/engines/bin/opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: start.cwd, env: { ...process.env, OPENCODE_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  await Promise.race([
    new Promise((resolve, reject) => {
      server.on('error', reject);
      server.on('close', (code) => reject(new Error(`OpenCode server exited (${code})`)));
      server.stdout.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/server listening on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) { base = match[1]; resolve(); }
        if (output.length > 16000) output = output.slice(-4000);
      });
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('OpenCode server startup timed out')), 30000)),
  ]);
  for (let i = 0; i < 40; i++) {
    try { await api('GET', '/info', undefined, 2000); return; } catch { await new Promise((r) => setTimeout(r, 150)); }
  }
  throw new Error('OpenCode server did not become ready');
}

async function main() {
  let events = null;
  try {
    await serve();
    events = await openEvents();
    if (start.resume) {
      try { await api('GET', `/session/${encodeURIComponent(start.resume)}`); sessionID = start.resume; }
      catch { throw new Error(`OpenCode session ${start.resume} could not be resumed`); }
    } else {
      const session = await api('POST', '/session', { location: { directory: start.cwd } });
      sessionID = session.id;
    }
    translator.setSession(sessionID);
    send({ kind: 'started', thread: sessionID, live: !!events });
    // This turn's images (the runner sends them only on the local model) go to OpenCode as data: URIs; it hands them to the model as image input.
    const files = (start.attachments ?? []).map((file) => ({ uri: `data:${file.mime};base64,${readFileSync(file.path).toString('base64')}`, name: file.name }));
    await api('POST', `/session/${sessionID}/prompt`, { text: start.prompt, ...(files.length ? { files } : {}), ...(start.model ? { model: start.model } : {}), delivery: 'steer' });
    readyResolve();
    do {
      await waitIdle();
      if (pendingSteers.size) await Promise.allSettled([...pendingSteers]);
    } while (pendingSteers.size);
    accepting = false;
    if (events) { await events.settle(); events.close(); }
    const end = translator.terminal;
    if (end?.type === 'failed') throw new Error(end.message);
    if (end?.type === 'interrupted' && !translator.asked) throw new Error(`OpenCode stopped the turn (${end.reason})`);
    const messages = await api('GET', `/session/${sessionID}/message`);
    const assistant = messages.filter((m) => m.type === 'assistant').sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0)).at(-1);
    if (!assistant && !translator.asked) throw new Error(translator.lastError ? `OpenCode gave no answer: ${translator.lastError}` : 'OpenCode completed without an assistant message');
    for (const part of assistant?.content ?? []) {
      if (part.type === 'text' && part.text?.trim() && !translator.said(part.text)) send({ kind: 'message', text: part.text });
      if (part.type === 'reasoning' && part.text?.trim() && !events) send({ kind: 'reasoning', text: part.text.slice(0, 6000) });
    }
    const t = assistant?.tokens;
    const tokens = (t?.input ?? 0) + (t?.output ?? 0) + (t?.cache?.read ?? 0);
    send({ kind: 'finished', tokens });
  } catch (error) {
    accepting = false; readyReject(error);
    send({ kind: 'error', message: String(error.message).slice(0, 800) });
  } finally {
    try { events?.close(); } catch {}
    try { server?.kill('SIGTERM'); } catch {}
    setTimeout(() => process.exit(), 250).unref();
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let command; try { command = JSON.parse(line); } catch { return; }
  if (command.type === 'start' && !start) { start = command; void main(); return; }
  if (command.type !== 'steer') return;
  if (!accepting) { send({ kind: 'steer.ack', id: command.id, accepted: false }); return; }
  const work = (async () => {
    try {
      await ready;
      if (!accepting) throw new Error('turn ended');
      await api('POST', `/session/${sessionID}/prompt`, { text: command.text, ...(start.model ? { model: start.model } : {}), delivery: 'steer' });
      send({ kind: 'steer.ack', id: command.id, accepted: true });
    } catch { send({ kind: 'steer.ack', id: command.id, accepted: false }); }
  })();
  pendingSteers.add(work);
  void work.finally(() => pendingSteers.delete(work));
});
