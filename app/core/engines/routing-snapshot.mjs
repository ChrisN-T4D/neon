// Only aggregate readings enter routing. Sending never waits for network.
export function createRoutingSnapshot({ claude, codex, agy = null, queue, slots = null, cooldowns = null, now = Date.now, maxAgeMs = 10 * 60_000 }) {
  let value = {}, at = -Infinity, refreshing = null;
  const cooling = () => { try { return cooldowns ? { cooldowns: cooldowns() ?? {} } : {}; } catch { return {}; } }; // read live: a limit hit a moment ago counts for the very next message
  return {
    read: () => ({ ...(now() - at <= maxAgeMs ? value : {}), ...cooling() }),
    refresh() {
      if (refreshing) return refreshing;
      refreshing = Promise.allSettled([
        Promise.resolve().then(claude), Promise.resolve().then(codex), Promise.resolve().then(queue), Promise.resolve().then(() => slots?.() ?? []), Promise.resolve().then(() => agy?.() ?? null),
      ]).then(([c, x, q, s, g]) => {
        // A stale reading counts only when it is the remembered one (quotas/memory.mjs), which drops windows that have reset since.
        const usable = (r) => r.status === 'fulfilled' && r.value && (!r.value.stale || r.value.lastKnown) ? r.value : null;
        value = { usage: { 'claude-code': usable(c), codex: usable(x), ...(agy ? { agy: usable(g) } : {}) }, queue: q.status === 'fulfilled' ? q.value : null, brokerUp: q.status === 'fulfilled', slots: s.status === 'fulfilled' && Array.isArray(s.value) ? s.value : [] }; // slots: the model slot list (core/engines/slots.mjs), the same one Home and the card gate read; brokerUp false = the local model did not answer: student-data work (and any explicit local model pick) is then refused, not sent to the cloud
        at = now();
      }).finally(() => { refreshing = null; });
      return refreshing;
    },
  };
}
