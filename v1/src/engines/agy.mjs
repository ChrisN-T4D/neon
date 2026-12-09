import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const RATE_LIMIT_RE = /rate.?limit|quota|429|capacity|exhausted/i;
const NON_ANSWER_STEPS = new Set(['user_input', 'system_message', 'tool', 'thinking', 'checkpoint']);

// agy reads MCP servers from ~/.gemini/config/mcp_config.json (not --settings).
// Track active runs per config path so overlapping runs merge cleanly and the
// owner's original file is restored when the last run finishes.
const mcpStateByPath = new Map();
let mcpRunSeq = 0;

function acquireMcpConfig(homeDir, mcpServers) {
  if (!mcpServers || Object.keys(mcpServers).length === 0) return () => {};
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
    entry = { existed, rawOriginal, baseServers, runs: new Map() };
    mcpStateByPath.set(configPath, entry);
  }

  entry.runs.set(runId, mcpServers);

  const writeMerged = () => {
    const merged = { ...entry.baseServers };
    for (const servers of entry.runs.values()) {
      Object.assign(merged, servers);
    }
    fs.mkdirSync(configDir, { recursive: true });
    const tmp = `${configPath}.neon1-${process.pid}-${runId}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ mcpServers: merged }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, configPath);
  };

  try {
    writeMerged();
  } catch {
    // Non-fatal if home config dir is read-only; agy still runs with built-in tools.
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = mcpStateByPath.get(configPath);
    if (!current) return;
    current.runs.delete(runId);
    try {
      if (current.runs.size > 0) {
        writeMerged();
      } else {
        mcpStateByPath.delete(configPath);
        if (current.existed && current.rawOriginal !== null) {
          fs.writeFileSync(configPath, current.rawOriginal, { mode: 0o600 });
        } else if (!current.existed) {
          fs.rmSync(configPath, { force: true });
        }
      }
    } catch {
      // Ignore cleanup errors on exit
    }
  };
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

    start({ prompt, cwd, systemPrompt, resume, mcpConfig, model, env = {}, attachments = [] }) {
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
      const releaseMcp = acquireMcpConfig(homeDir, mcpServers);

      const args = [
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
      ];
      if (allowPerms.length > 0) {
        fs.writeFileSync(settingsFile, JSON.stringify({ permissions: { allow: allowPerms } }, null, 2));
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

      const diskFiles = (attachments || []).filter((a) => (a.kind === 'image' || a.kind === 'pdf') && a.path);
      const fileNote = diskFiles.length
        ? `\n\n[Attached ${diskFiles.length === 1 ? 'file' : 'files'} on disk — call read_file on ${diskFiles.length === 1 ? 'this path' : 'these paths'} to inspect ${diskFiles.length === 1 ? 'it' : 'them'} before answering:\n${diskFiles.map((a) => `- ${a.name ? `"${a.name}": ` : ''}${a.path}`).join('\n')}]`
        : '';
      const promptWithFiles = `${prompt}${fileNote}`;

      const fullPrompt = !resume && systemPrompt
        ? `${systemPrompt}\n\n---\n\n${promptWithFiles}`
        : promptWithFiles;

      const child = spawn(spec.bin, args, {
        cwd: cwd || process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe'],
        env: childEnv,
      });

      let pendingTurns = 0;
      let spawnErr = null;
      child.on('error', (err) => {
        spawnErr = err;
      });

      const sendUserText = (text) => {
        if (!child.stdin.writable || spawnErr) return false;
        const msg = {
          event: 'user',
          message: { content: String(text ?? '') },
        };
        pendingTurns += 1;
        child.stdin.write(JSON.stringify(msg) + '\n');
        return true;
      };

      // Send initial prompt and keep stdin open until the final result so steering works
      sendUserText(fullPrompt);

      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });

      const cleanup = () => {
        releaseMcp();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      };

      const events = (async function* () {
        const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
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
                yield { type: 'error', message: msg, rateLimited: RATE_LIMIT_RE.test(msg) };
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
            yield { type: 'error', message: msg, rateLimited: RATE_LIMIT_RE.test(msg) };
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
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2000).unref();
        },
      };
    },
  };
}
