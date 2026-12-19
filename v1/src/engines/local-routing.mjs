// Shared by chat routing and delegated workers. Each local engine has its own
// endpoint/model; routing metadata describes task fit without guessing from names.
export function selectLocalEngine(registry, { requested = 'auto', task = '', taskType = null, privateOnly = false, preferred = 'opencode', loads = new Map(), available = null, driver = null } = {}) {
  const engines = registry.list ? registry.list() : Object.values(registry.engines || {});
  const usable = (e) => e.tier === 'local' && e.enabled !== false
    && (!driver || (e.driver || e.id) === driver)
    && (!privateOnly || e.routing?.privateAllowed !== false)
    && (!available || available(e.id))
    && !(e.status && (e.status.installed === false || e.status.ready === false || e.status.endpoint?.ok === false));
  if (requested && !['auto', 'local'].includes(requested)) {
    const e = engines.find((e) => e.id === requested);
    if (!e || !usable(e)) throw new Error(`Local engine ${requested} is unavailable or not allowed for this work`);
    return { engineId: e.id, reason: 'explicit local assignment' };
  }
  const type = taskType || (/\b(code|edit|implement|build|test|tests|lint|rename|scaffold|boilerplate|fix)\b/i.test(task) ? 'code' : 'text');
  const candidates = engines.filter(usable).map((e) => {
    const load = Number(loads.get(e.id) || 0);
    const capacity = Math.max(1, Number(e.routing?.maxConcurrent) || 1);
    const fit = e.routing?.tasks?.includes(type) ? 1 : 0;
    return { e, load, pressure: load / capacity, fit, priority: Number(e.routing?.priority) || 0 };
  });
  // Free capacity first, then task fit and owner preference. When all are busy,
  // use the least loaded local queue; never spill private work to a cloud engine.
  candidates.sort((a, b) => Number(a.pressure >= 1) - Number(b.pressure >= 1)
    || (a.pressure >= 1 && b.pressure >= 1 ? a.pressure - b.pressure : 0)
    || b.fit - a.fit || a.pressure - b.pressure || b.priority - a.priority
    || Number(b.e.id === preferred) - Number(a.e.id === preferred) || a.e.id.localeCompare(b.e.id));
  const best = candidates[0];
  if (!best) throw new Error('No eligible local engine is available. No cloud engine was used.');
  return { engineId: best.e.id, reason: `${type} task; ${best.fit ? 'configured task fit' : 'general local worker'}; ${best.load} active delegated runs` };
}
