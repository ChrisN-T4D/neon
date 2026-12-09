#!/usr/bin/env node
// Stand-in for `opencode serve --stdio`, covering only what src/engines/opencode.mjs calls.
// A prompt containing HOLD keeps its turn running until an added message containing END has been read.
// With FAKE_MCP_LAG set it behaves like the real one: servers report "connected" shortly after a client subscribes,
// but their tools are only registered 250 ms later, and a prompt sent before then is answered "NO-TOOLS".
import fs from 'node:fs';
import http from 'node:http';

const auth = `Basic ${Buffer.from(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`).toString('base64')}`;
const mcpNames = Object.keys(JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, 'utf8')).mcp || {});
const sid = 'ses_fake';
const streams = new Set();
let inbox = [];
let running = false;
let nextId = 0;
const lag = Boolean(process.env.FAKE_MCP_LAG);
let mcpConnected = !lag;
let toolsRegistered = !lag;

const emit = (type, data = {}) => {
  for (const res of streams) res.write(`data: ${JSON.stringify({ type, data: { sessionID: sid, ...data } })}\n\n`);
};
const say = (text) => {
  emit('session.text.started');
  emit('session.text.delta', { delta: text });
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
};

function prompt({ text, delivery }) {
  const item = { id: `msg_${++nextId}`, text, delivery };
  if (!running) {
    setImmediate(() => {
      running = true;
      emit('session.execution.started');
      emit('session.reasoning.started');
      emit('session.reasoning.delta', { delta: 'hmm' });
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
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': open\n\n');
    if (lag && !streams.size) {
      setTimeout(() => { mcpConnected = true; for (const name of mcpNames) emit('mcp.status.changed', { server: name }); }, 50);
      setTimeout(() => { toolsRegistered = true; }, 300);
    }
    streams.add(res);
    return;
  }
  if (pathname === '/api/mcp') return reply(200, mcpNames.map((name) => ({ name, status: { status: mcpConnected ? 'connected' : 'pending' } })));
  if (pathname === '/api/session' && req.method === 'POST') return reply(200, { id: sid });
  if (pathname === `/api/session/${sid}`) return reply(200, { id: sid });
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
