// Post every event of a run to the session service. Stops on the first rejected event (e.g. policy 403) and cancels the run.
export async function pipeRun(run, { base, token, session }) {
  const url = `${base}/sessions/${encodeURIComponent(session)}/events`;
  let posted = 0;
  for await (const ev of run.events) {
    const r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(ev) });
    if (!r.ok) { run.cancel(); throw new Error(`session service refused ${ev.type}: ${r.status} ${await r.text()}`); }
    posted++;
  }
  return posted;
}
