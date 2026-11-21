#!/usr/bin/env node
// The `browser` container: a headless Chromium that Neon drives over a WebSocket. It holds no files, tokens or sign-ins of Neon's.
// The path of the socket is a random secret (NEON_BROWSER_TOKEN_FILE), so only Neon can connect.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
const token = readFileSync(process.env.NEON_BROWSER_TOKEN_FILE || '/run/secrets/browser/token', 'utf8').trim();
if (token.length < 20) { console.error('browser token too short'); process.exit(2); }
const server = await chromium.launchServer({ host: '0.0.0.0', port: Number(process.env.NEON_BROWSER_PORT || 3000), wsPath: `/${token}`, headless: true,
  args: ['--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking', '--no-first-run'] });
console.log(`browser server ready on port ${new URL(server.wsEndpoint()).port}`);
process.on('SIGTERM', async () => { await server.close(); process.exit(0); });
