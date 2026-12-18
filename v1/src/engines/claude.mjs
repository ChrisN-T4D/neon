import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { isQuotaError } from '../lab/quotas.mjs';

export function createClaudeRunner(spec) {
  return {
    id: spec.id,
    label: spec.label,
    tier: spec.tier || 'frontier',
    contextCap: spec.contextCap || 125000,
    supportsSteer: true,

    start({ prompt, cwd, systemPrompt, resume, mcpConfig, model, nativeTools = true, env = {}, attachments = [] }) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-claude-'));
      const mcpFile = path.join(tmpDir, 'mcp.json');
      const mcpServers = {};
      for (const [name, cfg] of Object.entries(mcpConfig || {})) {
        if (cfg.transport === 'http') {
          mcpServers[name] = {
            type: 'http',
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
      fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers }, null, 2));

      const args = [
        '-p',
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--forward-subagent-text',
        '--strict-mcp-config',
        '--mcp-config', mcpFile,
      ];

      if (spec.autoApprove !== false) {
        args.push('--permission-mode', 'auto');
      }
      if (!nativeTools) {
        args.push('--tools', '');
      }
      if (model || spec.model) {
        args.push('--model', model || spec.model);
      }
      if (resume) {
        args.push('--resume', resume);
      }
      if (systemPrompt) {
        args.push('--append-system-prompt', systemPrompt);
      }

      const child = spawn(spec.bin, args, {
        cwd: cwd || process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...env,
          CLAUDE_CODE_AUTO_COMPACT_WINDOW: String((spec.contextCap || 125000) + 33000),
        },
      });

      const sendUserContent = (content) => {
        if (!child.stdin.writable) return false;
        const msg = {
          type: 'user',
          message: { role: 'user', content },
        };
        child.stdin.write(JSON.stringify(msg) + '\n');
        return true;
      };

      const sendUserText = (text) => sendUserContent([{ type: 'text', text }]);

      const initialBlocks = [];
      for (const a of attachments || []) {
        if ((a.kind === 'image' || a.kind === 'pdf') && a.path) {
          initialBlocks.push({
            type: a.kind === 'image' ? 'image' : 'document',
            source: {
              type: 'base64',
              media_type: a.mime,
              data: fs.readFileSync(a.path).toString('base64'),
            },
            ...(a.kind === 'pdf' ? { title: a.name } : {}),
          });
        }
      }
      initialBlocks.push({ type: 'text', text: prompt });

      // Send initial prompt and close stdin only after result or keep open for steering
      sendUserContent(initialBlocks);

      let stderr = '';
      child.stderr.on('data', (chunk) => {
        // Only the tail is ever shown (the exit message), so keep a bounded tail instead of the whole run.
        stderr = (stderr + chunk.toString('utf8')).slice(-4000);
      });

      const cleanup = () => {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      };

      const events = (async function* () {
        const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
        let threadId = resume || null;
        let lastText = '';
        let needsParaBreak = false;
        let contextTokens = 0;
        let lastTurnContextTokens = 0;

        try {
          for await (const line of rl) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let obj;
            try {
              obj = JSON.parse(trimmed);
            } catch {
              continue;
            }

            if (obj.type === 'system' && obj.subtype === 'init') {
              if (obj.session_id) {
                threadId = obj.session_id;
                yield { type: 'session', threadId };
              }
              continue;
            }

            if (obj.type === 'stream_event' && obj.event) {
              const ev = obj.event;
              if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
                let chunk = ev.delta.text;
                if (needsParaBreak && lastText && !/\n$/.test(lastText) && !/^\n/.test(chunk)) {
                  chunk = `\n\n${chunk}`;
                }
                needsParaBreak = false;
                lastText += chunk;
                yield { type: 'text_delta', text: chunk };
              } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'thinking_delta' && ev.delta.thinking) {
                yield { type: 'thinking_delta', text: ev.delta.thinking };
              }
              continue;
            }

            if (obj.type === 'assistant' && obj.message?.content) {
              const isSub = Boolean(obj.parent_tool_use_id);
              if (!isSub && obj.message.usage) {
                const au = obj.message.usage;
                const turnCtx = (au.input_tokens || 0) + (au.cache_read_input_tokens || 0) + (au.cache_creation_input_tokens || 0);
                if (turnCtx > 0) lastTurnContextTokens = turnCtx;
              }
              for (const block of obj.message.content) {
                if (block.type === 'tool_use') {
                  if (!isSub && lastText) needsParaBreak = true;
                  yield {
                    type: 'tool_use',
                    id: block.id,
                    name: isSub ? `subagent · ${block.name}` : block.name,
                    input: block.input,
                  };
                } else if (block.type === 'text' && block.text) {
                  if (isSub) {
                    const snippet = block.text.trim().replace(/\s+/g, ' ').slice(0, 110);
                    if (snippet) yield { type: 'thinking_delta', text: `[subagent] ${snippet}\n` };
                  } else if (!obj.error && !lastText) {
                    lastText = block.text;
                    yield { type: 'text_delta', text: block.text };
                  }
                }
              }
              continue;
            }

            if (obj.type === 'user' && obj.message?.content) {
              for (const block of obj.message.content) {
                if (block.type === 'tool_result') {
                  yield {
                    type: 'tool_result',
                    id: block.tool_use_id,
                    isError: Boolean(block.is_error),
                    output: typeof block.content === 'string'
                      ? block.content.slice(0, 1200)
                      : JSON.stringify(block.content).slice(0, 1200),
                  };
                }
              }
              continue;
            }

            if (obj.type === 'result') {
              if (obj.session_id) threadId = obj.session_id;
              const u = obj.usage || {};
              const resultTokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
              contextTokens = lastTurnContextTokens || resultTokens;
              if (obj.is_error) {
                const msg = obj.result || 'Claude returned an error';
                yield { type: 'error', message: msg, rateLimited: isQuotaError(msg) };
              } else if (obj.result && !lastText) {
                lastText = obj.result;
                yield { type: 'text_delta', text: obj.result };
              }
              try { child.stdin.end(); } catch {}
              yield { type: 'done', threadId, text: lastText, contextTokens };
              return;
            }
          }

          const code = await new Promise((resolve) => {
            if (child.exitCode !== null) return resolve(child.exitCode);
            child.once('close', resolve);
          });
          if (code !== 0) {
            const msg = stderr.trim() || `Claude exited with code ${code}`;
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
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2000).unref();
        },
      };
    },
  };
}
