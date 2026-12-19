import { selectLocalEngine } from './local-routing.mjs';
import { parseQuotaReset, relevantQuotaWindows } from '../lab/quotas.mjs';

const COOLDOWN_MS = 15 * 60 * 1000;
const FULL_QUOTA_PCT = 99;
const HOT_QUOTA_PCT = 90;
const STICKY_MARGIN = 15;
const UNKNOWN_SPENT_PCT = 50;

const FRONTIER_COMPLEX_RE = /\b(architect|architecture|design|brainstorm|grill|refactor|debug|investigate|root cause|security|migration|redesign|plan|compare|tradeoff|claude|antigravity|deep)\b/i;
const LOCAL_GRUNT_RE = /\b(summariz|list|find|search|grep|check|status|format|lint|rename|typo|boilerplate|scaffold|readme|docs?|comment|cleanup|clean up|log|logs|convert|parse|extract|sort|count|test|checklist|remind|light|lights|timer|weather|note|memory)\b/i;

export class EngineRouter {
  constructor({ registry, defaults = {}, quotaCollector = null, nowFn = () => Date.now(), tz = undefined }) {
    this.registry = registry;
    this.frontierPreference = defaults.frontierPreference || ['claude', 'agy'];
    this.localEngine = defaults.localEngine || 'opencode';
    this.quotaCollector = quotaCollector;
    this.nowFn = nowFn;
    this.tz = tz;
    this.exhaustedPct = Number.isFinite(defaults.quotaExhaustedPct) ? defaults.quotaExhaustedPct : FULL_QUOTA_PCT;
    this.hotPct = Number.isFinite(defaults.quotaHotPct) ? defaults.quotaHotPct : HOT_QUOTA_PCT;
    this.stickyMargin = Number.isFinite(defaults.quotaStickyMargin) ? defaults.quotaStickyMargin : STICKY_MARGIN;
    this.cooldownUntil = new Map(); // engineId -> unix ms
    this.cooldownInfo = new Map(); // engineId -> { scope, until, reason }
    this.usageCount = new Map(); // engineId -> turns this process
  }

  markRateLimited(engineId, durationOrError = COOLDOWN_MS) {
    const now = this.nowFn();
    let until;
    let scope = 'rate';
    let reason = '';
    if (typeof durationOrError === 'string' && durationOrError.trim()) {
      const parsed = parseQuotaReset(durationOrError, now, this.tz ? { tz: this.tz } : undefined);
      until = parsed.until;
      scope = parsed.scope;
      reason = durationOrError.trim().slice(0, 200);
    } else {
      const dur = Number.isFinite(durationOrError) ? durationOrError : COOLDOWN_MS;
      until = now + dur;
    }
    const prev = this.cooldownUntil.get(engineId) || 0;
    const finalUntil = Math.max(prev, until);
    this.cooldownUntil.set(engineId, finalUntil);
    this.cooldownInfo.set(engineId, { scope, until: finalUntil, reason });
  }

  recordUse(engineId) {
    this.usageCount.set(engineId, (this.usageCount.get(engineId) || 0) + 1);
  }

  getEngineQuota(engineId, now = this.nowFn()) {
    const spec = this.registry.getSpec(engineId);
    const cached = this.quotaCollector?.getCached?.(engineId);
    const windows = relevantQuotaWindows(engineId, cached?.windows || [], {
      model: spec?.model || '',
      now,
    });
    if (!windows.length) {
      return { known: false, spentPct: null, exhausted: false, hot: false, worstWindow: null };
    }
    let worst = windows[0];
    for (const w of windows) {
      if (w.percent > worst.percent) worst = w;
    }
    const spentPct = worst.percent;
    return {
      known: true,
      spentPct,
      exhausted: spentPct >= this.exhaustedPct,
      hot: spentPct >= this.hotPct,
      worstWindow: { kind: worst.kind, label: worst.label, percent: worst.percent, resetsAt: worst.resetsAt || null },
    };
  }

  async refreshQuotas({ force = false, signal = null } = {}) {
    if (!this.quotaCollector?.refresh) return {};
    const engines = this.registry.list().map((e) => ({
      id: e.id,
      label: e.label,
      tier: e.tier,
      bin: e.bin || null,
      resolvedBin: e.status?.bin || e.bin || null,
      enabled: e.enabled !== false,
      ready: Boolean(e.status?.ready),
    }));
    const cloud = engines.filter((e) => e.tier !== 'local' && e.enabled !== false);
    if (!force && cloud.every((e) => this.quotaCollector.isFresh?.(e.id))) {
      return this.quotaCollector.snapshot?.() || {};
    }
    return this.quotaCollector.refresh(cloud, { force, signal });
  }

  isAvailable(engineId) {
    const spec = this.registry.getSpec(engineId);
    if (!spec || spec.enabled === false) return false;
    const until = this.cooldownUntil.get(engineId) || 0;
    if (this.nowFn() < until) return false;
    const st = this.registry.status[engineId];
    if (st) {
      if (!st.installed) return false;
      if (st.auth && st.auth.loggedIn === false) return false;
      if (st.endpoint && !st.endpoint.ok) return false;
    }
    return true;
  }

  #label(engineId) {
    return this.registry.getSpec(engineId)?.label || engineId;
  }

  /** Why an explicitly picked cloud engine may not get through the turn, or null when it looks fine. */
  #manualWarning(engineId) {
    const spec = this.registry.getSpec(engineId);
    if (!spec || spec.tier === 'local') return null;
    const now = this.nowFn();
    const label = this.#label(engineId);
    const until = this.cooldownUntil.get(engineId) || 0;
    if (until > now) {
      const min = Math.max(1, Math.ceil((until - now) / 60000));
      return `${label} hit a usage limit and is paused for about ${min} min. You picked it, so Neon is trying anyway, and switches to another engine if the limit stops it.`;
    }
    const q = this.getEngineQuota(engineId, now);
    if (!q.known) return null;
    const stat = `${q.worstWindow.label} at ${Math.round(q.spentPct)}%`;
    if (q.exhausted) return `${label} ${stat}: its plan looks used up. You picked it, so Neon is trying anyway, and switches to another engine if the limit stops it.`;
    if (q.hot) return `${label} ${stat}: close to its limit. Neon switches to another engine if it runs out.`;
    return null;
  }

  #frontierOrder() {
    const seen = new Set();
    const out = [];
    for (const id of [
      ...this.frontierPreference,
      ...Object.values(this.registry.engines)
        .filter((e) => e.tier === 'frontier')
        .map((e) => e.id),
    ]) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  /**
   * Local-first 2-tier quota-aware auto-routing:
   * - Active localOnly -> local engine (opencode)
   * - Explicit manual engine pick -> honored directly (unless localOnly forces local)
   * - Writing (auto) -> defaults to local engine unless owner explicitly picked another
   * - Voice -> local-first unless user asks for deep/claude/antigravity
   * - Chat & Projects/Jobs (auto) -> routes mechanical/grunt/quick tasks straight to local engine,
   *   and picks Frontier engines (Claude / Antigravity) by live subscription quota headroom,
   *   skipping exhausted (>= 99%) or cooled-down plans instead of defaulting blindly to Claude.
   */
  pick({ requested = 'auto', page = 'chat', localOnly = false, prompt = '', lastEngine = null, escalate = false } = {}) {
    let localEngine = this.localEngine;
    try {
      localEngine = selectLocalEngine(this.registry, { requested: localOnly && this.registry.getSpec(requested)?.tier === 'local' ? requested : 'auto', task: prompt, privateOnly: localOnly, preferred: this.localEngine, available: (id) => this.isAvailable(id) }).engineId;
    } catch (err) {
      if (localOnly || requested === 'local' || page === 'writing') throw err;
    }
    if (localOnly) {
      return { engineId: localEngine, reason: 'local_only' };
    }

    if (requested && requested !== 'auto') {
      if (requested === 'local') {
        return { engineId: localEngine, reason: 'manual_local' };
      }
      if (this.registry.getSpec(requested)) {
        // A manual pick is always honored, but the owner is told when the engine is already near its limit.
        const warning = this.#manualWarning(requested);
        return { engineId: requested, reason: 'manual', ...(warning ? { notice: warning } : {}) };
      }
    }

    if (page === 'writing') {
      return { engineId: localEngine, reason: 'writing_local_default' };
    }

    const text = String(prompt || '').trim();
    const wantsFrontier = FRONTIER_COMPLEX_RE.test(text);
    const isGrunt = LOCAL_GRUNT_RE.test(text);

    // `escalate` is a retry after a cloud engine ran out: the work already needed a cloud engine, so only another cloud
    // engine (or the local model once every plan is used up) is a fit, never the grunt and quick shortcuts below.
    // Voice always prefers local unless explicitly escalating
    if (page === 'voice' && !wantsFrontier && !escalate) {
      if (this.isAvailable(localEngine)) {
        return { engineId: localEngine, reason: 'voice_local_first' };
      }
    }

    // Grunt / mechanical / short quick tasks go straight to local model to preserve frontier quota
    if (this.isAvailable(localEngine) && !wantsFrontier && !escalate) {
      if (isGrunt) {
        return { engineId: localEngine, reason: 'auto_local_grunt' };
      }
      if (page === 'chat' && text.length > 0 && text.length <= 140) {
        return { engineId: localEngine, reason: 'auto_local_quick' };
      }
    }

    // Frontier selection: inspect live plan quotas & cooldowns, skip exhausted plans, and route by headroom.
    const now = this.nowFn();
    const orderedFrontier = this.#frontierOrder();
    const candidates = orderedFrontier.filter((id) => this.isAvailable(id));

    if (candidates.length > 0) {
      const meta = candidates.map((id, prefIdx) => {
        const q = this.getEngineQuota(id, now);
        const effectiveSpent = q.known ? q.spentPct : UNKNOWN_SPENT_PCT;
        return {
          id,
          prefIdx,
          ...q,
          headroom: 100 - effectiveSpent,
        };
      });

      const usable = meta.filter((c) => !c.exhausted);
      if (usable.length === 0) {
        const skipped = meta
          .map((c) => `${this.#label(c.id)} ${c.worstWindow?.label || 'quota'} ${Math.round(c.spentPct)}%`)
          .join(', ');
        return {
          engineId: localEngine,
          reason: 'fallback_local_quota_exhausted',
          notice: `Frontier plans exhausted (${skipped}) — using ${this.#label(localEngine)}.`,
        };
      }

      const anyQuotaKnown = meta.some((c) => c.known);
      if (!anyQuotaKnown) {
        const primary = usable[0].id;
        const primaryCount = this.usageCount.get(primary) || 0;
        const alternate = usable.find((c) => (this.usageCount.get(c.id) || 0) + 6 <= primaryCount);
        const chosen = alternate ? alternate.id : primary;
        return {
          engineId: chosen,
          reason: alternate ? 'auto_quota_balance' : 'auto_frontier',
        };
      }

      // Rank usable frontier plans: healthy (< hotPct) first, then highest headroom, then configured preference.
      const ranked = [...usable].sort(
        (a, b) => Number(a.hot) - Number(b.hot) || b.headroom - a.headroom || a.prefIdx - b.prefIdx,
      );
      let chosen = ranked[0];
      let sticky = false;

      if (lastEngine && lastEngine !== chosen.id) {
        const lastEntry = usable.find((c) => c.id === lastEngine);
        if (lastEntry && !lastEntry.hot && chosen.headroom - lastEntry.headroom <= this.stickyMargin) {
          chosen = lastEntry;
          sticky = true;
        }
      }

      const primaryMeta = meta[0];
      let reason = sticky ? 'auto_quota_sticky' : 'auto_quota_headroom';
      let notice = null;
      if (chosen.id !== primaryMeta.id) {
        const chosenStat = chosen.known ? `${chosen.worstWindow.label} ${Math.round(chosen.spentPct)}%` : 'available';
        if (primaryMeta.exhausted) {
          reason = 'auto_quota_avoided';
          notice = `${this.#label(primaryMeta.id)} ${primaryMeta.worstWindow.label} at ${Math.round(primaryMeta.spentPct)}% — using ${this.#label(chosen.id)} (${chosenStat}).`;
        } else if (primaryMeta.known) {
          notice = `${this.#label(chosen.id)} has more headroom (${chosenStat} vs ${this.#label(primaryMeta.id)} ${Math.round(primaryMeta.spentPct)}%).`;
        }
      } else if (orderedFrontier[0] && orderedFrontier[0] !== chosen.id && (this.cooldownUntil.get(orderedFrontier[0]) || 0) > now) {
        reason = 'auto_quota_avoided';
        notice = `${this.#label(orderedFrontier[0])} is cooling down — using ${this.#label(chosen.id)}.`;
      }

      // Nothing better was available, but the choice is close to its limit: say so, since a long turn may not finish.
      if (!notice && chosen.known && chosen.hot) {
        notice = `${this.#label(chosen.id)} ${chosen.worstWindow.label} at ${Math.round(chosen.spentPct)}%: close to its limit. Neon switches to another engine if it runs out.`;
      }

      return {
        engineId: chosen.id,
        reason,
        ...(notice ? { notice } : {}),
      };
    }

    // Fallback to local if all frontier engines are rate-limited / unavailable
    return { engineId: localEngine, reason: 'fallback_local' };
  }

  snapshot() {
    const now = this.nowFn();
    return Object.keys(this.registry.engines).map((id) => ({
      id,
      available: this.isAvailable(id),
      turnsUsed: this.usageCount.get(id) || 0,
      cooldownRemainingMs: Math.max(0, (this.cooldownUntil.get(id) || 0) - now),
      quota: this.getEngineQuota(id, now),
    }));
  }
}
