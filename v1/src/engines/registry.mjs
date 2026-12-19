import { engineDriver, engineCapabilities } from './capabilities.mjs';
import { createStructuredCliRunner } from './structured-cli.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { CONFIG_DIR, readJson, writeJsonAtomic } from '../config.mjs';
import { createClaudeRunner } from './claude.mjs';
import { createAgyRunner } from './agy.mjs';
import { createOpenCodeRunner } from './opencode.mjs';
import { createGenericCliRunner } from './generic-cli.mjs';

const execFileAsync = promisify(execFile);

const KNOWN_CLIS = [
  { id: 'claude', binName: 'claude', label: 'Claude Code', driver: 'claude', tier: 'frontier', contextCap: 125000 },
  { id: 'agy', binName: 'agy', label: 'Antigravity', driver: 'agy', tier: 'frontier', contextCap: 125000 },
  { id: 'opencode', binName: 'opencode', label: 'OpenCode (Local)', driver: 'opencode', tier: 'local', contextCap: 48000, model: 'local/default' },
  { id: 'gemini', binName: 'gemini', label: 'Gemini CLI', driver: 'gemini', tier: 'frontier', contextCap: 125000, argsTemplate: ['-p', '{prompt}'] },
  { id: 'codex', binName: 'codex', label: 'Codex CLI', driver: 'codex', tier: 'frontier', contextCap: 125000, argsTemplate: ['exec', '{prompt}'] },
  { id: 'qwen', binName: 'qwen', label: 'Qwen Code CLI', driver: 'qwen', tier: 'local', contextCap: 48000, argsTemplate: ['-p', '{prompt}'] },
];

const SEARCH_DIRS = [
  path.join(os.homedir(), '.local', 'bin'),
  '/usr/local/bin',
  '/usr/bin',
  ...(process.env.PATH ? process.env.PATH.split(':') : []),
];

export function findBinary(nameOrPath) {
  if (!nameOrPath) return null;
  if (nameOrPath.includes('/')) {
    try {
      fs.accessSync(nameOrPath, fs.constants.X_OK);
      return nameOrPath;
    } catch {
      return null;
    }
  }
  const seen = new Set();
  for (const dir of SEARCH_DIRS) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const full = path.join(dir, nameOrPath);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch {
      // continue
    }
  }
  return null;
}

export function probeVersion(binPath) {
  try {
    const out = execFileSync(binPath, ['--version'], {
      timeout: 3000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, XDG_CONFIG_HOME: '/tmp/neon1-probe-xdg' },
    }).trim();
    return out.split('\n')[0].slice(0, 80);
  } catch {
    return null;
  }
}

// A subscription CLI is only usable when it is signed in. `installed` says the
// binary is there; this says the login behind it still works, so the engine
// picker can show "needs sign-in" instead of offering a CLI that fails on send.
export function probeCliAuth(binPath, driver = 'claude') {
  if (!binPath) return null;
  if (driver !== 'claude') return null;
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY) {
    return { loggedIn: true, method: 'env' };
  }
  let out = '';
  try {
    out = execFileSync(binPath, ['auth', 'status', '--json'], {
      timeout: 6000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, XDG_CONFIG_HOME: '/tmp/neon1-probe-xdg' },
    }).trim();
  } catch (err) {
    // A signed-out CLI exits non-zero but still prints its status json.
    out = (err?.stdout || '').trim();
  }
  if (!out) return null;
  try {
    const j = JSON.parse(out);
    return {
      loggedIn: Boolean(j.loggedIn),
      method: j.authMethod || null,
      expiresAt: j.loginExpiresAt || null,
    };
  } catch {
    return null;
  }
}

export async function probeOpenAIEndpoint(baseUrl, timeoutMs = 2500) {
  if (!baseUrl) return { ok: false, models: [], error: 'no baseUrl' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, { signal: ctrl.signal });
    if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}` };
    const data = await res.json();
    const models = Array.isArray(data?.data) ? data.data.map((m) => m.id) : [];
    return { ok: true, models };
  } catch (err) {
    return { ok: false, models: [], error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

export class EngineRegistry {
  constructor({ configDir = CONFIG_DIR, localModel = {} } = {}) {
    this.configDir = configDir;
    this.filePath = path.join(configDir, 'engines.json');
    this.localModel = localModel;
    this.engines = {};
    this.status = {};
    this.modelCache = new Map(); // engineId -> { at, models }
    this.load();
  }

  load() {
    const raw = readJson(this.filePath, { engines: {} });
    this.engines = raw.engines || {};
    return this.engines;
  }

  save() {
    writeJsonAtomic(this.filePath, { engines: this.engines });
  }

  async scan({ registerDiscovered = false } = {}) {
    const discovered = [];
    const seenIds = new Set(Object.keys(this.engines));

    // Check configured engines first
    for (const [id, spec] of Object.entries(this.engines)) {
      const binPath = findBinary(spec.bin || id);
      const installed = Boolean(binPath);
      const version = installed ? probeVersion(binPath) : null;
      const auth = installed ? probeCliAuth(binPath, spec.driver || 'claude') : null;
      let endpoint = null;
      if (spec.baseUrl || spec.tier === 'local') {
        const url = spec.baseUrl || this.localModel.baseUrl;
        endpoint = await probeOpenAIEndpoint(url);
      }
      this.status[id] = {
        id,
        installed,
        bin: binPath || spec.bin,
        version,
        auth,
        enabled: spec.enabled !== false,
        tier: spec.tier || 'frontier',
        driver: spec.driver || 'generic',
        endpoint,
        ready: installed && spec.enabled !== false && (!endpoint || endpoint.ok) && auth?.loggedIn !== false,
      };
    }

    // Auto-detect other known CLIs installed on this machine
    for (const k of KNOWN_CLIS) {
      if (seenIds.has(k.id)) continue;
      const binPath = findBinary(k.binName);
      if (!binPath) continue;
      const version = probeVersion(binPath);
      const entry = {
        id: k.id,
        label: k.label,
        driver: k.driver,
        bin: binPath,
        tier: k.tier,
        enabled: false,
        autoApprove: true,
        contextCap: k.contextCap,
        ...(k.model ? { model: k.model } : {}),
        ...(k.argsTemplate ? { argsTemplate: k.argsTemplate } : {}),
        discovered: true,
      };
      discovered.push({ ...entry, version });
      if (registerDiscovered) {
        this.engines[k.id] = entry;
      }
    }

    if (registerDiscovered && discovered.length > 0) this.save();
    return { configured: Object.values(this.status), discovered };
  }

  addEngine(spec) {
    if (!spec?.id) throw new Error('Engine id is required');
    const id = spec.id.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    if (this.engines[id]) throw new Error(`Engine already exists: ${id}`);
    const binPath = findBinary(spec.bin || id) || spec.bin || id;
    const entry = {
      id,
      label: spec.label || id,
      driver: spec.driver || (['claude', 'agy', 'opencode', 'codex', 'gemini', 'qwen'].includes(id) ? id : 'generic'),
      bin: binPath,
      tier: spec.tier || 'frontier',
      enabled: spec.enabled !== false,
      autoApprove: spec.autoApprove !== false,
      contextCap: spec.contextCap || (spec.tier === 'local' ? 48000 : 125000),
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.baseUrl ? { baseUrl: spec.baseUrl } : {}),
      ...(spec.argsTemplate ? { argsTemplate: spec.argsTemplate } : {}),
      ...(spec.notes ? { notes: spec.notes } : {}),
      ...(spec.routing ? { routing: spec.routing } : {}),
      ...(spec.structuredOutput === false ? { structuredOutput: false } : {}),
    };
    this.engines[id] = entry;
    this.save();
    return entry;
  }

  setEnabled(id, enabled) {
    return this.updateEngine(id, { enabled: Boolean(enabled) });
  }

  updateEngine(id, patch = {}) {
    const eng = this.engines[id];
    if (!eng) throw new Error(`Unknown engine: ${id}`);
    if (patch.routing && typeof patch.routing === 'object') eng.routing = { ...eng.routing, ...patch.routing };
    if (typeof patch.structuredOutput === 'boolean') eng.structuredOutput = patch.structuredOutput;
    if (typeof patch.enabled === 'boolean') eng.enabled = patch.enabled;
    // "Approve for me": the runner passes its CLI's skip-permissions flag. createRunner() reads
    // this per run, so a change applies to the next run without a restart.
    if (typeof patch.autoApprove === 'boolean') eng.autoApprove = patch.autoApprove;
    if (typeof patch.model === 'string') {
      const m = patch.model.trim();
      if (m) eng.model = m;
      else delete eng.model;
    }
    if (typeof patch.baseUrl === 'string' && patch.baseUrl.trim()) {
      eng.baseUrl = patch.baseUrl.trim();
    }
    this.save();
    return eng;
  }

  async availableModels(id) {
    const spec = this.engines[id];
    if (!spec) return [];
    const now = Date.now();
    const cached = this.modelCache.get(id);
    if (cached && now - cached.at < 10 * 60_000) return cached.models;

    let models = [];
    if (spec.driver === 'claude' || id === 'claude') {
      models = [
        { id: 'sonnet', label: 'Sonnet (default balance)' },
        { id: 'opus', label: 'Opus (deepest reasoning)' },
        { id: 'haiku', label: 'Haiku (fastest)' },
      ];
    } else if (spec.driver === 'opencode' || spec.tier === 'local') {
      const url = spec.baseUrl || this.localModel.baseUrl;
      const probe = await probeOpenAIEndpoint(url, 2500);
      models = (probe.models || []).map((m) => ({ id: `local/${m}`, label: m }));
    } else if (spec.driver === 'agy' || id === 'agy') {
      try {
        const bin = findBinary(spec.bin || 'agy') || spec.bin || 'agy';
        const { stdout } = await execFileAsync(bin, ['models'], { timeout: 6000, maxBuffer: 1024 * 1024 });
        const clean = String(stdout || '').replace(/\r[^\n]*\r/g, '\n').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
        for (const rawLine of clean.split('\n')) {
          const line = rawLine.replace(/^[^\w-]+/, '').trim();
          const m = line.match(/^([a-z0-9][a-z0-9._-]{2,})(?:\t+|\s{2,})(.+)$/);
          if (m) models.push({ id: m[1], label: m[2].trim() });
        }
      } catch {
        models = [];
      }
    }

    this.modelCache.set(id, { at: now, models });
    return models;
  }

  list() {
    return Object.values(this.engines).map((spec) => ({
      ...spec,
      capabilities: engineCapabilities(spec),
      status: this.status[spec.id] || null,
    }));
  }

  getSpec(id) {
    return this.engines[id] || null;
  }

  createRunner(id) {
    const spec = this.engines[id];
    if (!spec) throw new Error(`Unknown engine: ${id}`);
    const resolvedBin = findBinary(spec.bin || id) || spec.bin;
    const fullSpec = {
      ...spec,
      bin: resolvedBin,
      baseUrl: spec.baseUrl || this.localModel.baseUrl,
    };
    const driver = engineDriver(spec);
    let runner;
    switch (driver) {
      case 'claude':
        runner = createClaudeRunner(fullSpec); break;
      case 'agy':
        runner = createAgyRunner(fullSpec); break;
      case 'opencode':
        runner = createOpenCodeRunner(fullSpec); break;
      case 'codex': case 'gemini': case 'qwen':
        runner = createStructuredCliRunner(fullSpec, driver); break;
      default:
        runner = createGenericCliRunner(fullSpec);
    }
    runner.capabilities = engineCapabilities(spec);
    return runner;
  }
}
