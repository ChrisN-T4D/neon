import crypto from 'node:crypto';

// Strata, the local model, answers one request at a time. The job broker in front of it queues requests, and for an
// agent run that makes many requests in a row it can also reserve the model: a lease. While one is held, other callers
// wait their turn (or, for a caller that cannot wait, are told at once that the model is busy).
//
// A lease is best effort. If the endpoint is not the broker, or the broker is down or forgot the lease, the run goes on
// as a plain request and the broker still queues it. Only "busy" is ever reported as a problem.

const HEARTBEAT_MS = 30_000;
const LEASE_TTL_SECONDS = 120;
const MAX_WAIT_SECONDS = 1800;

export class ModelBusyError extends Error {
  constructor(info = {}) {
    super(busyMessage(info));
    this.name = 'ModelBusyError';
    this.info = info;
  }
}

export function busyMessage(info = {}) {
  const who = info.active_job || info.lease_holder || 'another request';
  const wait = Number(info.estimated_wait_seconds);
  return `The local model is busy with ${who}${wait > 0 ? ` (about ${Math.round(wait)} s)` : ''}.`;
}

// HTTP header values travel as plain bytes: fetch refuses characters above 255 and the broker's Python side wants ASCII.
// A job label such as "Neon · OpenCode" therefore goes into the header with anything outside printable ASCII turned into
// a hyphen. The lease request body is JSON and keeps the label as written.
export function headerSafe(value) {
  return String(value ?? '')
    .replace(/[^\x20-\x7e]+/g, '-')
    .trim();
}

// The broker lives next to the model endpoint: http://host:11402/v1 -> http://host:11402
export function brokerRoot(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/, '').replace(/\/v1$/, '');
}

// What a 429 from the broker says, or null when the response is not a "model busy" answer.
export async function readBusy(res) {
  if (res.status !== 429) return null;
  const body = await res.json().catch(() => null);
  const err = body?.error || {};
  if (err.code !== 'model_busy' && err.type !== 'model_busy') return null;
  return err;
}

// Starts asking for a lease at once. `ready` settles when the caller may start using the model:
//   { leased: true }                       the model is reserved
//   { leased: false }                      there is no broker to ask, go ahead
//   rejects with ModelBusyError            waitSeconds ran out (0 = do not wait at all)
// `headers` goes on every model request of the run so the broker knows they belong to the lease. They are harmless
// before the lease is granted and for endpoints that are not the broker.
export function createLease({ baseUrl, holder, job, waitSeconds = MAX_WAIT_SECONDS, fetchImpl = fetch, heartbeatMs = HEARTBEAT_MS }) {
  const root = brokerRoot(baseUrl);
  const id = `neon-${crypto.randomBytes(12).toString('hex')}`;
  const label = String(job || holder || 'neon').slice(0, 200);
  const ctrl = new AbortController();
  let granted = false;
  let released = false;
  let timer = null;

  const base = { id, headers: { 'X-Deep-Lease': id, 'X-Deep-Job': headerSafe(label) } };

  const beat = async () => {
    try {
      const res = await fetchImpl(`${root}/api/lease/${id}/renew`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 && granted && !released) {
        // The broker restarted or the lease ran out: from now on this is plain queueing.
        granted = false;
        clearInterval(timer);
      }
    } catch {
      // A missed beat is fine: the lease lasts two minutes without one.
    }
  };

  const ready = (async () => {
    if (!root || !/^https?:\/\//.test(root)) return { leased: false };
    let res;
    try {
      res = await fetchImpl(`${root}/api/lease`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id,
          holder: String(holder || 'neon').slice(0, 80),
          job: label,
          ttl: LEASE_TTL_SECONDS,
          wait_seconds: Math.max(0, Math.min(MAX_WAIT_SECONDS, Number(waitSeconds) || 0)),
        }),
        signal: ctrl.signal,
      });
    } catch {
      return { leased: false }; // aborted by release(), or the broker is unreachable and the request itself will say so
    }
    if (res.status === 200) {
      if (released) {
        // Released while waiting: hand it straight back.
        void fetchImpl(`${root}/api/lease/${id}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) }).catch(() => {});
        return { leased: false };
      }
      granted = true;
      timer = setInterval(beat, heartbeatMs);
      timer.unref?.();
      return { leased: true };
    }
    const busy = await readBusy(res);
    if (busy) throw new ModelBusyError(busy);
    return { leased: false }; // 404 from an endpoint that is not the broker, or anything unexpected
  })();
  // A caller that never looks at `ready` (it was released first) must not crash the process.
  ready.catch(() => {});

  return {
    ...base,
    ready,
    get held() { return granted; },
    // Safe to call any number of times, before or after the lease was granted.
    release() {
      if (released) return;
      released = true;
      clearInterval(timer);
      ctrl.abort();
      if (granted) {
        granted = false;
        void fetchImpl(`${root}/api/lease/${id}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) }).catch(() => {});
      }
    },
  };
}
