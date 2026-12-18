import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { isQuotaError } from '../lab/quotas.mjs';

const NON_ANSWER_STEPS = new Set(['user_input', 'system_message', 'tool', 'thinking', 'checkpoint']);

// agy reads MCP servers once at startup from ~/.gemini/config/mcp_config.json (not --settings).
// Isolate concurrent runs per configPath by serializing the brief startup window (write -> spawn -> init)
// so each agy process reads ONLY baseServers + its own mcpServers and never sees another scope's MCPs or tokens.
// The owner's original file is restored when the last active run finishes.
const mcpStateByPath = new Map();
let mcpRunSeq = 0;

function prepareMcpSlot(homeDir, mcpServers) {
  if (!mcpServers || Object.keys(mcpServers).length === 0) {
    return {
      needsWait: false,
      acquire: async () => {},
      markBooted: () => {},
      release: () => {},
    };
  }
  const configDir = path.join(homeDir, '.gemini', 'config');
  const configPath = path.join(configDir, 'mcp_config.json');
  const runId = ++mcpRunSeq;

  let entry = mcpStateByPath.get(configPath);
  if (!entry) {
    let existed = false;
    let rawOriginal = null;
    let baseServers = {};
    try {
      rawOriginal = fs.readFileSync(configPath, 'utf8');
      existed = true;
      const parsed = JSON.parse(rawOriginal);
      if (parsed && typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null) {
        baseServers = { ...parsed.mcpServers };
      }
    } catch {
      existed = false;
      rawOriginal = null;
      baseServers = {};
    }
    entry = { existed, rawOriginal, baseServers, activeRuns: 0, bootTail: Promise.resolve(), booting: false };
    mcpStateByPath.set(configPath, entry);
  }

  entry.activeRuns += 1;

  const writeOwnConfig = () => {
    const isolated = { ...entry.baseServers, ...mcpServers };
    fs.mkdirSync(configDir, { recursive: true });
    const tmp = `${configPath}.neon1-${process.pid}-${runId}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ mcpServers: isolated }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, configPath);
  };

  let bootDone = false;
  let resolveBoot = () => {};
  let bootTimer = null;
  let released = false;

  const markBooted = () => {
    if (bootDone) return;
    bootDone = true;
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
    entry.booting = false;
    resolveBoot();
  };

  const prevTail = entry.bootTail;
  const needsWait = entry.booting;
  const myBoot = new Promise((r) => { resolveBoot = r; });
  entry.bootTail = prevTail.then(() => myBoot);

  const claimSync = () => {
    entry.booting = true;
    try { writeOwnConfig(); } catch {}
    bootTimer = setTimeout(markBooted, 5000);
    bootTimer.unref?.();
  };

  if (!needsWait) {
    claimSync();
  }

  const acquire = async () => {
    if (!needsWait) return;
    await prevTail;
    if (released) { markBooted(); return; }
    claimSync();
  };

  const release = () => {
    if (released) return;
    released = true;
    markBooted();
    const current = mcpStateByPath.get(configPath);
    if (!current) return;
    current.activeRuns = Math.max(0, current.activeRuns - 1);
    if (current.activeRuns === 0) {
      mcpStateByPath.delete(configPath);
      try {
        if (current.existed && current.rawOriginal !== null) {
          fs.writeFileSync(configPath, current.rawOriginal, { mode: 0o600 });
        } else if (!current.existed) {
          fs.rmSync(configPath, { force: true });
        }
      } catch {
        // Ignore cleanup errors on exit
      }
    }
  };

  return { needsWait, acquire, markBooted, release };
}

function usageContextTokens(u) {
  if (!u || typeof u !== 'object') return 0;
  const ctx = (u.input_tokens || u.prompt_tokens || 0) + (u.cache_read_tokens || u.cache_read_input_tokens || 0);
  return ctx > 0 ? ctx : (u.total_tokens || 0);
}

export function createAgyRunner(spec) {
  return {
    id: spec.id,
    label: spec.label,
    tier: spec.tier || 'frontier',
    contextCap: spec.contextCap || 125000,
    supportsSteer: true,

    start({ prompt, cwd, systemPrompt, resume, mcpConfig, model, env = {}, attachments = [], nativeTools = true }) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-agy-'));
      const settingsFile = path.join(tmpDir, 'settings.json');

      const mcpServers = {};
      const allowPerms = [];
      for (const [name, cfg] of Object.entries(mcpConfig || {})) {
        allowPerms.push(`mcp(${name}/*)`);
        if (cfg.transport === 'http') {
          mcpServers[name] = {
            url: cfg.url,
            ...(cfg.headers && Object.keys(cfg.headers).length ? { headers: cfg.headers } : {}),
          };
        } else if (cfg.transport === 'stdio') {
          mcpServers[name] = {
            command: cfg.command,
            args: cfg.args || [],
            ...(cfg.env ? { env: cfg.env } : {}),
          };
        }
      }

      const childEnv = { ...process.env, ...env };
      const homeDir = childEnv.HOME || os.homedir();
      const mcpSlot = prepareMcpSlot(homeDir, mcpServers);

      const diskFiles = (attachments || []).filter((a) => (a.kind === 'image' || a.kind === 'pdf') && a.path);
      const denyPerms = nativeTools === false
        ? ['run_command', 'write_file', 'edit_file', ...(diskFiles.length ? [] : ['read_file'])]
        : [];

      const args = [
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
      ];
      if (allowPerms.length > 0 || denyPerms.length > 0) {
        const permissions = {};
        if (allowPerms.length > 0) permissions.allow = allowPerms;
        if (denyPerms.length > 0) permissions.deny = denyPerms;
        fs.writeFileSync(settingsFile, JSON.stringify({ permissions }, null, 2), { mode: 0o600 });
        args.push('--settings', settingsFile);
      }
      if (spec.autoApprove !== false) {
        args.push('--dangerously-skip-permissions');
      }
      if (model || spec.model) {
        args.push('--model', model || spec.model);
      }
      if (resume) {
        args.push('--resume', resume);
      }

      const fileNote = diskFiles.length
        ? `\n\n[Attached ${diskFiles.length === 1 ? 'file' : 'files'} on disk — call read_file on ${diskFiles.length === 1 ? 'this path' : 'these paths'} to inspect ${diskFiles.length === 1 ? 'it' : 'them'} before answering:\n${diskFiles.map((a) => `- ${a.name ? `"${a.name}": ` : ''}${a.path}`).join('\n')}]`
        : '';
      const promptWithFiles = `${prompt}${fileNote}`;

      const fullPrompt = !resume && systemPrompt
        ? `${systemPrompt}\n\n---\n\n${promptWithFiles}`
        : promptWithFiles;

      let child = null;
      let cancelled = false;
      let pendingTurns = 0;
      let spawnErr = null;
      let stderr = '';
      const queuedSteers = [];

      const sendUserText = (text) => {
        if (cancelled || spawnErr) return false;
        if (!child) {
          queuedSteers.push(String(text ?? ''));
          return true;
        }
        if (!child.stdin.writable) return false;
        const msg = {
          event: 'user',
          message: { content: String(text ?? '') },
        };
        pendingTurns += 1;
        child.stdin.write(JSON.stringify(msg) + '\n');
        return true;
      };

      const spawnChild = () => {
        child = spawn(spec.bin, args, {
          cwd: cwd || process.cwd(),
          stdio: ['pipe', 'pipe', 'pipe'],
          env: childEnv,
        });
        child.on('error', (err) => {
          spawnErr = err;
          mcpSlot.markBooted();
        });
        child.stderr.on('data', (chunk) => {
          // Only the tail is ever shown (the exit message), so keep a bounded tail instead of the whole run.
          stderr = (stderr + chunk.toString('utf8')).slice(-4000);
        });
        sendUserText(fullPrompt);
        for (const extra of queuedSteers.splice(0)) sendUserText(extra);
      };

      if (!mcpSlot.needsWait) {
        spawnChild();
      }

      const cleanup = () => {
        mcpSlot.release();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      };

      const events = (async function* () {
        let threadId = resume || null;
        let lastText = '';
        let turnHasText = false;
        let needsParaBreak = false;
        let contextTokens = 0;
        let lastTurnContextTokens = 0;
        let sawError = false;
        const startedTools = new Set();
        const plainLines = [];

        try {
          if (mcpSlot.needsWait) {
            await mcpSlot.acquire();
            if (cancelled) {
              yield { type: 'done', threadId, text: lastText, contextTokens };
              return;
            }
            spawnChild();
          }

          const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
          for await (const line of rl) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let obj;
            try {
              obj = JSON.parse(trimmed);
            } catch {
              if (plainLines.length < 20) plainLines.push(trimmed);
              continue;
            }

            const cid = obj.conversation_id
              || obj.session_id
              || obj.init?.conversation_id
              || obj.step_update?.conversation_id
              || obj.result?.conversation_id;
            if (cid && cid !== threadId) {
              threadId = cid;
              yield { type: 'session', threadId };
            }

            if (obj.event === 'init') {
              mcpSlot.markBooted();
              continue;
            }

            if (obj.event === 'step_update') {
              const s = obj.step_update || {};
              const stepCtx = usageContextTokens(s.usage);
              if (stepCtx > 0) lastTurnContextTokens = stepCtx;

              if (s.step_type === 'thinking') {
                if (s.text_delta) {
                  yield { type: 'thinking_delta', text: String(s.text_delta) };
                }
                continue;
              }

              if (s.step_type === 'tool') {
                const info = s.tool_info || {};
                const toolId = s.step_index != null ? `agy-step-${s.step_index}` : (info.id || null);
                const toolName = s.tool_name || info.name || 'tool';
                if (s.state === 'ACTIVE' || (toolId && !startedTools.has(toolId))) {
                  if (toolId) startedTools.add(toolId);
                  if (lastText) needsParaBreak = true;
                  yield { type: 'tool_use', id: toolId, name: toolName, input: info.parameters || {} };
                }
                if (s.state === 'DONE') {
                  if (!toolId) {
                    if (lastText) needsParaBreak = true;
                    yield { type: 'tool_use', id: null, name: toolName, input: info.parameters || {} };
                  }
                  yield {
                    type: 'tool_result',
                    id: toolId,
                    isError: Boolean(info.error),
                    output: String(info.error || info.output || '').slice(0, 1200),
                  };
                }
                continue;
              }

              if (s.text_delta && !NON_ANSWER_STEPS.has(s.step_type)) {
                let chunk = String(s.text_delta);
                if (needsParaBreak && lastText && !/\n$/.test(lastText) && !/^\n/.test(chunk)) {
                  chunk = `\n\n${chunk}`;
                }
                needsParaBreak = false;
                lastText += chunk;
                turnHasText = true;
                yield { type: 'text_delta', text: chunk };
              }
              continue;
            }

            if (obj.event === 'result') {
              const r = obj.result || {};
              const resultCtx = usageContextTokens(r.usage);
              contextTokens = lastTurnContextTokens || resultCtx || contextTokens;

              const isErr = (r.status != null && r.status !== 'SUCCESS') || Boolean(r.error);
              if (!isErr && r.response && !turnHasText) {
                let chunk = String(r.response);
                if (needsParaBreak && lastText && !/\n$/.test(lastText) && !/^\n/.test(chunk)) {
                  chunk = `\n\n${chunk}`;
                }
                needsParaBreak = false;
                lastText += chunk;
                yield { type: 'text_delta', text: chunk };
              }
              if (isErr) {
                sawError = true;
                const msg = String(r.error || r.response || 'Antigravity returned an error');
                yield { type: 'error', message: msg, rateLimited: isQuotaError(msg) };
              }

              pendingTurns = Math.max(0, pendingTurns - 1);
              turnHasText = false;
              if (pendingTurns > 0) {
                needsParaBreak = Boolean(lastText);
                continue;
              }

              try { child.stdin.end(); } catch {}
              yield { type: 'done', threadId, text: lastText, contextTokens };
              return;
            }
          }

          if (spawnErr) {
            yield { type: 'error', message: `Failed to start Antigravity: ${spawnErr.message}`, rateLimited: false };
            yield { type: 'done', threadId, text: lastText, contextTokens };
            return;
          }

          const code = await new Promise((resolve) => {
            if (child.exitCode !== null) return resolve(child.exitCode);
            child.once('close', resolve);
          });
          if (code !== 0 && !sawError) {
            const msg = stderr.trim() || plainLines.join('\n').trim() || `Antigravity exited with code ${code}`;
            yield { type: 'error', message: msg, rateLimited: isQuotaError(msg) };
          }
          yield { type: 'done', threadId, text: lastText, contextTokens };
        } finally {
          cleanup();
        }
      })();

      return {
        events,
        steer: (text) => sendUserText(text),
        cancel: () => {
          cancelled = true;
          mcpSlot.markBooted();
          if (child) {
            try { child.kill('SIGTERM'); } catch {}
            setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2000).unref();
          }
        },
      };
    },
  };
}
