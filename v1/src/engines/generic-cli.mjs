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

      let stderr = '', spawnError = null, stopped = false;
      const exited = new Promise((resolve) => {
        child.on('error', (err) => { spawnError = err; });
        child.on('close', resolve);
      });
      child.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(-4000); }); // only the tail is shown on exit

      const events = (async function* () {
        let text = '';
        for await (const chunk of child.stdout) {
          const s = chunk.toString('utf8');
          text += s;
          yield { type: 'text_delta', text: s };
        }
        const code = await exited;
        if (stopped || spawnError || code !== 0) {
          const msg = stopped ? 'Stopped.' : spawnError?.message || stderr.trim() || `${spec.id} exited with code ${code}`;
          yield { type: 'error', message: msg, rateLimited: isQuotaError(msg) };
        }
        yield { type: 'done', threadId: null, text, contextTokens: 0, status: stopped ? 'cancelled' : undefined };
      })();

      return {
        events,
        steer: () => false,
        cancel: () => {
          stopped = true;
          try { child.kill('SIGTERM'); } catch {}
        },
      };
    },
  };
}
