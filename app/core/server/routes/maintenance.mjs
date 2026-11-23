// Routes: Settings > Maintenance. Neon only links to the maintenance channel and says whether it answers; it never proxies it, so a broken
// Neon cannot break the way in for repairs.
import { NEXT } from './next.mjs';

export async function maintenanceRoutes({ maintenance, moduleSetup = null, addonControl = null, json, body }, { req, res, parts, who }) {
  if (!(parts[0] === 'settings' && parts[1] === 'maintenance')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
  // Switched on but nothing behind it yet is not "off": say what is missing so the tab can offer the next step (never a trip back to Add-ons).
  const setup = moduleSetup?.maintenance;
  if (parts[2] === 'address' && !parts[3] && req.method === 'POST') { // connect a maintenance channel you already run
    if (!addonControl) return json(res, 404, { error: 'not available here' });
    try {
      const done = await addonControl.connect('maintenance', (await body(req, 2000)) ?? {});
      return json(res, 200, { ...done, restart: await addonControl.restart() });
    } catch (e) { return json(res, e.status ?? 400, { error: String(e.message || e).slice(0, 400), ...(e.field ? { field: e.field } : {}) }); }
  }
  if (!maintenance) return setup?.enabled ? json(res, 200, { configured: false, mode: setup.mode, missing: setup.missing }) : json(res, 404, { error: 'the Maintenance channel is off' });
  if (req.method !== 'GET' || parts[2]) return json(res, 404, { error: 'not found' });
  return json(res, 200, { mode: maintenance.mode, url: maintenance.url, status: await maintenance.probe() });
}
