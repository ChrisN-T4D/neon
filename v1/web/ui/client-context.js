'use strict';
// Interface metadata only. Never inspect frame contents, URLs, document names or terminal text.
(() => {
  const collect = () => {
    const ua = navigator.userAgent || '';
    const app = !!window.NeonApp;
    const mobile = app || navigator.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    const browser = app ? 'android-webview' : /Edg(?:e|A|iOS)?\//.test(ua) ? 'edge' : /SamsungBrowser\//.test(ua) ? 'samsung-internet' : /Firefox\/|FxiOS\//.test(ua) ? 'firefox' : /Chrome\/|CriOS\//.test(ua) ? 'chrome' : /Safari\//.test(ua) ? 'safari' : 'other';
    const os = /Android/i.test(ua) ? 'android' : /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) ? 'ios' : /Windows/i.test(ua) ? 'windows' : /Macintosh|Mac OS/i.test(ua) ? 'macos' : /Linux/i.test(ua) ? 'linux' : 'other';
    const name = location.hash.replace(/^#\/?/, '').split('?')[0];
    const workbench = { chat: 'chatting', coding: 'coding', write: 'writing', office: 'office', code: 'job-board', rental: 'rental', mockup: 'mockup', home: 'home' }[name] || 'home';
    const view = document.getElementById('view-' + ({chatting:'chat', 'job-board':'code', writing:'write'}[workbench] || workbench));
    const root = view?.querySelector('.chatsplit');
    const wide = innerWidth >= 1000;
    let pane = {writing:'document-workbench', 'job-board':'job-board', rental:'rental', mockup:'mockup', home:'home'}[workbench] || 'chat-only';
    let stageTab;
    if (workbench === 'chatting' && root) {
      stageTab = root.querySelector('.stage-tab[aria-selected="true"]')?.dataset.tab;
      pane = wide ? (root.classList.contains('stage-closed') ? 'chat-only' : 'chat-and-stage') : (root.dataset.narrow === 'stage' ? 'stage-only' : 'chat-only');
    }
    if (workbench === 'coding' && root) pane = wide ? 'chat-and-terminal' : (root.dataset.narrow === 'stage' ? 'terminal-only' : 'chat-only');
    if (!['chat-and-stage', 'stage-only'].includes(pane)) stageTab = undefined; // a hidden Stage tab is not on the user's screen, so Neon is not told about it
    return { surface: app ? 'phone-app' : mobile ? 'mobile-browser' : 'desktop-browser', browser, os, layout: wide ? 'wide' : 'narrow', workbench, pane, ...(stageTab ? {stageTab} : {}) };
  };
  window.neonClientContext = collect;
  window.neonDeviceLabel = () => {
    const { surface, browser, os } = collect();
    if (surface === 'phone-app') return 'Phone (Android app)';
    const browserName = { chrome: 'Chrome', firefox: 'Firefox', safari: 'Safari', edge: 'Edge', 'samsung-internet': 'Samsung Internet' }[browser];
    const osName = { android: 'Android', ios: 'iOS', windows: 'Windows', macos: 'macOS', linux: 'Linux' }[os];
    const kind = surface === 'mobile-browser' ? 'Phone' : 'Desktop';
    return browserName && osName ? `${kind} (${browserName} on ${osName})` : kind;
  };
  // Metadata explicitly published by the same-origin Writing app; never frame text.
  window.neonActiveDocument = () => {
    const c=collect(); let frame;
    if(c.workbench==='writing') frame=document.querySelector('#view-write iframe');
    else if(c.workbench==='chatting' && c.stageTab==='doc' && ['chat-and-stage','stage-only'].includes(c.pane)) frame=document.querySelector('#view-chat .p-doc iframe');
    try { return frame?.contentWindow?.neonDocumentContext?.() ?? null; } catch { return null; }
  };
  // Which conversation the chat panel shows and sends to. A Writing document has its OWN Neon session (the server keeps one per user and exact document path);
  // the main Neon chat is another. `forceMain` is the user choosing the main chat while a document is open. The chat never mixes the two: a message goes to
  // the session shown, and only a document session ever carries document context.
  window.neonChatRoute = {
    select: (doc, forceMain = false) => (doc && typeof doc.path === 'string' && doc.path && !forceMain ? { key: `doc:${doc.path}`, path: doc.path } : { key: 'main', path: null }),
    query: (path) => (path ? `?document=${encodeURIComponent(path)}` : ''),
  };
})();
