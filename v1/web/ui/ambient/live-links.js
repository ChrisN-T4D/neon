// Old links into the classic shell used hash routes (#/chat, #/projects?p=<id>, #/write ...). The desktop tray, bookmarks
// and notifications still carry them, so the Ambient UI maps each one onto its own page. Pure, so it is easy to test.

const PROJECT_ID = /^[A-Za-z0-9._-]{1,80}$/;

// classic route -> where it lands in Ambient. "code" was the Job Board, which is retired; its old links land on Projects.
const ROUTES = {
  home: { page: 'home' },
  chat: { page: 'chat' },
  projects: { page: 'projects' },
  plans: { page: 'projects' },
  code: { page: 'projects' },
  write: { page: 'workbench', tool: 'genoffice' },
  office: { page: 'workbench', tool: 'genoffice' },
  money: { page: 'workbench', tool: 'money' },
  coding: { page: 'workbench', tool: 'terminal' },
  mockup: { page: 'workbench', tool: 'mockups' },
};

// "#/projects?p=neon" -> { page: 'projects', project: 'neon' }. Anything that is not a known classic route gives null.
export function classicHashTarget(hash) {
  const m = /^#\/([a-z]+)(?:\?(.*))?$/i.exec(String(hash || ''));
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (!Object.hasOwn(ROUTES, name)) return null; // "constructor" and friends are not routes
  const route = ROUTES[name];
  const target = { ...route };
  if (route.page === 'projects') {
    const p = new URLSearchParams(m[2] || '').get('p');
    if (p && PROJECT_ID.test(p)) target.project = p;
  }
  return target;
}
