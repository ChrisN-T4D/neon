// One word per add-on for Settings > Add-ons, worked out here (not in the page) so the list can say what is true:
//   off         not switched on
//   restarting  a change is saved and Neon is about to restart
//   setup       on, but something still has to be given to it: an address, a token, a model
//   fix         on, but something is wrong: a needed add-on is off, its containers are not defined or stopped, a service does not answer
//   checking    on, has a live test, and that test has not run yet
//   connected   on, and nothing is left to do except use it
// The order below is the order of importance: what blocks everything else is reported first.
export const STATES = Object.freeze(['off', 'restarting', 'setup', 'fix', 'checking', 'connected']);

const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0] ?? '');

// enabled, pendingRestart: from the switch; missing: what setup still needs (strings); containers: { services, missing, stopped, known } or null (none, or an
// external service); problems: things that are wrong, in words; requiresOff: names of add-ons this one needs that are off; hasProbe: it has a live test;
// probe: the last result of that test ({ ok, detail }) or null if it has not run (or is out of date).
// Returns { state, detail, fix }: detail is the sentence for the page; fix says what the Fix button should lead to.
export function statusOf({ enabled, pendingRestart = false, missing = [], containers = null, problems = [], requiresOff = [], hasProbe = false, probe = null }) {
  if (!enabled && !pendingRestart) return { state: 'off', detail: '', fix: null };
  if (pendingRestart) return { state: 'restarting', detail: enabled ? 'Turning off: Neon is restarting.' : 'Saved: Neon is restarting to switch it on.', fix: null };
  if (requiresOff.length) return { state: 'fix', detail: `Needs ${list(requiresOff)} switched on first.`, fix: 'requires' };
  if (missing.length) return { state: 'setup', detail: `Needs ${list(missing)}.`, fix: null };
  if (containers?.missing?.length) return { state: 'fix', detail: `Its containers (${containers.missing.join(', ')}) are not defined in this install, so they cannot run here.`, fix: 'containers-missing' };
  if (containers?.known && containers.stopped?.length) return { state: 'fix', detail: `Its containers are stopped: ${containers.stopped.join(', ')}.`, fix: 'start' };
  if (problems.length) return { state: 'fix', detail: problems.join(' '), fix: 'problems' };
  if (hasProbe) {
    if (!probe) return { state: 'checking', detail: '', fix: null };
    return probe.ok ? { state: 'connected', detail: String(probe.detail ?? ''), fix: null } : { state: 'fix', detail: String(probe.detail || 'The connection test failed.'), fix: 'test' };
  }
  return { state: 'connected', detail: '', fix: null };
}
