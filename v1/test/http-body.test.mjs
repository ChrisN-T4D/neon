import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readBodyBuffer, bodyTooLarge, MAX_JSON_BODY } from '../src/http-body.mjs';

// A server whose only job is to read the body with a small limit and report what happened.
async function withServer(limit, fn) {
  const srv = http.createServer(async (req, res) => {
    try {
      const buf = await readBodyBuffer(req, limit);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ length: buf.length }));
    } catch (err) {
      res.writeHead(err.status || 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${srv.address().port}`);
  } finally {
    await new Promise((r) => srv.close(r));
  }
}

test('readBodyBuffer returns a body at or under the limit', async () => {
  await withServer(1024, async (base) => {
    const res = await fetch(base, { method: 'POST', body: 'x'.repeat(1024) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { length: 1024 });
  });
});

test('readBodyBuffer answers an empty body with an empty buffer', async () => {
  await withServer(1024, async (base) => {
    const res = await fetch(base, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { length: 0 });
  });
});

test('readBodyBuffer answers 413 when the declared length is over the limit', async () => {
  await withServer(1024, async (base) => {
    const res = await fetch(base, { method: 'POST', body: 'x'.repeat(4096) });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /too large/);
  });
});

test('readBodyBuffer answers 413 for a chunked body that grows past the limit', async () => {
  await withServer(1024, async (base) => {
    // A stream has no content-length, so only the running count can catch it.
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 8; i += 1) controller.enqueue(new TextEncoder().encode('x'.repeat(512)));
        controller.close();
      },
    });
    const res = await fetch(base, { method: 'POST', body: stream, duplex: 'half' });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /too large/);
  });
});

test('bodyTooLarge names the limit in MB and carries status 413', () => {
  const err = bodyTooLarge(MAX_JSON_BODY);
  assert.equal(err.status, 413);
  assert.match(err.message, /32 MB/);
});
