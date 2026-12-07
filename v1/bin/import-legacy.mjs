#!/usr/bin/env node
/**
 * Safe one-shot importer from running legacy Neon container (`neon-side-login-neon-1`) into Neon 1.0.
 * Never prints secret values — only prints names and counts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CONFIG_DIR, DATA_DIR, readJson, writeJsonAtomic } from '../src/config.mjs';
import { TokenStore } from '../src/tokens/store.mjs';
import { SoulHomeStore } from '../src/soul/store.mjs';

const CONTAINER = process.env.LEGACY_NEON_CONTAINER || 'neon-side-login-neon-1';

function readContainerFile(containerPath) {
  return execFileSync('docker', ['exec', CONTAINER, 'cat', containerPath], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

// 1. Import saved tokens (write-only 0600 files; zero secret values printed)
const tokenStore = new TokenStore({ dataDir: DATA_DIR });
let importedTokens = [];
try {
  const rawTok = JSON.parse(readContainerFile('/home/neon/.config/neon/saved-tokens.json'));
  const map = rawTok.tokens || rawTok;
  for (const [name, entry] of Object.entries(map)) {
    const val = typeof entry === 'string' ? entry : (entry?.value || entry?.token || entry?.secret || '');
    if (!val) continue;
    try {
      tokenStore.set(name, val);
      importedTokens.push(name);
    } catch {}
  }
} catch (err) {
  console.error('Token import skipped:', err.message);
}

// 2. Import schedules & watches from jobs.json
const schedPath = path.join(DATA_DIR, 'schedules.json');
let importedSchedules = 0;
try {
  const rawJobs = JSON.parse(readContainerFile('/home/neon/.local/share/neon/jobs.json'));
  const list = Array.isArray(rawJobs) ? rawJobs : Object.values(rawJobs.jobs || rawJobs);
  const existing = readJson(schedPath, { items: [] }).items || [];
  const byId = new Map(existing.map((i) => [i.id, i]));

  for (const j of list) {
    if (!j || !j.id) continue;
    const everyMin = Number(j.everyMin) || (j.cron ? 360 : 60);
    const prompt = j.prompt || j.question || (j.target ? `Check ${j.kind || 'watch'} target ${j.target}` : `Run maintenance task: ${j.name || j.kind}`);
    byId.set(j.id, {
      id: j.id,
      name: j.name || j.id,
      kind: j.kind || 'prompt',
      cron: j.cron || null,
      target: j.target || null,
      prompt,
      everyMin,
      scope: 'main',
      engine: 'opencode',
      paused: Boolean(j.paused),
      lastRunAt: j.lastRun || null,
      lastStatus: j.status || null,
      lastSnippet: j.detail || '',
      createdAt: j.createdAt || new Date().toISOString(),
    });
    importedSchedules++;
  }
  writeJsonAtomic(schedPath, { items: [...byId.values()] });
} catch (err) {
  console.error('Schedule import skipped:', err.message);
}

// 3. Import all canonical projects from legacy projects.json (preserving existing Neon 1.0 previewUrl & mcps)
const projPath = path.join(CONFIG_DIR, 'projects.json');
let importedProjects = [];
try {
  const rawProjs = JSON.parse(readContainerFile('/home/neon/.local/share/neon/projects.json'));
  const legacyList = Array.isArray(rawProjs)
    ? rawProjs
    : Array.isArray(rawProjs.projects)
      ? rawProjs.projects
      : Object.values(rawProjs.projects || rawProjs);

  const cur = readJson(projPath, { projects: [] }).projects || [];
  const curById = new Map(cur.map((p) => [p.id, p]));

  const defaultMcps = {
    neon: ['blender', 'pc_node'],
  };

  const merged = [];
  const seen = new Set();
  for (const lp of legacyList) {
    if (!lp || !lp.id || !lp.home?.path) continue;
    seen.add(lp.id);
    const prev = curById.get(lp.id);
    merged.push({
      id: lp.id,
      name: lp.name || lp.id,
      path: lp.home.path,
      status: lp.status || 'active',
      previewUrl: prev?.previewUrl || '',
      mcps: prev?.mcps?.length ? prev.mcps : (defaultMcps[lp.id] || []),
      localOnly: Boolean(prev?.localOnly ?? lp.local),
      description: prev?.description || lp.note || '',
    });
    importedProjects.push(lp.id);
  }
  for (const p of cur) {
    if (!seen.has(p.id)) merged.push(p);
  }
  writeJsonAtomic(projPath, { projects: merged });
} catch (err) {
  console.error('Project import skipped:', err.message);
}

// 4. Import Soul / persona.md only if Neon 1.0 does not already have a soul.md
const soulHome = new SoulHomeStore({ dataDir: DATA_DIR });
let soulImported = false;
try {
  const soulPath = path.join(DATA_DIR, 'soul.md');
  if (!fs.existsSync(soulPath) || process.argv.includes('--with-soul')) {
    const persona = readContainerFile('/home/neon/.config/neon/persona.md');
    if (persona.trim()) {
      soulHome.setSoul(persona);
      soulImported = true;
    }
  }
} catch {}

// 5. Import paired physical devices from legacy nodes.json (preserves SHA-256 tokenHash, skips Docker worker nodes)
const nodesPath = path.join(DATA_DIR, 'nodes.json');
const SKIP_NODE_IDS = new Set(['workspace', 'sandbox', 'sandbox-net']);
let importedDevices = [];
try {
  const rawNodes = JSON.parse(readContainerFile('/home/neon/.local/share/neon/nodes.json'));
  const curNodes = readJson(nodesPath, { nodes: {} }).nodes || {};
  for (const [id, n] of Object.entries(rawNodes || {})) {
    if (!n || !id || SKIP_NODE_IDS.has(id)) continue;
    if (curNodes[id]) continue;
    curNodes[id] = {
      id: n.id || id,
      hostname: n.hostname || id,
      platform: n.platform || 'unknown',
      tokenHash: n.tokenHash || '',
      pairedAt: n.createdAt ? Date.parse(n.createdAt) || Date.now() : Date.now(),
      lastSeen: n.lastSeen ? Date.parse(n.lastSeen) || Date.now() : Date.now(),
      meta: {
        ...(n.os ? { os: n.os } : {}),
        ...(n.version ? { version: n.version } : {}),
        ...(n.shell ? { shell: n.shell } : {}),
        ...(Array.isArray(n.caps) ? { caps: n.caps } : {}),
      },
    };
    importedDevices.push(id);
  }
  writeJsonAtomic(nodesPath, { nodes: curNodes });
} catch (err) {
  console.error('Device import skipped:', err.message);
}

// 6. Wire imported token names into mcps.json for blender and lab_registry
try {
  const mcpsPath = path.join(CONFIG_DIR, 'mcps.json');
  const mcps = readJson(mcpsPath, { servers: {} });
  if (mcps.servers?.blender && importedTokens.includes('blender-mcp')) {
    mcps.servers.blender.tokenName = 'blender-mcp';
  }
  if (mcps.servers?.lab_registry && importedTokens.includes('lab-registry')) {
    mcps.servers.lab_registry.tokenName = 'lab-registry';
  }
  writeJsonAtomic(mcpsPath, mcps);
} catch {}

console.log(JSON.stringify({
  importedTokensCount: importedTokens.length,
  importedTokenNames: importedTokens,
  importedSchedules,
  importedProjectsCount: importedProjects.length,
  importedProjects,
  importedDevices,
  soulImported,
}, null, 2));
