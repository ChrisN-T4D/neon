// Only aggregate readings enter routing. Sending never waits for network.
export function createRoutingSnapshot({ claude, codex, queue, slots = null, now = Date.now, maxAgeMs = 10 * 60_000 }) {
  let value = {}, at = -Infinity, refreshing = null;
  return {
    read: () => now() - at <= maxAgeMs ? value : {},
    refresh() {
      if (refreshing) return refreshing;
      refreshing = Promise.allSettled([
        Promise.resolve().then(claude), Promise.resolve().then(codex), Promise.resolve().then(queue), Promise.resolve().then(() => slots?.() ?? []),
      ]).then(([c, x, q, s]) => {
        const fresh = (r) => r.status === 'fulfilled' && !r.value?.stale ? r.value : null;
        value = { usage: { 'claude-code': fresh(c), codex: fresh(x) }, queue: q.status === 'fulfilled' ? q.value : null, brokerUp: q.status === 'fulfilled', slots: s.status === 'fulfilled' && Array.isArray(s.value) ? s.value : [] }; // slots: the model slot list (core/engines/slots.mjs), the same one Home and the card gate read; brokerUp false = the local model did not answer: student-data work (and any explicit local model pick) is then refused, not sent to the cloud
        at = now();
      }).finally(() => { refreshing = null; });
      return refreshing;
    },
  };
}
