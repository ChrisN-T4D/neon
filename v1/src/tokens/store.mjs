import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir } from '../config.mjs';

const VALID_NAME = /^[a-z0-9][a-z0-9_-]{0,48}$/i;
export const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;

/**
 * Token vault stored under data/tokens/<name>.tok with 0600 permissions.
 * Values are NEVER returned by list() or HTTP routes (the UI only writes them), but the
 * sessions and jobs of a project DO get the ones that project maps in its `env`
 * ({ ENV_NAME: tokenName }) as environment variables, so a session can just run
 * `railway up` or call an API without a broker or an approval step. See envFor().
 */
export class TokenStore {
  constructor({ dataDir = DATA_DIR } = {}) {
    this.dir = ensureDir(path.join(dataDir, 'tokens'));
    try { fs.chmodSync(this.dir, 0o700); } catch {}
  }

  #normalize(name) {
    const clean = String(name || '').trim().toLowerCase();
    if (!VALID_NAME.test(clean)) {
      throw new Error('Token name must be 1-49 letters, digits, hyphens, or underscores');
    }
    return clean;
  }

  #file(name) {
    return path.join(this.dir, `${this.#normalize(name)}.tok`);
  }

  list() {
    if (!fs.existsSync(this.dir)) return [];
    const out = [];
    for (const f of fs.readdirSync(this.dir).sort()) {
      if (!f.endsWith('.tok')) continue;
      const full = path.join(this.dir, f);
      try {
        const st = fs.statSync(full);
        out.push({
          name: f.slice(0, -4),
          set: st.size > 0,
          updatedAt: st.mtime.toISOString(),
        });
      } catch {}
    }
    return out;
  }

  set(name, value) {
    const clean = this.#normalize(name);
    const secret = String(value || '').trim();
    if (!secret) throw new Error('Token value cannot be empty');
    const file = this.#file(clean);
    fs.writeFileSync(file, secret + '\n', { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
    return { name: clean, set: true, updatedAt: new Date().toISOString() };
  }

  get(name) {
    try {
      return fs.readFileSync(this.#file(name), 'utf8').trim();
    } catch {
      return '';
    }
  }

  /**
   * Environment for a project's runs: { ENV_NAME: tokenName } -> { ENV_NAME: value }.
   * Entries whose token is not saved are skipped (so a missing token never breaks a run).
   */
  envFor(map) {
    const out = {};
    if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
    for (const [envName, tokenName] of Object.entries(map)) {
      if (!ENV_NAME.test(envName)) continue;
      let value = '';
      try { value = this.get(tokenName); } catch {}
      if (value) out[envName] = value;
    }
    return out;
  }

  remove(name) {
    const file = this.#file(name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return { name: this.#normalize(name), removed: true };
  }
}
