import path from 'node:path';
import { CONFIG_DIR, readJson, writeJsonAtomic, readTokenFile } from '../config.mjs';

export class McpResolver {
  constructor({ configDir = CONFIG_DIR, tokenStore = null } = {}) {
    this.configDir = configDir;
    this.tokenStore = tokenStore;
    this.mcpsFile = path.join(configDir, 'mcps.json');
    this.pagesFile = path.join(configDir, 'pages.json');
    this.reload();
  }

  reload() {
    this.servers = readJson(this.mcpsFile, { servers: {} }).servers || {};
    this.pages = readJson(this.pagesFile, { pages: {} }).pages || {};
  }

  saveServers() {
    writeJsonAtomic(this.mcpsFile, { servers: this.servers });
  }

  listServers() {
    return Object.entries(this.servers).map(([id, spec]) => ({
      id,
      ...spec,
      hasToken: Boolean(
        (spec.tokenName && this.tokenStore?.get(spec.tokenName)) ||
        (spec.tokenFile && readTokenFile(spec.tokenFile))
      ),
    }));
  }

  addServer(id, spec) {
    const cleanId = id.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    this.servers[cleanId] = {
      label: spec.label || cleanId,
      transport: spec.transport || 'http',
      ...(spec.url ? { url: spec.url } : {}),
      ...(spec.command ? { command: spec.command, args: spec.args || [] } : {}),
      ...(spec.tokenName ? { tokenName: spec.tokenName } : {}),
      ...(spec.tokenFile ? { tokenFile: spec.tokenFile } : {}),
      ...(spec.description ? { description: spec.description } : {}),
    };
    this.saveServers();
    return { id: cleanId, ...this.servers[cleanId] };
  }

  /**
   * Resolves ONLY the MCP servers active for the current page + optional project.
   * Keeps tool schemas minimal so subscription quota isn't wasted.
   * When localOnly is active, strips memory_write and non-loopback external HTTP MCPs
   * (while keeping memory_read available read-only).
   */
  resolveFor({ page = 'chat', project = null, serverBaseUrl = 'http://127.0.0.1:8900', scopeId = 'main', engineTier = 'frontier', localOnly = false } = {}) {
    const pageSpec = this.pages[page] || this.pages.chat || { mcps: [] };
    const ids = new Set(pageSpec.mcps || []);
    if (project && Array.isArray(project.mcps)) {
      for (const m of project.mcps) ids.add(m);
    }

    const isLoopbackUrl = (raw) => {
      try {
        const host = new URL(raw).hostname.toLowerCase();
        return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
      } catch {
        return false;
      }
    };

    const resolved = {};
    for (const id of ids) {
      const spec = this.servers[id];
      if (!spec) continue;
      if (localOnly) {
        if (id === 'memory_write') continue;
        if (spec.transport === 'http' && !spec.localSafe && !isLoopbackUrl(spec.url)) continue;
      }
      // Avoid recursive local_worker if the active engine IS already local
      if (id === 'neon_core' && engineTier === 'local') {
        resolved[id] = {
          transport: 'http',
          url: `${serverBaseUrl}/mcp/core?scope=${encodeURIComponent(scopeId)}&tier=local`,
          headers: {},
        };
        continue;
      }

      if (spec.transport === 'builtin_http') {
        const sep = spec.path.includes('?') ? '&' : '?';
        resolved[id] = {
          transport: 'http',
          url: `${serverBaseUrl}${spec.path}${sep}scope=${encodeURIComponent(scopeId)}&tier=${encodeURIComponent(engineTier)}`,
          headers: {},
        };
      } else if (spec.transport === 'http' && spec.forceArgs) {
        // goes through Neon (mcp/relay.mjs), which sets those arguments and adds the token itself
        resolved[id] = { transport: 'http', url: `${serverBaseUrl}/mcp/relay/${encodeURIComponent(id)}`, headers: {} };
      } else if (spec.transport === 'http') {
        const headers = {};
        const token = (spec.tokenName && this.tokenStore?.get(spec.tokenName)) || readTokenFile(spec.tokenFile);
        if (token) headers.Authorization = `Bearer ${token}`;
        resolved[id] = {
          transport: 'http',
          url: spec.url,
          headers,
        };
      } else if (spec.transport === 'stdio') {
        resolved[id] = {
          transport: 'stdio',
          command: spec.command,
          args: spec.args || [],
          ...(spec.env ? { env: spec.env } : {}),
        };
      }
    }
    return resolved;
  }
}
