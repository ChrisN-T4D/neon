// Only aggregate readings enter routing. Sending never waits for network.
export function createRoutingSnapshot({ claude, codex, queue, now = Date.now, maxAgeMs = 10 * 60_000 }) {
  let value = {}, at = -Infinity, refreshing = null;
  return {
    read: () => now() - at <= maxAgeMs ? value : {},
    refresh() {
      if (refreshing) return refreshing;
      refreshing = Promise.allSettled([
        Promise.resolve().then(claude), Promise.resolve().then(codex), Promise.resolve().then(queue),
      ]).then(([c, x, q]) => {
        const fresh = (r) => r.status === 'fulfilled' && !r.value?.stale ? r.value : null;
        value = { usage: { 'claude-code': fresh(c), codex: fresh(x) }, queue: q.status === 'fulfilled' ? q.value : null, brokerUp: q.status === 'fulfilled' }; // brokerUp false = the local model did not answer: student-data work (and any explicit local model pick) is then refused, not sent to the cloud
        at = now();
      }).finally(() => { refreshing = null; });
      return refreshing;
    },
  };
}
