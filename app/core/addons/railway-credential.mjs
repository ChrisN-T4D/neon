// The Railway add-on needs one entry in credentials.json (the registry of what assistants may USE but never read): "railway-api", pointing at the
// token saved in Settings > Tokens as "railway". Clicking Connect on the Railway card writes it, so nobody has to hand-edit the file. It never holds a value.
import { existsSync, readFileSync, writeFileSync, renameSync, chmodSync, statSync } from 'node:fs';

export const RAILWAY_API = Object.freeze({
  description: 'Railway API (set up from Settings > Add-ons)',
  env: { TOKEN: 'store:railway' },
  api: { kind: 'graphql', url: 'https://backboard.railway.com/graphql/v2', tokenEnv: 'TOKEN' },
});

export function createRailwayCredential({ file }) {
  const read = () => {
    if (!existsSync(file)) return {};
    let raw; try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw Object.assign(new Error(`credentials.json is not valid JSON (${e.message}). Fix or remove it, then press Connect again; Neon will not overwrite it.`), { status: 409 }); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Object.assign(new Error('credentials.json must be an object of credentials. Fix it, then press Connect again; Neon will not overwrite it.'), { status: 409 });
    return raw;
  };
  return {
    exists() { try { return !!read()['railway-api']?.api; } catch { return false; } },
    // Adds the entry when it is missing; an entry you wrote yourself is left exactly as it is. The file stays owner-only (the broker refuses a looser one).
    ensure() {
      const all = read();
      if (all['railway-api']) return false;
      all['railway-api'] = RAILWAY_API;
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file);
      if (statSync(file).mode & 0o077) chmodSync(file, 0o600);
      return true;
    },
  };
}
