// Routes: Settings > Schedules. The signed-in owner sees every job on Neon's clock, adds and edits them, pauses them and runs them now.
// Agents have their own, narrower tools (gateway/tools/clock.mjs: watches and asks only); no agent token reaches these routes.
import { NEXT } from './next.mjs';

const view = (jobs, j) => (j ? { ...j, running: jobs.running(j.id) } : null);

export async function jobsRoutes({ jobs, json, body, audit }, { req, res, parts, who }) {
  if (!(parts[0] === 'settings' && parts[1] === 'jobs')) return NEXT;
  if (who.kind !== 'ui') return json(res, 403, { error: 'settings are for the signed-in user only' });
  if (!jobs) return json(res, 404, { error: 'the schedule is off' });
  const log = (op, summary) => audit?.({ at: new Date().toISOString(), caller: who.user, tool: 'schedule', op, summary });
  const all = () => jobs.list().map((j) => view(jobs, j));
  try {
    if (!parts[2]) {
      if (req.method === 'GET') return json(res, 200, { jobs: all(), kinds: jobs.kinds() });
      if (req.method === 'POST') { const b = (await body(req, 20000)) ?? {}; const j = jobs.add(b); log('add', `${j.name} (${j.kind})`); return json(res, 200, { job: view(jobs, jobs.get(j.id)), jobs: all() }); }
    }
    const id = decodeURIComponent(parts[2] ?? '');
    if (parts[2] && !parts[3]) {
      if (req.method === 'PUT') { const b = (await body(req, 20000)) ?? {}; const j = jobs.update(id, b); if (!j) return json(res, 404, { error: 'no such job' }); log('edit', j.name); return json(res, 200, { job: view(jobs, jobs.get(j.id)), jobs: all() }); }
      if (req.method === 'DELETE') { const j = jobs.remove(id); if (!j) return json(res, 404, { error: 'no such job' }); log('remove', j.name); return json(res, 200, { jobs: all() }); }
    }
    if (parts[3] === 'pause' && req.method === 'POST') { const b = (await body(req, 200)) ?? {}; const j = jobs.pause(id, b.paused !== false); if (!j) return json(res, 404, { error: 'no such job' }); log(j.paused ? 'pause' : 'resume', j.name); return json(res, 200, { jobs: all() }); }
    if (parts[3] === 'run' && req.method === 'POST') {
      if (!jobs.get(id)) return json(res, 404, { error: 'no such job' });
      log('run', id);
      // a long task (distill, snapshot) keeps running after the reply; the page shows it as running and refreshes
      const done = jobs.runNow(id).catch(() => null), first = await Promise.race([done, new Promise((r) => setTimeout(() => r(null), 15000))]);
      return json(res, 200, { job: view(jobs, jobs.get(id)), finished: !!first, jobs: all() });
    }
  } catch (e) { return json(res, e.tool ? 400 : e.status ?? 500, { error: String(e.message || e).slice(0, 500) }); }
  return json(res, 404, { error: 'not found' });
}
