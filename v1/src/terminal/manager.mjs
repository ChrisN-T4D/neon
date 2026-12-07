import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { findBinary } from '../engines/registry.mjs';

const ALLOWED_KEYS = new Set(['C-c', 'C-d', 'C-l', 'C-z', 'Escape', 'Tab', 'Up', 'Down', 'Left', 'Right', 'PPage', 'NPage', 'Enter', 'BSpace']);

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function waitTcp(port, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) return reject(new Error(`ttyd on :${port} did not become ready`));
        setTimeout(attempt, 80);
      });
    };
    attempt();
  });
}

/**
 * Per-project persistent terminal manager backed by host `ttyd` + `tmux`.
 * Each project gets its own persistent tmux session (`neon1-<projectId>`) rooted in its canonical repo path.
 */
export class TerminalManager {
  constructor({ projectRegistry }) {
    this.projectRegistry = projectRegistry;
    this.instances = new Map(); // key -> { port, child, cwd, session }
  }

  async ensure(projectId = 'main') {
    const key = String(projectId || 'main').replace(/[^a-zA-Z0-9_-]/g, '-');
    const existing = this.instances.get(key);
    if (existing && existing.child.exitCode === null) {
      return existing;
    }

    const ttydBin = findBinary('/usr/local/bin/ttyd') || findBinary('ttyd');
    if (!ttydBin) throw new Error('ttyd binary not found on host');
    const tmuxBin = findBinary('/usr/bin/tmux') || findBinary('tmux');

    const proj = key !== 'main' ? this.projectRegistry.get(key) : null;
    const cwd = proj && fs.existsSync(proj.path) ? proj.path : os.homedir();
    const basePath = `/term/${encodeURIComponent(key)}/raw`;
    const tmuxSession = `neon1-${key}`;
    const port = await getFreePort();

    if (tmuxBin) {
      // Ensure persistent tmux session exists with touch-friendly mouse scrolling enabled
      try {
        execFileSync(tmuxBin, ['has-session', '-t', tmuxSession], { stdio: 'ignore' });
      } catch {
        try {
          execFileSync(tmuxBin, ['new-session', '-d', '-s', tmuxSession, '-c', cwd], { stdio: 'ignore' });
        } catch {}
      }
      try {
        execFileSync(tmuxBin, ['set-option', '-t', tmuxSession, 'mouse', 'on'], { stdio: 'ignore' });
        execFileSync(tmuxBin, ['set-option', '-t', tmuxSession, 'history-limit', '10000'], { stdio: 'ignore' });
        execFileSync(tmuxBin, ['set-option', '-t', tmuxSession, 'status', 'off'], { stdio: 'ignore' });
      } catch {}
    }

    const shellArgs = tmuxBin
      ? [tmuxBin, 'attach-session', '-t', tmuxSession]
      : [process.env.SHELL || '/bin/bash'];

    const args = [
      '-i', '127.0.0.1',
      '-p', String(port),
      '-b', basePath,
      '-W',
      '-t', 'fontSize=14',
      '-t', 'theme={"background":"#0e1118","foreground":"#e7eaf2"}',
      ...shellArgs,
    ];

    const child = spawn(ttydBin, args, {
      cwd,
      stdio: 'ignore',
      env: { ...process.env, TERM: 'xterm-256color' },
    });

    const rec = { key, port, child, cwd, tmuxSession, basePath };
    this.instances.set(key, rec);
    child.once('exit', () => {
      if (this.instances.get(key) === rec) this.instances.delete(key);
    });

    await waitTcp(port);
    return rec;
  }

  parseProjectKey(pathname) {
    // Matches /term/<projectId>/... or /term/...
    const m = pathname.match(/^\/term\/([^/?#]+)(?:\/|$)/);
    if (m) {
      const candidate = decodeURIComponent(m[1]);
      if (this.projectRegistry.get(candidate)) return candidate;
    }
    return 'main';
  }

  async proxyHttp(req, res, urlObj) {
    const key = this.parseProjectKey(urlObj.pathname);
    try {
      const rec = await this.ensure(key);
      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: rec.port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${rec.port}` },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
        }
      );
      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'text/plain' });
          res.end(`Terminal error: ${err.message}`);
        }
      });
      req.pipe(proxyReq);
    } catch (err) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end(`Terminal unavailable: ${err.message}`);
    }
  }

  async proxyUpgrade(req, socket, head) {
    const urlObj = new URL(req.url || '/term/', 'http://localhost');
    const key = this.parseProjectKey(urlObj.pathname);
    try {
      const rec = await this.ensure(key);
      const upstream = net.connect(rec.port, '127.0.0.1', () => {
        const hdrs = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i];
          const v = k.toLowerCase() === 'host' ? `127.0.0.1:${rec.port}` : req.rawHeaders[i + 1];
          hdrs.push(`${k}: ${v}`);
        }
        upstream.write(hdrs.join('\r\n') + '\r\n\r\n');
        if (head && head.length) upstream.write(head);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      upstream.on('error', () => { try { socket.destroy(); } catch {} });
      socket.on('error', () => { try { upstream.destroy(); } catch {} });
    } catch {
      try { socket.destroy(); } catch {}
    }
  }

  async sendKeys(projectId, { text = '', enter = false, key = '' } = {}) {
    const rec = await this.ensure(projectId || 'main');
    const tmuxBin = findBinary('/usr/bin/tmux') || findBinary('tmux');
    if (!tmuxBin) throw new Error('tmux not installed');

    if (key) {
      if (!ALLOWED_KEYS.has(key)) throw new Error(`Unsupported key: ${key}`);
      execFileSync(tmuxBin, ['send-keys', '-t', rec.tmuxSession, key], { timeout: 2000, stdio: 'ignore' });
      return { ok: true, key };
    }
    if (text) {
      execFileSync(tmuxBin, ['send-keys', '-t', rec.tmuxSession, '-l', String(text)], { timeout: 2000, stdio: 'ignore' });
      if (enter) {
        execFileSync(tmuxBin, ['send-keys', '-t', rec.tmuxSession, 'Enter'], { timeout: 2000, stdio: 'ignore' });
      }
      return { ok: true, sent: true };
    }
    return { ok: false };
  }

  stopAll() {
    for (const rec of this.instances.values()) {
      try { rec.child.kill('SIGTERM'); } catch {}
    }
    this.instances.clear();
  }
}
