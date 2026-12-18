#!/usr/bin/env node
// A second Neon, run from this working tree, so a change can be tried before it reaches the real one.
// It has its own config and data folders, so it never touches the real chats, memory, phone, devices or credentials.
//
//   node tools/dev-copy.mjs --init                  create the folders and the hand-off key, then stop (nothing is started)
//   node tools/dev-copy.mjs                         run the copy in the foreground (Ctrl-C stops it)
//
//   --port <n>      port to listen on (default 8901; NEON_DEV_PORT)
//   --self <url>    the address you open the copy at, e.g. http://<this machine>:8901 (NEON_DEV_SELF). Without it the copy
//                   listens on this machine only, with no sign-in.
//   --from <url>    the real Neon you sign in at (NEON_DEV_FROM). Default: the origin of auth.redirectUri in the real config.
//   --home <dir>    where the copy keeps its config/, data/ and hand-off key (NEON_DEV_HOME; default ~/.local/share/neon-dev)
//   --host <addr>   address to bind (default 0.0.0.0 with --self, otherwise 127.0.0.1)
//
// Sign-in: the copy has no identity-provider login of its own. A signed-out browser is sent to the real Neon, which
// (if it lists this copy under auth.handoff.copies, with the same key file) hands back a one-minute, single-use ticket for
// this address only. The key is created once in <home>/handoff.key (mode 0600) and is never printed.
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const V1_DIR = resolve(HERE, '..', 'v1');
const REAL_CONFIG = join(V1_DIR, 'config');

// What the real config reaches outside Neon with. The copy leaves these out, so a test chat cannot write to the real memory vault,
// ring the phone gateway, drive a device, or call a household service.
export const OUTSIDE_KEYS = ['memory', 'phone', 'devices', 'brief', 'health', 'office', 'writing', 'money', 'maintenanceUrl'];

// Config files copied from the real install when present (else from the .example file). The MCP list and the credentials are not
// carried over: the copy starts with the example MCPs and no credentials.
const COPIED = ['engines', 'pages', 'projects'];
const DEFAULT_FILES = ['soul.default.md', 'tool-narration.default.json', 'dictation.default.json', 'home-replies.default.json'];

export function originOf(value) {
  try {
    const u = new URL(String(value || ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : '';
  } catch {
    return '';
  }
}

export function parseArgs(argv, env = {}) {
  const out = { init: false, port: Number(env.NEON_DEV_PORT) || 8901, self: env.NEON_DEV_SELF || '', from: env.NEON_DEV_FROM || '', home: env.NEON_DEV_HOME || '', host: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--init') out.init = true;
    else if (a === '--port') out.port = Number(val());
    else if (a === '--self') out.self = val();
    else if (a === '--from') out.from = val();
    else if (a === '--home') out.home = val();
    else if (a === '--host') out.host = val();
    else throw new Error(`unknown option ${a}`);
  }
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) throw new Error('--port must be a port number');
  return out;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

function seed(name, realDir, dest) {
  if (existsSync(dest)) return false;
  const real = join(realDir, name);
  const example = join(realDir, name.replace(/\.json$/, '.example.json'));
  const src = existsSync(real) ? real : existsSync(example) ? example : '';
  if (!src) return false;
  copyFileSync(src, dest);
  return true;
}

// Creates <home>/config and <home>/data, seeds what is missing, and rewrites the copy's neon.json for this port and address.
// Safe to run again: existing files other than neon.json are left alone, and the key is kept.
export function prepareHome({ home, port, self = '', from = '', host = '', realConfigDir = REAL_CONFIG }) {
  const configDir = join(home, 'config');
  const dataDir = join(home, 'data');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  for (const f of COPIED) seed(`${f}.json`, realConfigDir, join(configDir, `${f}.json`));
  seed('mcps.example.json', realConfigDir, join(configDir, 'mcps.json'));
  for (const f of DEFAULT_FILES) seed(f, realConfigDir, join(configDir, f));

  const real = readJson(join(realConfigDir, 'neon.json'), null) || readJson(join(realConfigDir, 'neon.example.json'), {});
  const neon = { ...real, port, host: host || (self ? '0.0.0.0' : '127.0.0.1') };
  for (const k of OUTSIDE_KEYS) delete neon[k];

  const selfOrigin = originOf(self);
  if (self && !selfOrigin) throw new Error('--self must be an http or https address');
  const fromOrigin = originOf(from) || originOf(real.auth?.redirectUri);
  const keyFile = join(home, 'handoff.key');
  if (selfOrigin) {
    if (!fromOrigin) throw new Error('--from is needed: the real Neon you sign in at');
    if (fromOrigin === selfOrigin) throw new Error('--self and --from are the same address; the copy must have its own');
    if (!existsSync(keyFile)) {
      writeFileSync(keyFile, randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
    }
    chmodSync(keyFile, 0o600);
    const allowed = Array.isArray(real.auth?.allowed) && real.auth.allowed.length ? real.auth.allowed : [real.owner?.user || ''].filter(Boolean);
    neon.auth = { enabled: true, allowed, handoff: { from: fromOrigin, self: selfOrigin, secretFile: keyFile } };
  } else {
    neon.auth = { enabled: false };
  }
  writeFileSync(join(configDir, 'neon.json'), JSON.stringify(neon, null, 2) + '\n');
  return { configDir, dataDir, keyFile: selfOrigin ? keyFile : '', selfOrigin, fromOrigin: selfOrigin ? fromOrigin : '', host: neon.host };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), process.env);
  const home = resolve(opts.home || join(homedir(), '.local', 'share', 'neon-dev'));
  const prep = prepareHome({ home, port: opts.port, self: opts.self, from: opts.from, host: opts.host });

  if (opts.init) {
    console.log(`Dev copy folders are ready in ${home}`);
    if (prep.keyFile) {
      console.log(`Hand-off key file: ${prep.keyFile}`);
      console.log(`To let the real Neon hand out tickets for ${prep.selfOrigin}, its neon.json needs under "auth":`);
      console.log(`  "handoff": { "copies": ["${prep.selfOrigin}"], "secretFile": "${prep.keyFile}" }`);
    } else {
      console.log('No --self given: the copy will listen on this machine only, with no sign-in.');
    }
    return;
  }

  const { createNeonApp } = await import(pathToFileURL(join(V1_DIR, 'src', 'server.mjs')).href);
  // quotaPollMs 0: the copy does not poll the engines' quotas. Scheduled jobs are switched off so it cannot repeat the real Neon's.
  const app = createNeonApp({ configDir: prep.configDir, dataDir: prep.dataDir, port: opts.port, host: prep.host, quotaPollMs: 0 });
  app.schedules.runNow = async () => ({ skipped: true });
  const { port, host } = await app.start();
  console.log(`Neon dev copy listening on ${host}:${port} (config and data in ${home})`);
  console.log(prep.selfOrigin ? `Open it at ${prep.selfOrigin}; sign-in comes from ${prep.fromOrigin}` : 'No sign-in: reachable from this machine only.');
  const stop = async () => {
    try { await app.stop(); } finally { process.exit(0); }
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error(`dev-copy: ${err.message}`);
    process.exit(1);
  });
}
