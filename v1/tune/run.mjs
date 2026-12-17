#!/usr/bin/env node
// Baseline spike: how reliably does the local model use each tool as it is described today?
// Talks straight to the Strata endpoint (no engine in between), under a broker lease so nothing else queues behind it
// unannounced. Fake backends only. Writes one JSON line per run and prints a per-fixture and per-tool summary.
//
//   node tune/run.mjs [--tools query,docs_read,control] [--runs 5] [--fixtures N] [--wait 900] [--temp 0.6]
//                     [--maxTurns 6] [--base URL] [--model NAME] [--out DIR]

import { readFileSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLease, ModelBusyError } from '../src/engines/strata-lease.mjs';
import { chat } from './lib/model.mjs';
import { validate } from './lib/validate.mjs';
import { stripThink, satisfied, summarize, report } from './lib/score.mjs';
import { TOOLS } from './tools.mjs';
import { runBackend } from './backends.mjs';
import { FIXTURES } from './fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SYSTEM = 'You are a practical assistant. Use the tools you are given when they help, then answer the question briefly and plainly.';

function parseArgs(argv) {
  const a = { tools: 'query,docs_read,control', runs: 5, fixtures: 0, wait: 900, temp: 0.6, maxTurns: 6 };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const val = argv[i + 1];
    if (['tools', 'base', 'model', 'out'].includes(key)) { a[key] = val; i++; }
    else if (['runs', 'fixtures', 'wait', 'temp', 'maxTurns'].includes(key)) { a[key] = Number(val); i++; }
  }
  return a;
}

// Only the localModel block of the config is read, and nothing from it is printed except the endpoint and model name.
function localModel() {
  try {
    const j = JSON.parse(readFileSync(join(here, '..', 'config', 'neon.json'), 'utf8'));
    const lm = (j.neon || j).localModel || {};
    return { baseUrl: lm.baseUrl, model: lm.model };
  } catch {
    return {};
  }
}

async function answerCall(call, tool, fixture) {
  const name = call.function?.name;
  if (name !== tool.name) return { invalid: true, text: `Error: unknown tool "${name}"` };
  let args;
  try {
    const raw = call.function?.arguments;
    args = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
  } catch {
    return { invalid: true, text: 'Error: arguments were not valid JSON' };
  }
  const problems = validate(tool.parameters, args);
  if (problems.length) return { invalid: true, text: `Invalid arguments: ${problems.join('; ')}` };
  const res = runBackend(tool.key, args, fixture);
  return { text: res.text, toolError: Boolean(res.error) };
}

async function runOne({ fixture, tool, cfg, headers, temp, maxTurns }) {
  const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: fixture.prompt }];
  const tools = [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }];
  const rec = { fixture: fixture.id, tool: tool.key, calls: 0, invalid: 0, toolErrors: 0, turns: 0, tokens: 0, ms: 0, ok: false, answer: '', error: null, truncated: false };
  const t0 = Date.now();
  try {
    for (let turn = 0; turn < maxTurns; turn++) {
      rec.turns++;
      const r = await chat({ baseUrl: cfg.baseUrl, model: cfg.model, messages, tools, headers, temperature: temp });
      rec.tokens += Number(r.usage?.total_tokens) || 0;
      const m = r.message;
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      if (!calls.length) {
        rec.answer = stripThink(m.content);
        rec.truncated = r.finish === 'length';
        break;
      }
      messages.push({ role: 'assistant', content: m.content || '', tool_calls: calls });
      for (const c of calls) {
        rec.calls++;
        const out = await answerCall(c, tool, fixture);
        if (out.invalid) rec.invalid++;
        if (out.toolError) rec.toolErrors++;
        messages.push({ role: 'tool', tool_call_id: c.id, content: out.text });
      }
    }
  } catch (e) {
    rec.error = String(e.message || e).slice(0, 200);
  }
  rec.ms = Date.now() - t0;
  rec.ok = !rec.error && rec.calls > 0 && satisfied(rec.answer, fixture.expect);
  return rec;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const lm = localModel();
  const cfg = { baseUrl: a.base || lm.baseUrl || 'http://127.0.0.1:11402/v1', model: a.model || lm.model || 'strata' };
  const keys = a.tools.split(',').map((s) => s.trim()).filter(Boolean);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = a.out || join(here, 'results');
  mkdirSync(outDir, { recursive: true });
  const logPath = join(outDir, `${stamp}.jsonl`);
  console.log(`endpoint ${cfg.baseUrl}  model ${cfg.model}  runs ${a.runs}  tools ${keys.join(',')}`);

  const lease = createLease({ baseUrl: cfg.baseUrl, holder: 'neon-tune', job: 'Neon tune spike', waitSeconds: a.wait });
  try {
    const got = await lease.ready;
    console.log(got.leased ? 'lease held' : 'no broker lease, running as plain requests');
  } catch (e) {
    if (e instanceof ModelBusyError) {
      console.error(e.message);
      process.exit(2);
    }
    throw e;
  }

  const rows = [];
  let strikes = 0;
  try {
    outer: for (const key of keys) {
      const tool = TOOLS[key];
      if (!tool || !FIXTURES[key]) { console.error(`unknown tool key ${key}`); continue; }
      const list = a.fixtures > 0 ? FIXTURES[key].slice(0, a.fixtures) : FIXTURES[key];
      for (const fixture of list) {
        const runs = [];
        for (let i = 0; i < a.runs; i++) {
          const rec = await runOne({ fixture, tool, cfg, headers: lease.headers, temp: a.temp, maxTurns: a.maxTurns });
          rec.run = i;
          runs.push(rec);
          appendFileSync(logPath, `${JSON.stringify(rec)}\n`);
          strikes = rec.error ? strikes + 1 : 0;
          if (strikes >= 3) break;
        }
        const row = summarize(key, fixture, runs);
        rows.push(row);
        console.log(`${key}/${fixture.id}: pass ${row.pass.toFixed(2)} clean ${row.clean.toFixed(2)} calls ${row.calls} tokens ${row.tokens} ms ${row.ms} errors ${row.errors}`);
        if (strikes >= 3) { console.error('three model errors in a row, stopping'); break outer; }
      }
    }
  } finally {
    lease.release();
  }
  const text = report(rows);
  console.log(`\n${text}`);
  writeFileSync(join(outDir, `${stamp}.summary.json`), JSON.stringify({ cfg, args: a, rows, report: text }, null, 1));
  console.log(`\nruns: ${logPath}`);
}

main().catch((e) => {
  console.error(String(e.stack || e));
  process.exit(1);
});
