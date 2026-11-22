// The parts of the tray app that do not need Electron, so a test can check them: reading the config, reading the node's log lines,
// and the restart backoff. CommonJS, because Electron's main process loads main.js that way.
const path = require('path');

const DEFAULTS = { hotkey: 'CommandOrControl+Alt+N', noteHotkey: 'CommandOrControl+Alt+J', node: true, extraOrigins: [] };

// Neon's address comes from the pairing (~/.neon-node/config.json, written by `agent.mjs pair`); tray.json beside it may override
// the hotkeys, turn the node off ("node": false), point at another node folder ("nodeDir"), or allow more origins in the windows
// (an sign-in page on another host, "extraOrigins"). The device token in config.json is never kept here.
function readTrayConfig(home, fs, env = {}) {
  const dir = path.join(home, '.neon-node');
  const json = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
  const paired = json('config.json'), tray = json('tray.json') ?? {};
  const url = String(env.NEON_URL || tray.url || paired?.url || '').replace(/\/$/, '') || null;
  let origin = null; try { if (url) origin = new URL(url).origin; } catch {}
  const extra = (Array.isArray(tray.extraOrigins) ? tray.extraOrigins : []).map((o) => { try { return new URL(o).origin; } catch { return null; } }).filter(Boolean);
  return {
    ...DEFAULTS, ...pick(tray, ['hotkey', 'noteHotkey', 'node']),
    url: origin ? url : null, paired: !!paired, name: paired?.name ?? null,
    nodeDir: typeof tray.nodeDir === 'string' && tray.nodeDir ? tray.nodeDir : path.join(home, 'neon-node'),
    allowedOrigins: origin ? [origin, ...extra] : extra,
  };
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

// The node prints "<iso time> connected to <url> as <name> paired node", "<iso time> disconnected: <why>" and "<iso time> stream ended".
function parseLinkLine(line) {
  const msg = String(line).trim().replace(/^\d{4}-\d\d-\d\dT\S+\s+/, '');
  if (/^connected( to |$)/.test(msg)) return { state: 'connected', detail: '' };
  if (msg.startsWith('disconnected:')) return { state: 'reconnecting', detail: msg.replace(/^disconnected:\s*/, '') };
  if (msg === 'stream ended') return { state: 'reconnecting', detail: 'stream ended' };
  return null;
}

// Restart backoff: 2 s, doubling to a minute; back to 2 s once a run had lasted five minutes.
const FIRST = 2000, MAX = 60000, SETTLED = 5 * 60 * 1000;
function nextDelay(delay, ranMs) { return ranMs > SETTLED ? FIRST : Math.min(Math.max(delay, FIRST), MAX); }
const grow = (delay) => Math.min(delay * 2, MAX);

const allowed = (origins, url) => { try { return origins.includes(new URL(url).origin); } catch { return false; } };

module.exports = { readTrayConfig, parseLinkLine, nextDelay, grow, allowed, FIRST, MAX };
