import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectLocalRunner, createThreadStore } from '../core/engines/runners/direct-local.mjs';

const reply = (value, status = 200) => ({ ok: status === 200, status, json: async () => value });
const tool = (name, args = {}, id = 'call-1') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const catalog = { tools: [{ name: 'read_file', description: 'read', inputSchema: { type: 'object' } }] };
async function collect(run) { const events = []; for await (const event of run.events) events.push(event); return events; }
function make(responses) {
  const seen = [], threads = new Map();
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body); seen.push({ url, body });
    if (body.method === 'tools/list') return reply({ result: catalog });
    if (body.method === 'tools/call') return reply({ result: responses.shift() });
    return reply({ choices: [{ message: responses.shift() }] });
  };
  return { seen, threads, runner: new DirectLocalRunner({ baseUrl: 'http://local/v1', model: 'model', gatewayUrl: 'http://gateway/mcp', gatewayToken: 'test', fetchImpl, threads }) };
}

test('direct runner calls the gateway and continues the same thread', async () => {
  const s = make([{ role: 'assistant', tool_calls: [tool('read_file', { path: '/a' })] },
    { content: [{ type: 'text', text: 'file contents' }] }, { content: 'Here is the file.' }, { content: 'Next answer.' }]);
  const first = await collect(s.runner.start({ prompt: 'read it', systemPrompt: 'instructions', dataClass: 'student' }));
  assert.deepEqual(first.map((e) => e.type), ['run.started', 'tool.call', 'tool.result', 'message', 'run.finished']);
  assert.ok(first.every((e) => e.actor.class === 'local' && e.dataClass === 'student'));
  assert.equal(s.seen.find((x) => x.body.method === 'tools/call').body.params.name, 'read_file');
  const thread = first[0].data.thread;
  const second = await collect(s.runner.start({ prompt: 'next', resume: thread, dataClass: 'student' }));
  assert.equal(second.at(-1).type, 'run.finished');
  const requests = s.seen.filter((x) => x.url.endsWith('/chat/completions'));
  assert.equal(requests.at(-1).body.messages.at(-1).content, 'next');
  assert.ok(requests.at(-1).body.messages.some((m) => m.role === 'tool'));
});

test('unknown tools are rejected before any gateway action', async () => {
  const s = make([{ tool_calls: [tool('missing')] }]);
  const events = await collect(s.runner.start({ prompt: 'test' }));
  assert.equal(events.at(-1).type, 'run.error');
  assert.equal(s.seen.filter((x) => x.body.method === 'tools/call').length, 0);
});

test('an approval stops the remaining calls and leaves a resumable transcript', async () => {
  const s = make([{ tool_calls: [tool('read_file', {}, 'first'), tool('read_file', {}, 'second')] },
    { content: [{ type: 'text', text: 'Proposed. The user sees a card and the shell will carry it out only if they approve.' }] }]);
  const events = await collect(s.runner.start({ prompt: 'test' }));
  assert.equal(events.at(-1).type, 'run.finished');
  assert.equal(s.seen.filter((x) => x.body.method === 'tools/call').length, 1);
  const messages = s.threads.get(events[0].data.thread);
  assert.equal(messages.find((m) => m.tool_calls).tool_calls.length, 1);
  assert.equal(messages.at(-1).role, 'assistant');
});

test('local failure ends with an error and never calls a cloud service', async () => {
  const calls = [];
  const runner = new DirectLocalRunner({ baseUrl: 'http://local/v1', model: 'model', gatewayUrl: 'http://gateway/mcp', gatewayToken: 'test',
    fetchImpl: async (url, opts) => { calls.push(url); return url.includes('gateway') ? reply({ result: catalog }) : reply({}, 503); } });
  const events = await collect(runner.start({ prompt: 'private', dataClass: 'student' }));
  assert.equal(events.at(-1).type, 'run.error');
  assert.deepEqual(calls, ['http://gateway/mcp', 'http://local/v1/chat/completions']);
});

test('a missing resumed thread fails closed', () => {
  const s = make([]);
  assert.throws(() => s.runner.start({ prompt: 'test', resume: 'missing' }), /unavailable/);
});

test('malformed arguments fail before any gateway action', async () => {
  const bad = tool('read_file'); bad.function.arguments = '{';
  const s = make([{ tool_calls: [bad] }]);
  const events = await collect(s.runner.start({ prompt: 'test' }));
  assert.equal(events.at(-1).type, 'run.error');
  assert.equal(s.seen.filter((x) => x.body.method === 'tools/call').length, 0);
});

test('cancelling aborts an in-flight local request', async () => {
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const runner = new DirectLocalRunner({ baseUrl: 'http://local/v1', model: 'model', gatewayUrl: 'http://gateway/mcp', gatewayToken: 'test',
    fetchImpl: async (url, opts) => {
      if (url.includes('gateway')) return reply({ result: catalog });
      started();
      return new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
    } });
  const run = runner.start({ prompt: 'test' });
  await ready; run.cancel();
  const events = await collect(run);
  assert.equal(events.at(-1).type, 'run.finished');
  assert.equal(events.at(-1).data.reason, 'cancelled');
});

test('gateway approval wording stops subsequent tool calls', async () => {
  const s = make([{ tool_calls: [tool('read_file', {}, 'one'), tool('read_file', {}, 'two')] },
    { content: [{ type: 'text', text: "This needs the user's approval, so I put it on a card. End your turn now; the result will arrive as their next message once they decide. Do not claim it is done." }] }]);
  const events = await collect(s.runner.start({ prompt: 'test' }));
  assert.equal(events.at(-1).type, 'run.finished');
  assert.equal(s.seen.filter((x) => x.body.method === 'tools/call').length, 1);
});

test('thread store survives reopening and keeps files private', () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-direct-'));
  try {
    const id = '12345678-1234-1234-1234-123456789abc';
    createThreadStore(dir).set(id, [{ role: 'user', content: 'private' }]);
    assert.equal(statSync(join(dir, id + '.json')).mode & 0o777, 0o600);
    assert.equal(createThreadStore(dir).get(id)[0].content, 'private');
    assert.throws(() => createThreadStore(dir).get('../escape'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('student requests use direct local without OpenCode and never fall back to cloud', async () => {
  const { route } = await import('../core/engines/router.mjs');
  const available = { 'direct-local': true, opencode: false, 'claude-code': true, codex: true };
  const result = route({ text: 'student grades', heldStudent: true, available, privateRunner: 'direct-local' });
  assert.equal(result.runner, 'direct-local');
  assert.equal(result.klass, 'local');
  const refused = route({ text: 'student grades', heldStudent: true, available: { ...available, 'direct-local': false }, privateRunner: 'direct-local' });
  assert.equal(refused.refused, true);
  assert.equal(refused.runner, undefined);
});

test('direct runner reaches the real MCP route with local identity', async () => {
  const { createServer } = await import('node:http');
  const { mcpRoutes } = await import('../core/server/routes/mcp.mjs');
  let caller;
  const gateway = { list: () => [{ name: 'read_file', description: 'read', inputSchema: { type: 'object' } }],
    has: (name) => name === 'read_file',
    call: async (name, args, who) => { caller = who; return { text: 'safe example' }; } };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    if (req.headers.authorization !== 'Bearer test') { res.writeHead(401); res.end(); return; }
    await mcpRoutes({ gateway, json: (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); },
      body: async () => request, publish: () => true }, { req, res, parts: ['mcp', 'shell'], who: { kind: 'agent', user: 'directlocal', class: 'local' } });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    let modelCalls = 0;
    const gatewayUrl = `http://127.0.0.1:${server.address().port}/mcp/shell`;
    const runner = new DirectLocalRunner({ baseUrl: 'http://fake-model/v1', model: 'model', gatewayUrl, gatewayToken: 'test',
      fetchImpl: async (url, opts) => url === gatewayUrl ? fetch(url, opts) : reply({ choices: [{ message: modelCalls++ ? { content: 'done' } : { tool_calls: [tool('read_file')] } }] }) });
    const events = await collect(runner.start({ prompt: 'read', dataClass: 'student' }));
    assert.equal(events.at(-1).type, 'run.finished');
    assert.equal(caller.class, 'local');
    assert.equal(caller.user, 'directlocal');
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('factory exposes direct local even if the OpenCode container is unavailable', async () => {
  const { buildChatRunners } = await import('../core/engines/runners.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'neon-factory-'));
  try {
    const rr = buildChatRunners({ home: dir, dataDir: dir, cwd: join(dir, 'cwd'), cfgDir: dir,
      localModel: { baseUrl: 'http://local/v1', model: 'model', runner: 'direct' },
      shellMcp: { url: 'http://gateway/mcp', tokens: { claude: 'c', codex: 'd', opencode: 'o', directlocal: 'l' } },
      engines: { status: null, spawn: () => { throw new Error('not used'); } } });
    assert.equal(rr.info[0].id, 'direct-local');
    assert.equal(rr.info[0].ok, true);
    assert.equal(rr.info.find((r) => r.id === 'opencode').ok, false);
    assert.equal(rr.factories['direct-local']().id, 'direct-local');
    assert.equal(rr.info[0].attach, 'vision');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('direct runner sends image attachments as OpenAI image_url data URIs and ignores non-image attachments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neon-direct-img-'));
  try {
    const imgPath = join(dir, 'shot.png'), png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(imgPath, png);
    const s = make([{ content: 'I see the image.' }]);
    const events = await collect(s.runner.start({
      prompt: 'what is in this image?',
      attachments: [{ kind: 'image', name: 'shot.png', mime: 'image/png', path: imgPath }, { kind: 'pdf', name: 'doc.pdf', mime: 'application/pdf', path: join(dir, 'doc.pdf') }],
    }));
    assert.equal(events.at(-1).type, 'run.finished');
    const req = s.seen.find((x) => x.url.endsWith('/chat/completions'));
    assert.deepEqual(req.body.messages.at(-1), {
      role: 'user',
      content: [
        { type: 'text', text: 'what is in this image?' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
      ],
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
