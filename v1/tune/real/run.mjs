#!/usr/bin/env node
// Real-route baseline: each task goes through Neon's own OpenCode runner and chat system prompt,
// against the fake MCP servers. Usage: node run.mjs [--runs 3] [--only id,id] [--label baseline]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { createOpenCodeRunner } from '../../src/engines/opencode.mjs';
import { buildSystemPrompt, formatTimeLine } from '../../src/sessions/budget.mjs';
import { SoulHomeStore } from '../../src/soul/store.mjs';
import { satisfied, stripThink } from '../lib/score.mjs';
import { startFakeMcp } from './fake-mcp.mjs';
import { createWorld } from './world.mjs';
import { FIXTURES, PROBES } from './fixtures.mjs';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '../..');
const TURN_LIMIT_MS = 420_000;
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const { values: opt } = parseArgs({ options: { runs: { type: 'string', default: '3' }, only: { type: 'string' }, label: { type: 'string', default: 'baseline' } } });

const neon = readJson(path.join(ROOT, 'config/neon.json'));
const spec = { id: 'opencode', ...readJson(path.join(ROOT, 'config/engines.json')).engines.opencode };
const owner = neon.owner?.name || neon.owner?.user || undefined;
const systemPrompt = buildSystemPrompt({
  page: 'chat', engineTier: spec.tier, soul: new SoulHomeStore().renderSoul(neon.owner?.name), ownerName: owner,
  localLabel: neon.localModel?.label,
});

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-tune-'));
const env = { XDG_DATA_HOME: path.join(sandbox, 'data'), XDG_STATE_HOME: path.join(sandbox, 'state') };
const cwd = path.join(sandbox, 'cwd');
fs.mkdirSync(cwd);

// The model's own tool steps (direct calls or code-mode programs), from the sandbox's OpenCode store.
function readSteps(threadId) {
  const file = path.join(env.XDG_DATA_HOME, 'opencode', 'opencode.db');
  if (!threadId || !fs.existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare("SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY seq").all(threadId);
    return rows.flatMap((r) => (JSON.parse(r.data).content || []).filter((c) => c.type === 'tool')).map((c) => {
      const failed = c.state?.status === 'error' || c.state?.metadata?.error === true;
      const why = failed ? JSON.stringify(c.state.error ?? c.state.content ?? '').slice(0, 400) : undefined;
      // Direct calls keep what went in and came out, so a tool that should be denied cannot pass unnoticed.
      const direct = c.name === 'execute' ? {} : { input: JSON.stringify(c.state?.input ?? null).slice(0, 400), output: JSON.stringify(c.state?.content ?? c.state?.error ?? null).slice(0, 400) };
      return { name: c.name, failed, status: c.state?.status, ...direct, code: c.state?.input?.code, why };
    });
  } finally { db.close(); }
}

async function runOne(fake, fx) {
  fake.reset();
  const t0 = Date.now();
  const handle = createOpenCodeRunner(spec).start({
    prompt: `[${formatTimeLine()}]\n\n${fx.task}`, cwd, systemPrompt, mcpConfig: fake.mcpConfig,
    model: spec.model, env, nativeTools: false, webSearch: false,
  });
  const timer = setTimeout(() => handle.cancel(), TURN_LIMIT_MS);
  let answer = '';
  let threadId = null;
  const errors = [];
  const seen = new Map();
  try {
    for await (const ev of handle.events) {
      if (ev.type === 'session') threadId = ev.threadId;
      if (ev.type === 'tool_use') seen.set(ev.id, { name: ev.name, failed: false });
      if (ev.type === 'tool_result' && seen.has(ev.id) && ev.isError) Object.assign(seen.get(ev.id), { failed: true, why: String(ev.output).slice(0, 400) });
      if (ev.type === 'error') errors.push(String(ev.message));
      if (ev.type === 'done') { answer = ev.text || ''; threadId = ev.threadId || threadId; }
    }
  } catch (err) {
    errors.push(String(err.message));
  } finally { clearTimeout(timer); }
  const steps = readSteps(threadId) || [...seen.values()];
  const text = stripThink(answer);
  const answerOk = !fx.expect.length || satisfied(text, fx.expect);
  const didOk = !fx.want || fake.calls.some((c) => c.server === fx.want.server && c.tool === fx.want.tool && !c.isError && fx.want.ok(c.args));
  const bad = fake.calls.filter((c) => c.isError).length + steps.filter((s) => s.failed).length;
  const pass = Boolean(text) && answerOk && didOk;
  const clean = pass && !bad && (fx.family !== 'control' || !fake.calls.length);
  // A turn that produced nothing and reported an error says nothing about the model's tool use.
  const infra = !text && !steps.length && errors.length > 0;
  return { id: fx.id, family: fx.family, pass, clean, infra, seconds: Math.round((Date.now() - t0) / 1000), steps, calls: [...fake.calls], answer: text.slice(0, 1500), errors };
}

function summary(records) {
  const rows = [['task', 'pass', 'clean', 'steps', 'calls', 'bad', 'sec', 'infra']];
  const mean = (list, f) => (list.length ? (list.reduce((a, r) => a + f(r), 0) / list.length).toFixed(1) : '-');
  const add = (name, all) => {
    const l = all.filter((r) => !r.infra);
    rows.push([name, `${l.filter((r) => r.pass).length}/${l.length}`, `${l.filter((r) => r.clean).length}/${l.length}`,
      mean(l, (r) => r.steps.length), mean(l, (r) => r.calls.length),
      mean(l, (r) => r.calls.filter((c) => c.isError).length + r.steps.filter((s) => s.failed).length),
      mean(l, (r) => r.seconds), String(all.length - l.length)]);
  };
  for (const id of new Set(records.map((r) => r.id))) add(id, records.filter((r) => r.id === id));
  add('TOTAL', records);
  return rows.map((r) => r.map((c, i) => c.padEnd(i ? 7 : 15)).join(' ')).join('\n');
}

const fake = await startFakeMcp({ defs: readJson(path.join(HERE, 'data/tool-defs.json')), world: createWorld({ schemaData: readJson(path.join(HERE, 'data/railway-schema.json')) }) });
const chosen = opt.only ? [...FIXTURES, ...PROBES].filter((f) => opt.only.split(',').includes(f.id)) : FIXTURES;
const out = path.join(HERE, 'results', `${opt.label}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(path.dirname(out), { recursive: true });
const records = [];
try {
  for (let run = 1; run <= Number(opt.runs); run += 1) {
    for (const fx of chosen) {
      const rec = { run, ...(await runOne(fake, fx)) };
      records.push(rec);
      fs.appendFileSync(`${out}.jsonl`, `${JSON.stringify(rec)}\n`);
      console.log(`run ${run} ${fx.id}: ${rec.infra ? 'infra' : rec.pass ? (rec.clean ? 'clean' : 'pass') : 'FAIL'} ${rec.seconds}s`);
    }
  }
  fs.writeFileSync(`${out}.txt`, `${summary(records)}\n`);
  console.log(`${summary(records)}\n${out}.jsonl`);
} finally {
  await fake.close();
  fs.rmSync(sandbox, { recursive: true, force: true });
}
process.exit(0);