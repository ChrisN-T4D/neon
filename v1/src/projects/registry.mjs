import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, readJson, writeJsonAtomic } from '../config.mjs';
import { ENV_NAME } from '../tokens/store.mjs';

// { ENV_NAME: tokenName } — which saved tokens a project's sessions and jobs get as env vars
export function cleanEnvMap(map) {
  const out = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
  for (const [k, v] of Object.entries(map)) {
    if (ENV_NAME.test(k) && typeof v === 'string' && v.trim()) out[k] = v.trim().toLowerCase();
  }
  return out;
}

export class ProjectRegistry {
  constructor({ configDir = CONFIG_DIR } = {}) {
    this.filePath = path.join(configDir, 'projects.json');
    this.projects = [];
    this.reload();
  }

  reload() {
    const raw = readJson(this.filePath, { projects: [] });
    this.projects = Array.isArray(raw.projects) ? raw.projects : [];
    return this.projects;
  }

  save() {
    writeJsonAtomic(this.filePath, { projects: this.projects });
  }

  list() {
    return this.projects.map((p) => ({
      ...p,
      exists: fs.existsSync(p.path),
    }));
  }

  get(id) {
    return this.projects.find((p) => p.id === id) || null;
  }

  add({ id, name, path: repoPath, previewUrl = '', previewSsoToken = '', previewDirect = false, mcps = [], env = {}, localOnly = false, description = '' }) {
    const cleanId = (id || name || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
    if (!cleanId) throw new Error('Project id or name is required');
    if (!repoPath) throw new Error('Canonical repo path is required');
    if (this.get(cleanId)) throw new Error(`Project already exists: ${cleanId}`);
    const cleanSsoToken = typeof previewSsoToken === 'string' ? previewSsoToken.trim().toLowerCase() : '';
    const entry = {
      id: cleanId,
      name: name || cleanId,
      path: path.resolve(repoPath),
      previewUrl: previewUrl || '',
      ...(cleanSsoToken ? { previewSsoToken: cleanSsoToken } : {}),
      ...(previewDirect === true ? { previewDirect: true } : {}),
      mcps: Array.isArray(mcps) ? [...new Set(mcps)] : [],
      env: cleanEnvMap(env),
      localOnly: Boolean(localOnly),
      description,
    };
    this.projects.push(entry);
    this.save();
    return entry;
  }

  update(id, patch = {}) {
    const proj = this.get(id);
    if (!proj) throw new Error(`Unknown project: ${id}`);
    if (typeof patch.name === 'string') proj.name = patch.name;
    if (typeof patch.previewUrl === 'string') proj.previewUrl = patch.previewUrl;
    if (typeof patch.previewSsoToken === 'string') {
      const cleanSsoToken = patch.previewSsoToken.trim().toLowerCase();
      if (cleanSsoToken) proj.previewSsoToken = cleanSsoToken;
      else delete proj.previewSsoToken;
    }
    // true = the Previews frame loads previewUrl itself instead of going through /preview/<id>/.
    if (typeof patch.previewDirect === 'boolean') {
      if (patch.previewDirect) proj.previewDirect = true;
      else delete proj.previewDirect;
    }
    if (typeof patch.localOnly === 'boolean') proj.localOnly = patch.localOnly;
    if (typeof patch.description === 'string') proj.description = patch.description;
    if (Array.isArray(patch.mcps)) proj.mcps = [...new Set(patch.mcps)];
    if (patch.env && typeof patch.env === 'object') proj.env = cleanEnvMap(patch.env);
    this.save();
    return proj;
  }
}
