// Routes: Settings > Maintenance. Neon only links to the maintenance channel and says whether it answers; it never proxies it, so a broken
// Neon cannot break the way in for repairs.
import { NEXT } from './next.mjs';

export async function maintenanceRoutes({ maintenance, json }, { req, res, parts, who }) {
  if (!(parts[0] === 'settings' && parts[1] === 'maintenance')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
  if (!maintenance) return json(res, 404, { error: 'the Maintenance channel is off' });
  if (req.method !== 'GET' || parts[2]) return json(res, 404, { error: 'not found' });
  return json(res, 200, { mode: maintenance.mode, url: maintenance.url, status: await maintenance.probe() });
}
