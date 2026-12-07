#!/usr/bin/env node
import { CONFIG_DIR, loadConfig } from '../src/config.mjs';
import { createNeonApp } from '../src/server.mjs';

const app = createNeonApp({ configDir: CONFIG_DIR, port: 0, host: '127.0.0.1' });
await app.start();
const base = `http://127.0.0.1:${app.server.address().port}`;

try {
  const [health, phone, writing, money] = await Promise.all([
    fetch(`${base}/api/health`).then((r) => r.json()),
    fetch(`${base}/api/phone/status`).then((r) => r.json()),
    fetch(`${base}/api/writing/health`).then((r) => r.json()),
    fetch(`${base}/api/money/health`).then((r) => r.json()),
  ]);

  console.log('=== Neon 1.0 Live Service Smoke Check ===');
  for (const e of health.engines) {
    const ep = e.status?.endpoint ? ` | llama-swap: ${e.status.endpoint.ok ? `OK (${e.status.endpoint.models.join(', ')})` : e.status.endpoint.error}` : '';
    console.log(`Engine ${e.id.padEnd(9)}: ${e.status?.ready ? 'READY' : 'CHECK'} (${e.status?.version || 'n/a'}${ep})`);
  }
  console.log(`Memory memq    : ${health.memory.memq.ok ? 'CONNECTED' : `OFFLINE (${health.memory.memq.error || 'err'})`}`);
  console.log(`Memory qmd     : ${health.memory.qmd.ok ? 'CONNECTED' : `OFFLINE (${health.memory.qmd.error || 'err'})`}`);
  console.log(`Phone gateway  : ${phone.ok ? 'CONNECTED' : `OFFLINE (${phone.error || 'err'})`}`);
  console.log(`Writing (:8790): ${writing.writing.ok ? 'CONNECTED' : `OFFLINE (${writing.writing.error || 'err'})`}`);
  console.log(`Grader  (:8096): ${writing.grader.ok ? 'CONNECTED' : `OFFLINE (${writing.grader.error || 'err'})`}`);
  console.log(`Money Glance   : ${money.glance.ok ? 'CONNECTED' : `OFFLINE (${money.glance.error || 'err'})`}`);
} finally {
  await app.stop();
}
