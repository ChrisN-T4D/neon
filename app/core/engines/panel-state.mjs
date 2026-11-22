// Shared, side-effect-free labels for Settings > Engines and its fixture tests.
export function enginePanelState(s = {}) {
  if (s.localModel) return s.testing ? 'testing local model' : s.ready ? 'ready (local model)' : 'signed out';
  if (s.installing) return 'installing';
  if (!s.installed) return 'not installed';
  return s.loggedIn || s.signedIn ? 'ready' : 'signed out';
}
