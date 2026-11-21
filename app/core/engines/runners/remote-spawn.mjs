// A child-process lookalike for an engine that runs in the `engines` container (see engines/agent.mjs). The runners call it exactly like
// child_process.spawn: stdout/stderr streams, stdin, kill(), 'close' and 'error'. Files the launch wants in place for this run (the engine's
// config, this turn's attachments) travel in opts.files: [{ path, keep? }] read here, or [{ path, b64, keep }] given inline.
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { readFileSync } from 'node:fs';

export function makeRemoteSpawn({ url, token, fetchImpl = fetch }) {
  const base = url.replace(/\/$/, ''), auth = { authorization: `Bearer ${token}` };
  return function remoteSpawn(bin, args, opts = {}) {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = undefined; child.exitCode = null; child.signalCode = null;
    let id = null, ended = false, closed = false; const pending = []; let chain = Promise.resolve();
    const post = (path, payload, headers = {}) => { chain = chain.then(() => fetchImpl(`${base}${path}`, { method: 'POST', headers: { ...auth, ...headers }, body: payload }).catch(() => {})); return chain; };
    const flush = () => { if (!id) return; while (pending.length) { const { data, end } = pending.shift(); post(`/stdin/${id}`, data, end ? { 'x-end': '1' } : {}); } };
    const wantStdin = Array.isArray(opts.stdio) ? opts.stdio[0] === 'pipe' : true;
    child.stdin = new Writable({
      write(chunk, _enc, cb) { pending.push({ data: chunk, end: false }); flush(); cb(); },
      final(cb) { pending.push({ data: Buffer.alloc(0), end: true }); ended = true; flush(); cb(); },
    });
    child.stdin.on('error', () => {});
    const finish = (code, signal) => { if (closed) return; closed = true; child.exitCode = code; child.signalCode = signal; child.stdout.end(); child.stderr.end(); setImmediate(() => child.emit('close', code, signal)); };
    child.kill = (signal = 'SIGTERM') => { if (closed) return false; if (id) post(`/kill/${id}`, JSON.stringify({ signal }), { 'content-type': 'application/json' }); else child._killEarly = signal; return true; };

    const env = { ...(opts.env ?? {}) }; const files = (opts.files ?? []).map((f) => ({ path: f.path, keep: !!f.keep, b64: f.b64 ?? readFileSync(f.path).toString('base64') }));
    const spec = { bin, args, env, cwd: opts.cwd, files, stdin: wantStdin };
    (async () => {
      let r;
      try { r = await fetchImpl(`${base}/spawn`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(spec) }); }
      catch (e) { child.emit('error', Object.assign(new Error(`the engines container is not answering (${e.message})`), { code: 'ENGINES_DOWN' })); return finish(1, null); }
      if (!r.ok) { let msg = `${r.status}`; try { msg = (await r.json()).error ?? msg; } catch {} child.emit('error', new Error(`the engines container refused to start ${bin}: ${msg}`)); return finish(1, null); }
      let buf = ''; const dec = new TextDecoder();
      try {
        for await (const chunk of r.body) {
          buf += dec.decode(chunk, { stream: true }); let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line) continue;
            const m = JSON.parse(line);
            if (m.t === 'start') { id = m.id; flush(); if (child._killEarly) child.kill(child._killEarly); }
            else if (m.t === 'o') child.stdout.write(Buffer.from(m.d, 'base64'));
            else if (m.t === 'e') child.stderr.write(Buffer.from(m.d, 'base64'));
            else if (m.t === 'x') { if (m.error) child.emit('error', new Error(m.error)); return finish(m.code ?? 1, m.signal ?? null); }
          }
        }
        finish(1, null); // the stream ended without an exit record: the engines container went away
      } catch (e) { child.stderr.write(`\n[engines connection lost: ${e.message}]\n`); finish(1, null); }
    })();
    void ended;
    return child;
  };
}

export async function engineStatus({ url, token, fetchImpl = fetch, timeoutMs = 4000 }) {
  try { const r = await fetchImpl(`${url.replace(/\/$/, '')}/status`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) }); return r.ok ? await r.json() : null; } catch { return null; }
}
