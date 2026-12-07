import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function readNum(filePath) {
  try {
    const v = Number(fs.readFileSync(filePath, 'utf8').trim());
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

function readDisk() {
  try {
    const out = execFileSync('df', ['-h', os.homedir()], { timeout: 1500, encoding: 'utf8' });
    const line = out.trim().split('\n').pop() || '';
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 5) {
      return { size: parts[1], used: parts[2], avail: parts[3], pct: parts[4] };
    }
  } catch {}
  return null;
}

function readAmdGpu() {
  try {
    const drmDir = '/sys/class/drm';
    if (!fs.existsSync(drmDir)) return null;
    let best = null;
    for (const entry of fs.readdirSync(drmDir)) {
      if (!/^card\d+$/.test(entry)) continue;
      const dev = path.join(drmDir, entry, 'device');
      const vramTotal = readNum(path.join(dev, 'mem_info_vram_total'));
      if (!vramTotal) continue;
      const vramUsed = readNum(path.join(dev, 'mem_info_vram_used')) || 0;
      const busyPct = readNum(path.join(dev, 'gpu_busy_percent'));
      let tempC = null;
      const hwmonBase = path.join(dev, 'hwmon');
      if (fs.existsSync(hwmonBase)) {
        for (const h of fs.readdirSync(hwmonBase)) {
          const t = readNum(path.join(hwmonBase, h, 'temp1_input'));
          if (t != null) {
            tempC = Math.round(t / 1000);
            break;
          }
        }
      }
      const rec = {
        card: entry,
        vramTotalGb: Math.round((vramTotal / 1073741824) * 10) / 10,
        vramUsedGb: Math.round((vramUsed / 1073741824) * 10) / 10,
        busyPct,
        tempC,
      };
      if (!best || rec.vramTotalGb > best.vramTotalGb) best = rec;
    }
    return best;
  } catch {
    return null;
  }
}

async function probeQuick(url, timeoutMs = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    return { ok: res.status < 500, detail: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, detail: err.message };
  } finally {
    clearTimeout(timer);
  }
}

export async function collectLabStatus({ registry, router, nodeHub, memoryClient, serviceProxy, localModel = {}, phoneConfig = {}, mcpServers = {} }) {
  const host = {
    hostname: os.hostname(),
    uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
    loadAvg: os.loadavg().map((n) => Math.round(n * 100) / 100),
    memTotalGb: Math.round((os.totalmem() / 1073741824) * 10) / 10,
    memUsedGb: Math.round(((os.totalmem() - os.freemem()) / 1073741824) * 10) / 10,
    disk: readDisk(),
  };

  const gpu = readAmdGpu();
  const baseUrl = (localModel.baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/$/, '');
  const phoneUrl = (phoneConfig.gatewayUrl || 'http://127.0.0.1:11410').replace(/\/$/, '');
  const blenderUrl = mcpServers?.blender?.url || '';

  const [localRes, memHealth, writingHealth, moneyHealth, phoneProbe, blenderProbe] = await Promise.all([
    (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2000);
      try {
        const res = await fetch(`${baseUrl}/models`, { signal: ctrl.signal });
        if (!res.ok) return { ok: false, baseUrl, models: [] };
        const data = await res.json();
        return { ok: true, baseUrl, models: (data.data || []).map((m) => m.id) };
      } catch {
        return { ok: false, baseUrl, models: [] };
      } finally {
        clearTimeout(timer);
      }
    })(),
    memoryClient.health(),
    serviceProxy.writingHealth(),
    serviceProxy.moneyHealth(),
    probeQuick(`${phoneUrl}/mcp`, 1500),
    blenderUrl ? probeQuick(blenderUrl, 1000) : Promise.resolve(null),
  ]);

  const routerMap = new Map(router.snapshot().map((r) => [r.id, r]));
  const engines = registry.list().map((e) => {
    const r = routerMap.get(e.id) || {};
    return {
      id: e.id,
      label: e.label,
      tier: e.tier,
      bin: e.bin || null,
      resolvedBin: e.status?.bin || e.bin || null,
      enabled: e.enabled !== false,
      ready: Boolean(e.status?.ready),
      version: e.status?.version || null,
      turnsUsed: r.turnsUsed || 0,
      cooldownRemainingMs: r.cooldownRemainingMs || 0,
    };
  });

  const services = [
    { id: 'memq', label: 'memq', ok: Boolean(memHealth.memq?.ok), detail: memHealth.memq?.url },
    { id: 'qmd', label: 'qmd', ok: Boolean(memHealth.qmd?.ok), detail: memHealth.qmd?.url },
    { id: 'phone', label: 'Phone GW', ok: Boolean(phoneProbe.ok), detail: phoneUrl },
    { id: 'writing', label: 'Writing', ok: Boolean(writingHealth.writing?.ok), detail: writingHealth.writing?.url },
    { id: 'grader', label: 'Grader', ok: Boolean(writingHealth.grader?.ok), detail: writingHealth.grader?.url },
    ...(moneyHealth.glance?.url ? [{ id: 'money', label: 'Money Glance', ok: Boolean(moneyHealth.glance?.ok), detail: moneyHealth.glance?.url }] : []),
    ...(blenderProbe ? [{ id: 'blender', label: 'Blender PC', ok: Boolean(blenderProbe.ok), detail: blenderUrl }] : []),
  ];

  return {
    ts: new Date().toISOString(),
    host,
    gpu,
    localLlm: { ...localRes, label: localModel.label || 'Local Model' },
    engines,
    devices: nodeHub.list(),
    services,
  };
}
