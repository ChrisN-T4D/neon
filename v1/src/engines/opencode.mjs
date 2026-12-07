import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

export function createOpenCodeRunner(spec) {
  return {
    id: spec.id,
    label: spec.label,
    tier: spec.tier || 'local',
    contextCap: spec.contextCap || 48000,
    supportsSteer: false,

    start({ prompt, cwd, systemPrompt, resume, mcpConfig, model, env = {} }) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon1-opencode-'));
      const configDir = path.join(tmpDir, 'opencode');
      fs.mkdirSync(configDir, { recursive: true });

      const baseUrl = spec.baseUrl || 'http://127.0.0.1:11434/v1';
      const targetModel = model || spec.model || 'local/default';
      const modelId = targetModel.includes('/') ? targetModel.split('/').slice(1).join('/') : targetModel;

      const mcp = {};
      for (const [name, cfg] of Object.entries(mcpConfig || {})) {
        if (cfg.transport === 'http') {
          mcp[name] = {
            type: 'remote',
            url: cfg.url,
            enabled: true,
            ...(cfg.headers && Object.keys(cfg.headers).length ? { headers: cfg.headers } : {}),
          };
        } else if (cfg.transport === 'stdio') {
          mcp[name] = {
            type: 'local',
            command: [cfg.command, ...(cfg.args || [])],
            enabled: true,
            ...(cfg.env ? { environment: cfg.env } : {}),
          };
        }
      }

      const ocConfig = {
        $schema: 'https://opencode.ai/config.json',
        provider: {
          local: {
            npm: '@ai-sdk/openai-compatible',
            name: spec.label || 'Local Model',
            options: {
              baseURL: baseUrl,
              apiKey: 'local',
              headerTimeout: false,
            },
            models: {
              [modelId]: {
                name: modelId,
                limit: { context: spec.contextCap || 48000, output: 8192 },
              },
            },
          },
        },
        model: `local/${modelId}`,
        mcp,
      };
      const ocConfigPath = path.join(configDir, 'opencode.json');
      fs.writeFileSync(ocConfigPath, JSON.stringify(ocConfig, null, 2));

      const fullPrompt = !resume && systemPrompt
        ? `${systemPrompt}\n\n---\n\n${prompt}`
        : prompt;

      const args = [
        'run',
        '--standalone',
        '--format', 'json',
        '--model', `local/${modelId}`,
      ];
      if (spec.autoApprove !== false) {
        args.push('--auto');
      }
      if (resume) {
        args.push('--session', resume);
      }
      args.push(fullPrompt);

      const child = spawn(spec.bin, args, {
        cwd: cwd || process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...env,
          OPENCODE_CONFIG: ocConfigPath,
          XDG_CONFIG_HOME: tmpDir,
        },
      });

      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });

      const cleanup = () => {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      };

      const events = (async function* () {
        const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
        let threadId = resume || null;
        let lastText = '';
        let contextTokens = 0;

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

            if (obj.sessionID && obj.sessionID !== threadId) {
              threadId = obj.sessionID;
              yield { type: 'session', threadId };
            }

            if (obj.type === 'text' && obj.part?.text) {
              lastText += obj.part.text;
              yield { type: 'text_delta', text: obj.part.text };
              continue;
            }

            if (obj.type === 'reasoning' && obj.part?.text) {
              yield { type: 'thinking_delta', text: obj.part.text };
              continue;
            }

            if (obj.type === 'tool_use' && obj.part) {
              yield {
                type: 'tool_use',
                id: obj.part.callID || obj.part.id,
                name: obj.part.tool,
                input: obj.part.state?.input,
              };
              if (obj.part.state?.status === 'completed' || obj.part.state?.status === 'error') {
                yield {
                  type: 'tool_result',
                  id: obj.part.callID || obj.part.id,
                  isError: obj.part.state?.status === 'error',
                  output: String(obj.part.state?.output || obj.part.state?.error || '').slice(0, 1200),
                };
              }
              continue;
            }

            if (obj.type === 'step_finish' && obj.part?.tokens) {
              const t = obj.part.tokens;
              contextTokens = (t.input || 0) + (t.cache?.read || 0);
              continue;
            }

            if (obj.type === 'error') {
              yield { type: 'error', message: obj.error?.message || JSON.stringify(obj.error) };
            }
          }

          const code = await new Promise((resolve) => {
            if (child.exitCode !== null) return resolve(child.exitCode);
            child.once('close', resolve);
          });
          if (code !== 0) {
            yield { type: 'error', message: stderr.trim() || `OpenCode exited with code ${code}` };
          }
          yield { type: 'done', threadId, text: lastText, contextTokens };
        } finally {
          cleanup();
        }
      })();

      return {
        events,
        steer: () => false,
        cancel: () => {
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2000).unref();
        },
      };
    },
  };
}
