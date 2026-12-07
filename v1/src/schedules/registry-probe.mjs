import { readTokenFile } from '../config.mjs';

/**
 * A device watch on something that is not a paired computer (a service, a printer) asks the lab's device registry,
 * which knows each device's own checks. Null when no registry is set up.
 */
export function createRegistryProbe({ spec, tokenStore = null, timeoutMs = 10_000 }) {
  if (!spec?.url) return null;
  return async (id) => {
    const token = (spec.tokenName && tokenStore?.get(spec.tokenName)) || readTokenFile(spec.tokenFile);
    let result;
    try {
      const response = await fetch(spec.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'device_status', arguments: { device: id } } }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return { ok: false, detail: `Device registry answered HTTP ${response.status}` };
      result = (await response.json()).result;
    } catch (error) {
      return { ok: false, detail: `Device registry did not answer (${error.cause?.code || error.name})` };
    }
    if (!result || result.isError) return { ok: false, detail: 'Not a paired device or in the device registry' };
    const entry = JSON.parse(result.content[0].text)[id];
    if (entry?.overall === 'up') return { ok: true, detail: 'Up' };
    if (!entry?.probes?.length) return { ok: false, detail: 'The device registry has no check for it' };
    const failed = entry.probes.filter((p) => !p.ok).map((p) => p.probe);
    return { ok: false, detail: `${entry.overall} (${failed.join(', ')} failing)` };
  };
}
