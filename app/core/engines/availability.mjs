// Settings > Engines shows each engine in one of three states:
//   setup        never set up here: offer the step that sets it up
//   unavailable  it worked here before (or is configured) but does not now: say briefly why
//   available    connected and usable (green)
// "Worked here before" is remembered in a small seen-list kept by the engine control.
// action: signin (sign-in flow), install (helper install-engines), restart (helper restart-engines), or none.

// manualSignIn: this engine signs in from a terminal on the host (no flow this panel can drive), so the card says how instead of offering a button.
export function engineAvailability(id, s = {}, { seen = false, agentMissing = false, agentDown = false, manualSignIn = null } = {}) {
  const signedIn = !!(s.loggedIn || s.signedIn || s.local); // `local`: a local provider needs no sign-in at all (OpenCode on the local model)
  if (id !== 'claude' && (agentMissing || agentDown)) {
    const reason = agentMissing ? 'the engines container is not part of this install' : 'the engines container is not answering';
    return seen ? { state: 'unavailable', reason, action: agentMissing ? 'install' : 'restart' } : { state: 'setup', reason, action: 'install' };
  }
  if (s.installed && signedIn) return { state: 'available' };
  // Claude Code ships inside the Neon image, so a missing one is fixed by rebuilding the image, not from this panel.
  if (id === 'claude' && !s.installed) return { state: seen ? 'unavailable' : 'setup', reason: 'Claude Code is missing from the Neon image; rebuild it', action: 'none' };
  if (manualSignIn && s.installed) return { state: seen ? 'unavailable' : 'setup', reason: `sign in from a terminal: ${manualSignIn}`, action: 'none' };
  if (!seen) return { state: 'setup', action: s.installed ? 'signin' : 'install' };
  return s.installed ? { state: 'unavailable', reason: 'signed out', action: 'signin' } : { state: 'unavailable', reason: 'no longer installed', action: 'install' };
}

// A local model counts as set up once it has a base URL and a model name; a live probe decides the rest.
export function localAvailability(lm, probe) {
  if (!lm?.baseUrl || !lm?.model) return { state: 'setup' };
  if (probe?.ok) return { state: 'available' };
  return { state: 'unavailable', reason: probe?.error || 'not checked yet' };
}
