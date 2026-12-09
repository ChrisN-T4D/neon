import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgyRunner } from '../src/engines/agy.mjs';

function makeFakeAgy(tmpDir, scriptBody) {
  const binPath = path.join(tmpDir, 'fake-agy');
  fs.writeFileSync(binPath, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
  return binPath;
}

test('agy runner uses stream-json flags without -p, wires MCP via mcp_config.json, and parses agy events', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-agy-test-'));
  const fakeHome = path.join(tmpDir, 'home');
  const mcpDir = path.join(fakeHome, '.gemini', 'config');
  fs.mkdirSync(mcpDir, { recursive: true });
  const mcpFile = path.join(mcpDir, 'mcp_config.json');
  const originalMcp = JSON.stringify({ mcpServers: { user_existing: { url: 'http://127.0.0.1:9999/mcp' } } }, null, 2);
  fs.writeFileSync(mcpFile, originalMcp);

  const captureFile = path.join(tmpDir, 'capture.json');
  const bin = makeFakeAgy(tmpDir, `
    const fs = require('node:fs');
    const readline = require('node:readline');
    const args = process.argv.slice(2);
    const settingsIdx = args.indexOf('--settings');
    const settings = settingsIdx >= 0 ? JSON.parse(fs.readFileSync(args[settingsIdx + 1], 'utf8')) : null;
    const mcp = JSON.parse(fs.readFileSync(${JSON.stringify(mcpFile)}, 'utf8'));
    const stdinMsgs = [];
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      stdinMsgs.push(msg);
      if (stdinMsgs.length === 1) {
        process.stdout.write('non-json startup warning\\n');
        process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'conv-123', init: { cwd: process.cwd(), permission_mode: 'always-proceed' } }) + '\\n');
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-123', step_index: 0, state: 'DONE', step_type: 'user_input', text_delta: 'ignored prompt' } }) + '\\n');
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-123', step_index: 1, state: 'ACTIVE', step_type: 'thinking', text_delta: 'Checking files...' } }) + '\\n');
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-123', step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' } } } }) + '\\n');
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-123', step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', output: 'ok' } } }) + '\\n');
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-123', step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Hello ' } }) + '\\n');
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-123', step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'world!', usage: { input_tokens: 2000, cache_read_tokens: 7000, total_tokens: 2100 } } }) + '\\n');
        fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ args, settings, mcp, stdinMsgs }, null, 2));
        process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-123', status: 'SUCCESS', response: 'Hello world!', usage: { input_tokens: 11000, cache_read_tokens: 7000, total_tokens: 11200 } } }) + '\\n');
      }
    });
    rl.on('close', () => {
      process.exit(0);
    });
  `);

  try {
    const runner = createAgyRunner({ id: 'agy', label: 'Antigravity', bin, autoApprove: true });
    const handle = runner.start({
      prompt: 'hi there',
      systemPrompt: 'sys instructions',
      cwd: tmpDir,
      model: 'gemini-4-neon',
      mcpConfig: {
        neon_core: { transport: 'http', url: 'http://127.0.0.1:8900/mcp/core', headers: { Authorization: 'Bearer tok' } },
      },
      env: { HOME: fakeHome },
    });

    const events = [];
    for await (const ev of handle.events) events.push(ev);

    const captured = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    assert.ok(!captured.args.includes('-p'), 'must not pass -p before --input-format');
    assert.ok(!captured.args.includes('--mode'), 'must not pass unsupported --mode auto');
    assert.deepEqual(captured.args.slice(0, 4), ['--input-format', 'stream-json', '--output-format', 'stream-json']);
    assert.ok(captured.args.includes('--dangerously-skip-permissions'));
    assert.ok(captured.args.includes('--model'));
    assert.equal(captured.args[captured.args.indexOf('--model') + 1], 'gemini-4-neon');

    // --settings must only have permissions (never mcpServers, which agy rejects)
    assert.deepEqual(captured.settings, { permissions: { allow: ['mcp(neon_core/*)'] } });

    // mcp_config.json merged both user_existing and neon_core during run, and restored afterwards
    assert.equal(captured.mcp.mcpServers.user_existing.url, 'http://127.0.0.1:9999/mcp');
    assert.equal(captured.mcp.mcpServers.neon_core.url, 'http://127.0.0.1:8900/mcp/core');
    assert.equal(fs.readFileSync(mcpFile, 'utf8'), originalMcp);

    // stdin uses agy's event:"user" schema
    assert.deepEqual(captured.stdinMsgs, [{ event: 'user', message: { content: 'sys instructions\n\n---\n\nhi there' } }]);

    // parsed events
    assert.deepEqual(events.find((e) => e.type === 'session'), { type: 'session', threadId: 'conv-123' });
    assert.deepEqual(events.find((e) => e.type === 'thinking_delta'), { type: 'thinking_delta', text: 'Checking files...' });
    assert.deepEqual(events.find((e) => e.type === 'tool_use'), { type: 'tool_use', id: 'agy-step-2', name: 'run_command', input: { CommandLine: 'ls' } });
    assert.deepEqual(events.find((e) => e.type === 'tool_result'), { type: 'tool_result', id: 'agy-step-2', isError: false, output: 'ok' });
    const text = events.filter((e) => e.type === 'text_delta').map((e) => e.text).join('');
    assert.equal(text, 'Hello world!');
    const done = events.find((e) => e.type === 'done');
    assert.deepEqual(done, { type: 'done', threadId: 'conv-123', text: 'Hello world!', contextTokens: 9000 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('agy runner surfaces ERROR result and rate-limit flag cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-agy-err-'));
  const bin = makeFakeAgy(tmpDir, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', () => {
      process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'conv-err' }) + '\\n');
      process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-err', status: 'ERROR', response: '', error: '429 quota exhausted' } }) + '\\n');
    });
  `);

  try {
    const runner = createAgyRunner({ id: 'agy', label: 'Antigravity', bin });
    const handle = runner.start({ prompt: 'test', cwd: tmpDir, env: { HOME: tmpDir } });
    const events = [];
    for await (const ev of handle.events) events.push(ev);

    const errEv = events.find((e) => e.type === 'error');
    assert.equal(errEv.message, '429 quota exhausted');
    assert.equal(errEv.rateLimited, true);
    assert.equal(events.find((e) => e.type === 'done')?.threadId, 'conv-err');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('engine registry: autoApprove toggles via updateEngine and reaches the agy runner flag', async () => {
  const { EngineRegistry } = await import('../src/engines/registry.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-agy-appr-'));
  const captureFile = path.join(tmpDir, 'args.json');
  const bin = makeFakeAgy(tmpDir, `
    const fs = require('node:fs');
    const readline = require('node:readline');
    fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify(process.argv.slice(2)));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', () => {
      process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'c1' }) + '\\n');
      process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'ok' } }) + '\\n');
    });
  `);
  fs.writeFileSync(path.join(tmpDir, 'engines.json'), JSON.stringify({
    engines: { agy: { id: 'agy', label: 'Antigravity', driver: 'agy', bin, tier: 'frontier', autoApprove: true } },
  }));

  const run = async (registry) => {
    const handle = registry.createRunner('agy').start({ prompt: 'hi', cwd: tmpDir, env: { HOME: tmpDir } });
    for await (const _ of handle.events) { /* drain */ }
    return JSON.parse(fs.readFileSync(captureFile, 'utf8'));
  };

  try {
    const registry = new EngineRegistry({ configDir: tmpDir });
    assert.ok((await run(registry)).includes('--dangerously-skip-permissions'));

    registry.updateEngine('agy', { autoApprove: false });
    assert.equal(registry.list().find((e) => e.id === 'agy').autoApprove, false);
    assert.equal((await run(registry)).includes('--dangerously-skip-permissions'), false);
    // Persisted, and a non-boolean patch leaves it alone.
    registry.updateEngine('agy', { autoApprove: 'yes' });
    assert.equal(new EngineRegistry({ configDir: tmpDir }).getSpec('agy').autoApprove, false);

    registry.updateEngine('agy', { autoApprove: true });
    assert.ok((await run(registry)).includes('--dangerously-skip-permissions'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
