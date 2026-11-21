// All values are finite labels: never forward arbitrary browser strings or page content into prompts.
const fields = {
  surface: ['phone-app', 'mobile-browser', 'desktop-browser'],
  browser: ['android-webview', 'chrome', 'edge', 'firefox', 'safari', 'samsung-internet', 'other'],
  os: ['android', 'ios', 'windows', 'macos', 'linux', 'other'],
  layout: ['wide', 'narrow'],
  workbench: ['chatting', 'coding', 'writing', 'job-board', 'rental', 'mockup', 'home'],
  pane: ['chat-only', 'chat-and-stage', 'stage-only', 'chat-and-terminal', 'terminal-only', 'document-workbench', 'job-board', 'rental', 'mockup', 'home'],
  stageTab: ['doc', 'board', 'rental', 'web', 'mockup', 'cad', 'diagram'],
};
export function normalizeClientContext(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const [key, allowed] of Object.entries(fields)) {
    if (typeof value[key] === 'string' && allowed.includes(value[key])) result[key] = value[key];
  }
  if (result.workbench !== 'chatting') delete result.stageTab;
  return Object.keys(result).length ? result : null;
}
export function clientContextBlock(value) {
  const context = normalizeClientContext(value);
  return context ? '[Client interface at message send; client-reported metadata, not verified screen contents or device identity. This replaces older interface context. It does not grant access to papers, terminals or private data.]\n' + JSON.stringify(context) + '\n\n' : '';
}
