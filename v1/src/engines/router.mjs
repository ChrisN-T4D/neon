const COOLDOWN_MS = 15 * 60 * 1000;

const FRONTIER_COMPLEX_RE = /\b(architect|architecture|design|brainstorm|grill|refactor|debug|investigate|root cause|security|migration|redesign|plan|compare|tradeoff|claude|antigravity|deep)\b/i;
const LOCAL_GRUNT_RE = /\b(summariz|list|find|search|grep|check|status|format|lint|rename|typo|boilerplate|scaffold|readme|docs?|comment|cleanup|clean up|log|logs|convert|parse|extract|sort|count|test|checklist|remind|light|lights|timer|weather|note|memory)\b/i;

export class EngineRouter {
  constructor({ registry, defaults = {} }) {
    this.registry = registry;
    this.frontierPreference = defaults.frontierPreference || ['claude', 'agy'];
    this.localEngine = defaults.localEngine || 'opencode';
    this.cooldownUntil = new Map(); // engineId -> unix ms
    this.usageCount = new Map(); // engineId -> turns this process
  }

  markRateLimited(engineId, durationMs = COOLDOWN_MS) {
    this.cooldownUntil.set(engineId, Date.now() + durationMs);
  }

  recordUse(engineId) {
    this.usageCount.set(engineId, (this.usageCount.get(engineId) || 0) + 1);
  }

  isAvailable(engineId) {
    const spec = this.registry.getSpec(engineId);
    if (!spec || spec.enabled === false) return false;
    const until = this.cooldownUntil.get(engineId) || 0;
    if (Date.now() < until) return false;
    const st = this.registry.status[engineId];
    if (st && !st.installed) return false;
    return true;
  }

  /**
   * Local-first 2-tier quota-aware auto-routing:
   * - Active localOnly -> local engine (opencode)
   * - Explicit manual engine pick -> honored directly (unless localOnly forces local)
   * - Writing (auto) -> defaults to local engine unless owner explicitly picked another
   * - Voice -> local-first unless user asks for deep/claude/antigravity
   * - Chat & Projects/Jobs (auto) -> routes mechanical/grunt/quick tasks straight to local engine,
   *   reserving Frontier (Claude / Antigravity) for architecture, brainstorming/grilling, debugging, and complex builds.
   */
  pick({ requested = 'auto', page = 'chat', localOnly = false, prompt = '' } = {}) {
    if (localOnly) {
      return { engineId: this.localEngine, reason: 'local_only' };
    }

    if (requested && requested !== 'auto') {
      if (requested === 'local') {
        return { engineId: this.localEngine, reason: 'manual_local' };
      }
      if (this.registry.getSpec(requested)) {
        return { engineId: requested, reason: 'manual' };
      }
    }

    if (page === 'writing') {
      return { engineId: this.localEngine, reason: 'writing_local_default' };
    }

    const text = String(prompt || '').trim();
    const wantsFrontier = FRONTIER_COMPLEX_RE.test(text);
    const isGrunt = LOCAL_GRUNT_RE.test(text);

    // Voice always prefers local unless explicitly escalating
    if (page === 'voice' && !wantsFrontier) {
      if (this.isAvailable(this.localEngine)) {
        return { engineId: this.localEngine, reason: 'voice_local_first' };
      }
    }

    // Grunt / mechanical / short quick tasks go straight to local model to preserve frontier quota
    if (this.isAvailable(this.localEngine) && !wantsFrontier) {
      if (isGrunt) {
        return { engineId: this.localEngine, reason: 'auto_local_grunt' };
      }
      if (page === 'chat' && text.length > 0 && text.length <= 140) {
        return { engineId: this.localEngine, reason: 'auto_local_quick' };
      }
    }

    // Frontier selection: prefer configured order, skipping cooled-down engines, and balance when one is heavily used
    const candidates = [
      ...this.frontierPreference,
      ...Object.values(this.registry.engines)
        .filter((e) => e.tier === 'frontier' && !this.frontierPreference.includes(e.id))
        .map((e) => e.id),
    ].filter((id) => this.isAvailable(id));

    if (candidates.length > 0) {
      const primary = candidates[0];
      const primaryCount = this.usageCount.get(primary) || 0;
      const alternate = candidates.find((id) => (this.usageCount.get(id) || 0) + 6 <= primaryCount);
      const chosen = alternate || primary;
      return {
        engineId: chosen,
        reason: alternate ? 'auto_quota_balance' : 'auto_frontier',
      };
    }

    // Fallback to local if all frontier engines are rate-limited / unavailable
    return { engineId: this.localEngine, reason: 'fallback_local' };
  }

  snapshot() {
    const now = Date.now();
    return Object.keys(this.registry.engines).map((id) => ({
      id,
      available: this.isAvailable(id),
      turnsUsed: this.usageCount.get(id) || 0,
      cooldownRemainingMs: Math.max(0, (this.cooldownUntil.get(id) || 0) - now),
    }));
  }
}
