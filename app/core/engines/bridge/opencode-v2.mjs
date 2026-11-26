#!/usr/bin/env node
// A private OpenCode 2 server for one Neon run. The engine agent owns this process;
// JSON lines on stdin carry steering, and JSON lines on stdout carry run events.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';

const send = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const password = randomBytes(24).toString('base64url');
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
let base, server, sessionID, accepting = true, readyResolve, readyReject;
const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
ready.catch(() => {});
const pendingSteers = new Set();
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
  try {
    await serve();
    if (start.resume) {
      try { await api('GET', `/session/${encodeURIComponent(start.resume)}`); sessionID = start.resume; }
      catch { throw new Error(`OpenCode session ${start.resume} could not be resumed`); }
    } else {
      const session = await api('POST', '/session', { location: { directory: start.cwd } });
      sessionID = session.id;
    }
    send({ kind: 'started', thread: sessionID });
    await api('POST', `/session/${sessionID}/prompt`, { text: start.prompt, ...(start.model ? { model: start.model } : {}), delivery: 'steer' });
    readyResolve();
    do {
      await api('POST', `/experimental/session/${sessionID}/wait`, undefined, 0);
      if (pendingSteers.size) await Promise.allSettled([...pendingSteers]);
    } while (pendingSteers.size);
    accepting = false;
    const messages = await api('GET', `/session/${sessionID}/message`);
    const assistant = messages.filter((m) => m.type === 'assistant').sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0)).at(-1);
    if (!assistant) throw new Error('OpenCode completed without an assistant message');
    for (const part of assistant.content ?? []) {
      if (part.type === 'text' && part.text?.trim()) send({ kind: 'message', text: part.text });
      if (part.type === 'reasoning' && part.text?.trim()) send({ kind: 'reasoning', text: part.text.slice(0, 6000) });
    }
    const t = assistant.tokens;
    const tokens = (t?.input ?? 0) + (t?.output ?? 0) + (t?.cache?.read ?? 0);
    send({ kind: 'finished', tokens });
  } catch (error) {
    accepting = false; readyReject(error);
    send({ kind: 'error', message: String(error.message).slice(0, 800) });
  } finally {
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
