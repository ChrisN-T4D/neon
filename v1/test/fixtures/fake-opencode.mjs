#!/usr/bin/env node
// Stand-in for `opencode serve --stdio`, covering only what src/engines/opencode.mjs calls.
// A prompt containing HOLD keeps its turn running until an added message containing END has been read.
// With FAKE_MCP_LAG set it behaves like the real one: servers report "connected" shortly after a client subscribes,
// but their tools are only registered 250 ms later, and a prompt sent before then is answered "NO-TOOLS".
import fs from 'node:fs';
import http from 'node:http';

const auth = `Basic ${Buffer.from(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`).toString('base64')}`;
const mcpNames = Object.keys(JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, 'utf8')).mcp || {});
// A test can ask for the config this server was started with: the runner deletes its temp dir when the turn ends.
if (process.env.FAKE_OC_DUMP_CONFIG) fs.copyFileSync(process.env.OPENCODE_CONFIG, process.env.FAKE_OC_DUMP_CONFIG);
const sid = 'ses_fake';
const streams = new Set();
let inbox = [];
let running = false;
let nextId = 0;
let nextAssistant = 0;
const mode = process.env.FAKE_OC_MODE;
const messages = mode === 'resume' ? [{ id: 'old', type: 'assistant', content: [{ type: 'text', text: 'OLD ANSWER' }] }] : [];
const waits = new Set();
let disconnected = false;
const lag = Boolean(process.env.FAKE_MCP_LAG);
let mcpConnected = !lag;
let toolsRegistered = !lag;

const emit = (type, data = {}) => {
  const event = { type, data: { sessionID: sid, ...data } };
  const frame = mode === 'wire-format'
    ? JSON.stringify(event, null, 2).split('\n').map((line) => `data: ${line}`).join('\r\n') + '\r\n\r\n'
    : `data: ${JSON.stringify(event)}\n\n`;
  for (const res of streams) res.write(frame);
};
const say = (text) => {
  const id = `assistant_${++nextAssistant}`;
  messages.push({ id, type: 'assistant', content: [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text }] });
  if (mode === 'missing-text' || mode === 'disconnect-complete') return;
  const key = { assistantMessageID: id, ordinal: 0 };
  emit('session.text.started', key);
  emit('session.text.delta', { ...key, delta: mode === 'partial-text' ? text.slice(0, 3) : text });
  if (mode !== 'partial-text') emit('session.text.ended', { ...key, text });
};
const read = (item) => {
  inbox = inbox.filter((i) => i !== item);
  emit('session.inbox.delivered', { inboxID: item.id });
  say(`read ${item.delivery}: ${item.text}`);
};
const finish = () => {
  running = false;
  emit('session.execution.succeeded');
  const queued = inbox[0];
  if (queued) {
    running = true;
    emit('session.execution.started');
    read(queued);
    finish();
  }
  if (!running) { for (const wait of waits) wait(); waits.clear(); }
};

function prompt({ text, delivery }) {
  const item = { id: `msg_${++nextId}`, text, delivery };
  if (!running) {
    setImmediate(() => {
      running = true;
      emit('session.execution.started');
      emit('session.reasoning.started');
      emit('session.reasoning.delta', { delta: 'hmm' });
      if (mode === 'retry' || mode === 'failed') {
        emit('session.step.failed', { error: { message: 'upstream disconnected' } });
        emit('session.retry.scheduled', { error: { message: 'upstream disconnected' } });
      }
      if (mode === 'failed') {
        running = false;
        emit('session.execution.failed');
        return;
      }
      if (mode === 'permission') {
        emit('permission.asked', { id: 'perm1', permission: 'shell', patterns: ['echo hello'] });
        return;
      }
      if (mode === 'form') {
        emit('form.created', { form: { id: 'form1', sessionID: sid, fields: [
          { key: 'destination', type: 'string', title: 'Choose a destination', required: true, custom: true, options: [{ value: 'here', label: 'Here' }, { value: 'there', label: 'There' }] },
          { title: 'HIDDEN', hidden: true }, { title: 'EXTERNAL', type: 'external' },
        ] } });
        return;
      }
      if (mode === 'disconnect-partial') {
        const id = `assistant_${++nextAssistant}`;
        const key = { assistantMessageID: id, ordinal: 0 };
        messages.push({ id, type: 'assistant', content: [{ type: 'text', text: 'complete answer' }] });
        emit('session.text.started', key);
        emit('session.text.delta', { ...key, delta: 'comp' });
        for (const stream of streams) stream.end();
        setTimeout(() => {
          emit('session.text.delta', { ...key, delta: 'answer' });
          finish();
        }, 100);
        return;
      }
      if ((mode === 'disconnect' || mode === 'disconnect-complete' || mode === 'offline-complete') && !disconnected) {
        disconnected = true;
        for (const stream of streams) stream.end();
        setTimeout(() => { say('answer'); finish(); }, mode === 'disconnect-complete' ? 0 : 150);
        return;
      }
      if (!text.includes('HOLD')) {
        say(lag ? (toolsRegistered ? 'tools-ready' : 'NO-TOOLS') : 'answer');
        finish();
      }
    });
    return item;
  }
  inbox.push(item);
  setTimeout(() => {
    if (item.delivery === 'steer') read(item);
    if (item.text.includes('END')) finish();
  }, 20);
  return item;
}

const server = http.createServer(async (req, res) => {
  const reply = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data }));
  };
  if (req.headers.authorization !== auth) return reply(401, null);
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  const { pathname } = new URL(req.url, 'http://x');

  if (pathname === '/api/event') {
    if (mode === 'offline-complete' && disconnected) return reply(503, null);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': open\n\n');
    if (lag && !streams.size) {
      setTimeout(() => { mcpConnected = true; for (const name of mcpNames) emit('mcp.status.changed', { server: name }); }, 50);
      setTimeout(() => { toolsRegistered = true; }, 300);
    }
    streams.add(res);
    res.on('close', () => streams.delete(res));
    return;
  }
  if (pathname === '/api/mcp') return reply(200, mcpNames.map((name) => ({ name, status: { status: mcpConnected ? 'connected' : 'pending' } })));
  if (pathname === '/api/session' && req.method === 'POST') return reply(200, { id: sid });
  if (pathname === `/api/session/${sid}`) return reply(200, { id: sid });
  if (pathname === `/api/session/${sid}/message`) return reply(200, messages);
  // Real OpenCode 2.0.32 answers a model change with an empty 204.
  if (pathname === `/api/session/${sid}/model`) { res.writeHead(204); return res.end(); }
  if (pathname === `/api/experimental/session/${sid}/wait`) {
    if (!running) return reply(200, null);
    waits.add(() => reply(200, null));
    return;
  }
  if (pathname === `/api/session/${sid}/form/form1/reply`) {
    if (!body.answer?.destination) return reply(400, null);
    emit('form.replied', { id: 'form1', answer: body.answer });
    reply(204, null);
    say(`destination: ${body.answer.destination}`); finish(); return;
  }
  if (pathname === `/api/session/${sid}/permission/perm1/reply`) {
    if (!['once', 'reject'].includes(body.decision)) return reply(400, null);
    emit('permission.replied', { requestID: 'perm1', reply: body.decision });
    reply(204, null);
    say(`permission: ${body.decision}`); finish(); return;
  }
  if (pathname === `/api/session/${sid}/form/form1`) {
    running = false;
    emit('form.cancelled', { id: 'form1' });
    emit('session.execution.interrupted', { reason: 'form_cancelled' });
    return reply(200, null);
  }
  if (pathname === `/api/session/${sid}/prompt`) return reply(200, prompt(body));
  if (pathname === `/api/session/${sid}/inbox`) return reply(200, inbox);
  if (pathname.startsWith(`/api/session/${sid}/inbox/`)) {
    inbox = inbox.filter((i) => !pathname.endsWith(`/${i.id}`));
    return reply(200, null);
  }
  if (pathname === `/api/session/${sid}/interrupt`) {
    running = false;
    emit('session.execution.interrupted');
    return reply(200, null);
  }
  return reply(200, null);
});

server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}` })));
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
