#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, CONFIG_DIR, writeJsonAtomic } from '../src/config.mjs';
import { EngineRegistry } from '../src/engines/registry.mjs';
import { ProjectRegistry } from '../src/projects/registry.mjs';
import { createNeonApp } from '../src/server.mjs';

const args = process.argv.slice(2);
const cmd = args[0] || 'help';

function parseFlags(list) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = list[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

async function main() {
  if (cmd === 'setup') {
    const { flags } = parseFlags(args.slice(1));
    const files = ['neon', 'engines', 'mcps', 'pages', 'projects'];
    let created = 0;
    for (const f of files) {
      const dst = path.join(CONFIG_DIR, `${f}.json`);
      const src = path.join(CONFIG_DIR, `${f}.example.json`);
      if (!fs.existsSync(dst) && fs.existsSync(src)) {
        fs.copyFileSync(src, dst);
        created++;
      }
    }
    const cfg = loadConfig(CONFIG_DIR);
    if (flags.owner) {
      cfg.neon.owner = { user: String(flags.owner).toLowerCase().replace(/[^a-z0-9_-]/g, ''), name: String(flags.owner) };
    } else if (!cfg.neon.owner?.name || cfg.neon.owner.name === 'Owner') {
      const u = os.userInfo().username || 'owner';
      cfg.neon.owner = { user: u, name: u.charAt(0).toUpperCase() + u.slice(1) };
    }
    if (flags['local-url']) cfg.neon.localModel.baseUrl = String(flags['local-url']);
    if (flags['local-model']) {
      cfg.neon.localModel.model = String(flags['local-model']);
      cfg.neon.localModel.briefModel = String(flags['local-model']);
    }
    writeJsonAtomic(path.join(CONFIG_DIR, 'neon.json'), cfg.neon);
    const reg = new EngineRegistry({ localModel: cfg.neon.localModel });
    const scan = await reg.scan({ registerDiscovered: true });
    console.log(`Neon 1.0 setup complete (${created} config files initialized for owner "${cfg.neon.owner.name}").`);
    for (const e of scan.configured) {
      console.log(`  - ${e.id} [${e.tier}] ${e.ready ? 'READY' : e.installed ? 'INSTALLED' : 'NOT FOUND'}`);
    }
    console.log('Next: run `node bin/neon1.mjs start` and open http://localhost:' + (cfg.neon.port || 8900));
    return;
  }

  const cfg = loadConfig(CONFIG_DIR);

  if (cmd === 'start') {
    const { flags } = parseFlags(args.slice(1));
    const app = createNeonApp({
      port: flags.port ? Number(flags.port) : undefined,
      host: flags.host || undefined,
    });
    const { port, host } = await app.start();
    console.log(`Neon 1.0 listening on http://${host}:${port}`);
    for (const e of app.registry.list()) {
      const st = e.status;
      console.log(`  engine ${e.id.padEnd(10)} | ${st?.ready ? 'READY' : st?.installed ? 'INSTALLED' : 'MISSING'} | ${st?.bin || e.bin} ${st?.version ? `(${st.version})` : ''}`);
    }
    return;
  }

  if (cmd === 'status') {
    const port = cfg.neon.port || 8900;
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    const data = await res.json();
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'engines') {
    const sub = args[1] || 'list';
    const reg = new EngineRegistry({ localModel: cfg.neon.localModel });

    if (sub === 'scan') {
      const { flags } = parseFlags(args.slice(2));
      const res = await reg.scan({ registerDiscovered: Boolean(flags.register) });
      console.log('Configured engines:');
      for (const e of res.configured) {
        const ep = e.endpoint ? ` | endpoint: ${e.endpoint.ok ? 'OK' : e.endpoint.error}` : '';
        const auth = e.auth && e.auth.loggedIn === false ? ' | not signed in' : '';
        console.log(`  - ${e.id} [${e.tier}] ${e.ready ? 'READY' : 'NOT READY'} (${e.bin}${e.version ? `, ${e.version}` : ''}${auth}${ep})`);
      }
      if (res.discovered.length) {
        console.log('\nAuto-detected additional CLIs (run with --register to add):');
        for (const d of res.discovered) {
          console.log(`  + ${d.id} (${d.bin}${d.version ? `, ${d.version}` : ''})`);
        }
      }
      return;
    }

    if (sub === 'add') {
      const { flags, positional } = parseFlags(args.slice(2));
      const id = positional[0];
      if (!id) {
        console.error('Usage: neon1 engines add <id> [--bin <path>] [--driver claude|agy|opencode|generic] [--tier frontier|local] [--model <m>]');
        process.exit(1);
      }
      const added = reg.addEngine({
        id,
        label: flags.label || id,
        bin: flags.bin || id,
        driver: flags.driver,
        tier: flags.tier || 'frontier',
        model: flags.model,
        baseUrl: flags['base-url'],
      });
      console.log('Added engine:', JSON.stringify(added, null, 2));
      return;
    }

    console.log(JSON.stringify(reg.list(), null, 2));
    return;
  }

  if (cmd === 'projects') {
    const sub = args[1] || 'list';
    const preg = new ProjectRegistry();
    if (sub === 'add') {
      const { flags, positional } = parseFlags(args.slice(2));
      const [id, repoPath] = positional;
      if (!id || !repoPath) {
        console.error('Usage: neon1 projects add <id> <canonical-repo-path> [--name <name>] [--preview <url>] [--mcps a,b]');
        process.exit(1);
      }
      const added = preg.add({
        id,
        name: flags.name || id,
        path: repoPath,
        previewUrl: flags.preview || '',
        mcps: flags.mcps ? String(flags.mcps).split(',').filter(Boolean) : [],
      });
      console.log('Registered project:', JSON.stringify(added, null, 2));
      return;
    }
    console.log(JSON.stringify(preg.list(), null, 2));
    return;
  }

  console.log(`Neon 1.0 CLI
Usage:
  neon1 setup [--owner Name] [--local-url http://127.0.0.1:11434/v1] [--local-model qwen3:8b]
  neon1 start [--port 8900] [--host 0.0.0.0]
  neon1 status
  neon1 engines scan [--register]
  neon1 engines add <id> [--bin <path>] [--driver claude|agy|opencode|generic] [--tier frontier|local] [--model <m>]
  neon1 projects list
  neon1 projects add <id> <repo-path> [--name <n>] [--preview <url>] [--mcps blender,railway]`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
