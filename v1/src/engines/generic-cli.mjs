import { spawn } from 'node:child_process';
import { isQuotaError } from '../lab/quotas.mjs';

/**
 * Fallback driver for any future CLI added via `neon1 engines add`.
 * Uses `argsTemplate` (default `["-p", "{prompt}"]`) and streams stdout verbatim.
 */
export function createGenericCliRunner(spec) {
  return {
    id: spec.id,
    label: spec.label,
    tier: spec.tier || 'frontier',
    contextCap: spec.contextCap || 100000,
    supportsSteer: false,

    start({ prompt, cwd, systemPrompt, env = {} }) {
      const fullPrompt = systemPrompt ? `${systemPrompt}\n\n---\n\n${prompt}` : prompt;
      const template = spec.argsTemplate || ['-p', '{prompt}'];
      const args = template.map((a) => (a === '{prompt}' ? fullPrompt : a));

      const child = spawn(spec.bin, args, {
        cwd: cwd || process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
      });

      let stderr = '';
      child.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(-4000); }); // only the tail is shown on exit

      const events = (async function* () {
        let text = '';
        for await (const chunk of child.stdout) {
          const s = chunk.toString('utf8');
          text += s;
          yield { type: 'text_delta', text: s };
        }
        const code = await new Promise((resolve) => {
          if (child.exitCode !== null) return resolve(child.exitCode);
          child.once('close', resolve);
        });
        if (code !== 0) {
          const msg = stderr.trim() || `${spec.id} exited with code ${code}`;
          yield { type: 'error', message: msg, rateLimited: isQuotaError(msg) };
        }
        yield { type: 'done', threadId: null, text, contextTokens: 0 };
      })();

      return {
        events,
        steer: () => false,
        cancel: () => {
          try { child.kill('SIGTERM'); } catch {}
        },
      };
    },
  };
}
