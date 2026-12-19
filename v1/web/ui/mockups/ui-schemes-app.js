// Interactive controller for the Neon Ambient UI Preview.
// Focused Ambient Presence across Desktop, Tablet, and Mobile with Neon
// standing full-figure down by the bottom text input and real Blender Portal
// Entrance (v39) & Straight Digital Exit (v44) choreography.

import { createFeedWindow } from './ui-schemes-feed.js';
import { NeonSpatialStage } from '/mockups/ui-schemes-stage.js';
import * as Beta from '/mockups/ui-schemes-beta.js';
import * as Phone from '/mockups/ui-schemes-phone.js';

// /ambient/index.html sets this flag. The same screens then run on Neon's real server through ambient/live.js;
// the plain mockup page leaves it unset and keeps its sample data.
const liveMod = window.NEON_AMBIENT_LIVE ? await import('/ambient/live.js').catch((err) => { console.error('Ambient live adapter failed to load', err); return null; }) : null;
let live = null;

const PAGES = [
  { id: 'home',      ico: '⌂', label: 'Home' },
  { id: 'chat',      ico: '◉', label: 'Chat' },
  { id: 'projects',  ico: '◫', label: 'Projects', badge: '2' },
  { id: 'workbench', ico: '▤', label: 'Workbench' },
  { id: 'settings',  ico: '⚙', label: 'Settings' },
];

const AMBIENT_INFO = {
  name: 'Ambient Presence',
  short: 'Ambient UI',
  tagline: 'Bimodal Ambient UI: Compact Home cards and Chat stay cleanly bounded on the left (~36.5%) while Neon lives large and centered in her 3D Tech Sanctuary on the right (~63.5%), then portals cleanly into Neon-hidden full-width mode for Projects and Workbench.',
  unifies: 'Keeps Home, Chat, Projects, Workbench (Previews, Mockups, Dev Environments, GenOffice Writing/Grading, Terminals), and Settings on one unified matte-slate + frosted-chrome language.',
  neonSpace: 'Lives full-figure at hero scale centered inside her framed 3D Tech Sanctuary on Home and Chat, and steps out of the room — Neon hidden — via v44 exit whenever you dive into heavy graphical work—returning via v39 portal when you come back.',
  mobileNote: 'Full-height cards with a persistent bottom Ask Neon input bar above the nav so Neon stands full-figure right by the input on every tab. Pull the deck down anytime for big hangout mode.',
};

const STATE_INFO = {
  idle:        { label: 'Calm · Ready',       sprite: 'idle',      line: 'Everything’s quiet. Standing right here by your input whenever you’re ready.' },
  listening:   { label: 'Listening…',         sprite: 'listening', line: 'Go ahead — I’m listening.' },
  thinking:    { label: 'Thinking…',          sprite: 'thinking',  line: 'Weighing the options right here beside your workspace.' },
  working:     { label: 'Working · host',     sprite: 'working',   line: 'Running checks and watching the live build log.' },
  speaking:    { label: 'Speaking · v4 Turbo',sprite: 'speaking',  line: 'Short spoken summary up front, details tucked behind Read the rest.' },
  'needs-you': { label: 'Needs your tap',     sprite: 'greet',     line: 'Two approvals waiting — tap either card and I’ll handle the rest.' },
};

const appState = {
  scheme: 'ambient',
  device: 'desktop',
  page: 'home',
  neonState: 'idle',
  model: 'ambientPortal', // 'ambientPortal' | 'mixamo65' | 'v72' | '2d'
  notesOpen: false,
  projectFilter: 'all',
  activeProject: 'neon',
  activeWorkbench: 'previews',
  activeGenOfficeTab: 'writing',
  activeTerminalHost: 'host-primary',
  personaLine: STATE_INFO.idle.line,
  loadPhase: 'loading',
  loadProgress: 0.08,
  // Mobile state
  mobileHomeTab: 'now',
  mobileNeedIdx: 0,
  mobileProjectPickerOpen: false,
  mobileDeckSnap: 'full',
  mobileSettingsTab: 'avatar',
  mobileStudioSheetOpen: false,
  mobileWorkbenchCheckNote: '',
  // Interactive command palette, expandable cards/rows, and Ambient World state
  cmdPaletteOpen: false,
  cmdQuery: '',
  expandedCard: null,
  expandedRows: {},
  voiceMode: 'Headphones',
  liveTalk: false, // dedicated Voice Control / Live Talk (button beside the status pill)
  liveTalkHeard: '',
  pendingConfirm: null, // { id, label, detail, onConfirm }
  voiceHint: '',
  dictating: false, // Dictate mic inside the composer field
  phoneSheet: null, // phone preview only: 'plus' | 'record' | 'tray'
  dictationDraft: '', // partial transcript accumulated while dictating
  dictationCleaned: false,
  privateMode: false, // Private toggle in the composer (local GPU only)
  attachments: [], // { id, name, kind, size }
  scopeOverride: null, // null (auto) | 'main'
  slashMenuOpen: false,
  composerMenuOpen: false, // the ⋯ options menu in the message box (live desktop and tablet)
  slashQuery: '',
  deliveryMode: 'steer', // 'steer' | 'queue' while busy
  queuedPrompts: [], // { id, text }
  runStartedAt: null,
  runActivity: '',
  toasts: [], // { id, text, kind, undo, createdAt, durationMs }
  degradedNotice: null, // null | { id, title, detail, kind }
  shortcutSheetOpen: false,
  speakingMsgId: null,
  copiedMsgId: null,
  needsFilter: 'all', // 'all' | 'approval' | 'memory' | 'watch' | 'chat'
  homeCustomizeOpen: false,
  homeCards: { needs: true, today: true, inflight: true, goals: true, money: true, done: true, lab: true },
  moneyRevealed: false,
  voiceCatchup: {
    ago: '6m ago',
    source: 'Phone voice',
    text: 'Checked HomeBase 3 — armed home, 182 entities online, zero battery warnings.',
  },
  goals: [
    { id: 'g1', title: 'Ship Ambient UI to live web app', meta: 'UX parity pass · 4 of 5 milestones', pct: 78 },
    { id: 'g2', title: 'Finish 128-chat memory backfill', meta: 'Paused at 17/127 · awaiting inbox review', pct: 14 },
    { id: 'g3', title: 'Sub-400 ms phone voice loop', meta: 'Kyutai 257 ms STT + v4 Turbo pacer', pct: 90 },
  ],
  sttCheckNote: '',
  activeLabMeter: null,
  worldFocusCard: null,
  worldHoverCard: null,
  ambientSide: 'right', // open ambient room sits on the right on Desktop & Tablet
  presenceOverride: null, // null (auto) | 'avatar' | 'voice'
  portalStatus: 'entering', // 'entering' | 'present' | 'exiting' | 'gone'
  pendingPage: null,
  tabTransitionSeq: 0,
  pageSwitch: null, // live page-switch fade in progress (see beginPageTransition)
  veilAvatar: false, // the avatar layer is faded out while she walks into the portal behind a full-width page
  veilSince: 0,
  ambientWhisperReply: '',
  userPickedModel: false,

  needs: [
    {
      id: 'n1',
      category: 'approval',
      categoryLabel: 'Approval',
      title: 'Approve Neon 1.0.2 APK rollout',
      meta: 'Projects · Neon · signed release ready',
      detail: 'Signed Android release 1.0.2 passed local smoke tests. Includes Kyutai 1B streaming STT and Voice v4 Turbo pacer.',
      projectId: 'neon',
      kind: 'need',
      done: false,
    },
    {
      id: 'n2',
      category: 'memory',
      categoryLabel: 'Memory',
      title: 'Review 3 proposed memory notes',
      meta: 'Memory Inbox · vault/neon · distilled 14m ago',
      detail: '3 palace-labeled notes waiting in curator review (dome voice bridge, Tech Sanctuary layout, and local worker routing).',
      kind: 'need',
      done: false,
    },
    {
      id: 'n3',
      category: 'watch',
      categoryLabel: 'Watch',
      title: 'GPU node backup watch timed out',
      meta: 'Watches · host-gpu · 18m ago',
      detail: 'Nightly snapshot timed out waiting on NAS mount; local volume is healthy and retrying now is safe.',
      kind: 'need',
      done: false,
    },
    {
      id: 'n4',
      category: 'chat',
      categoryLabel: 'Chat ask',
      title: 'Confirm Rental listing draft',
      meta: 'Chat · Rental · waiting since 10:14 AM',
      detail: 'Updated spring HVAC inspection notice for tenants; scheduled to send only after your explicit approval.',
      projectId: 'rental',
      kind: 'need',
      done: false,
    },
  ],
  projects: [
    {
      id: 'neon', name: 'Neon', branch: 'main · 56 dirty', status: 'building', statusLabel: 'Building',
      summary: 'Unify per-page themes with interactive 3D Neon spaces across desktop, tablet, and mobile.',
      steps: [
        { id: 's1', text: 'Expose Three.js and real Neon v72 & Mixamo65 GLB models', done: true },
        { id: 's2', text: 'Build shared single-canvas 3D spatial stage with gaze tracking', done: true },
        { id: 's3', text: 'Compare four unified UI schemes across Desktop, Tablet, Mobile', done: false, active: true },
        { id: 's4', text: 'Pick winner and migrate live Home, Chat, Projects, Settings', done: false },
      ],
    },
    {
      id: 'rental', name: 'Rental', branch: 'main · clean', status: 'needs', statusLabel: 'Needs you',
      summary: 'Waiting on your OK for updated tenant notice wording and maintenance schedule.',
      steps: [
        { id: 'r1', text: 'Draft spring HVAC inspection notice', done: true },
        { id: 'r2', text: 'Review wording and approve send', done: false, active: true },
      ],
    },
    {
      id: 'homelab', name: 'Home Lab', branch: 'ops · clean', status: 'plan', statusLabel: 'Plan',
      summary: 'Kyutai STT 1B running on local GPU node; next up is Home Assistant + Eufy MCP.',
      steps: [
        { id: 'h1', text: 'Verify Kyutai streaming latency (257 ms measured)', done: true },
        { id: 'h2', text: 'Wire built-in HA + Eufy MCP server into Neon', done: false },
      ],
    },
    {
      id: 'writing', name: 'Writing Suite', branch: 'genoffice', status: 'paused', statusLabel: 'Paused',
      summary: 'GenOffice streaming live over KasmVNC; legacy Writing tab kept on standby.',
      steps: [
        { id: 'w1', text: 'Confirm Nextcloud WebDAV mount and clipboard sync', done: true },
      ],
    },
  ],
  messages: [
    { id: 'm1', role: 'me', text: 'Show me how Projects and Home look when they actually share one theme.' },
    {
      id: 'm2',
      role: 'neon',
      engine: 'Auto · Neon',
      meta: 'Spoken head · 178 chars',
      text: 'Both pages now pull from the same matte-slate and hard-light tokens, and I stay in the Tech Sanctuary on Home and Chat before stepping out — Neon hidden — for heavy work.',
      cards: {
        plan: {
          title: 'Plan · Ambient UI UX Parity',
          steps: [
            { text: 'Unified composer with Dictate mic inside the box + Voice Control beside status pill', done: true },
            { text: 'Live elapsed timer, active scope chip, and 5-second Undo toasts', done: true },
            { text: 'Single-column compact Home with Memory, Watches, Goals, and Money Matters', done: false },
          ],
        },
        checked: [
          'v1/web/voice-control.js — deterministic spoken commands + confirm read-back',
          'v1/web/ui/home-cards.js — Needs You categories, Goals, and blurred Money Matters',
          'v1/web/ui/mockups/ui-schemes-app.js — unified Desktop, Tablet, and Mobile layouts',
        ],
        needsFromYou: [
          'Want to migrate Home and Chat into the live v1 web shell once this preview feels right?',
        ],
      },
    },
  ],
  activeThread: 't-ambient',
  threads: [
    {
      id: 't-ambient',
      title: 'Ambient UI & UX Parity',
      scopeLabel: 'Main chat',
      preview: 'Spoken head + structured Plan, Checked, and Needs from you cards.',
      time: 'Now',
      badge: 'Active',
      kind: 'run',
      messages: [
        { id: 'm1', role: 'me', text: 'Show me how Projects and Home look when they actually share one theme.' },
        {
          id: 'm2',
          role: 'neon',
          engine: 'Auto · Neon',
          meta: 'Spoken head · 178 chars',
          text: 'Both pages now pull from the same matte-slate and hard-light tokens, and I stay in the Tech Sanctuary on Home and Chat before stepping out — Neon hidden — for heavy work.',
          cards: {
            plan: {
              title: 'Plan · Ambient UI UX Parity',
              steps: [
                { text: 'Unified composer with Dictate mic inside the box + Voice Control beside status pill', done: true },
                { text: 'Live elapsed timer, active scope chip, and 5-second Undo toasts', done: true },
                { text: 'Single-column compact Home with Memory, Watches, Goals, and Money Matters', done: false },
              ],
            },
            checked: [
              'v1/web/voice-control.js — deterministic spoken commands + confirm read-back',
              'v1/web/ui/home-cards.js — Needs You categories, Goals, and blurred Money Matters',
              'v1/web/ui/mockups/ui-schemes-app.js — unified Desktop, Tablet, and Mobile layouts',
            ],
            needsFromYou: [
              'Want to migrate Home and Chat into the live v1 web shell once this preview feels right?',
            ],
          },
        },
      ],
    },
    {
      id: 't-voice-phone',
      title: 'Phone Voice Catch-up',
      scopeLabel: 'Voice thread',
      preview: 'HomeBase 3 armed home · 182 entities online (6m ago).',
      time: '6m ago',
      badge: 'Voice',
      kind: 'accent',
      messages: [
        { id: 'mv1', role: 'me', text: 'Hey Neon, check HomeBase 3 and the door sensors.' },
        {
          id: 'mv2',
          role: 'neon',
          engine: 'Phone voice · v4 Turbo',
          meta: 'Spoken head · 112 chars',
          text: 'HomeBase 3 is armed home, all 182 Eufy and Home Assistant entities are online, and every door sensor battery is healthy.',
          cards: {
            checked: [
              'alarm_control_panel.homebase_3: armed_home',
              'eufy_security domain: 182 entities online, 0 offline alerts',
            ],
          },
        },
      ],
    },
    {
      id: 't-rental',
      title: 'Rental Maintenance Draft',
      scopeLabel: 'Project · Rental',
      preview: 'Spring HVAC inspection notice ready to review.',
      time: '10:14 AM',
      badge: 'Draft',
      kind: 'need',
      messages: [
        { id: 'mr1', role: 'me', text: 'Draft the spring HVAC notice for the rental.' },
        {
          id: 'mr2',
          role: 'neon',
          engine: 'Auto · Neon',
          meta: 'Spoken head · 108 chars',
          text: 'I drafted a short spring HVAC inspection notice below with blanks for the date and entry window. Nothing has been sent.',
          cards: {
            draft: {
              title: 'Draft · Tenant HVAC Inspection Notice',
              body: 'Hi [Tenant Name],\n\nOur seasonal HVAC maintenance check is scheduled for [Date] between [Start Time] and [End Time]. Please let me know if that window works or if you prefer another slot this week.\n\nThanks,\nChris',
            },
            needsFromYou: [
              'Reply with the date window or tap Approve on Home once you want it queued.',
            ],
          },
        },
      ],
    },
    {
      id: 't-apk',
      title: 'Android 1.0.2 Release Sign-off',
      scopeLabel: 'Project · Neon',
      preview: 'Signed APK staged · waiting on rollout tap.',
      time: 'Yesterday',
      badge: 'Needs you',
      kind: 'need',
      messages: [
        { id: 'ma1', role: 'me', text: 'Is the Android 1.0.2 build ready for my phone?' },
        { id: 'ma2', role: 'neon', engine: 'Auto · Neon', meta: 'Spoken head · 110 chars', text: 'The signed APK is staged and voice streaming latency passed. Tap approve whenever you want it pushed.' },
      ],
    },
    {
      id: 't-gpu',
      title: 'GPU Node & Kyutai STT',
      scopeLabel: 'Main chat',
      preview: '257 ms streaming latency · 54% VRAM.',
      time: 'Dec 13',
      badge: 'Ready',
      kind: 'run',
      messages: [
        { id: 'mg1', role: 'me', text: 'How fast is Kyutai STT running on the GPU box?' },
        { id: 'mg2', role: 'neon', engine: 'Private · Local GPU', privateOnly: true, meta: 'Spoken head · 96 chars', text: 'Measured 257 milliseconds end to end at 54 percent VRAM, with zero drops across the last session.' },
      ],
    },
  ],
};

Beta.initBetaState(appState);

function getBetaCtx() {
  return {
    h,
    appState,
    stage,
    live,
    renderApp,
    pushToast,
    setPage,
    setNeonState,
    reactTo,
    setPersonaLine,
    approveNeedItem,
    syncRunTimerForState,
    getRunProgressLabel,
    formatElapsed,
    bargeInStop,
    nextMsgId,
    cardAttrs,
    makeCardHead,
    toggleRowExpanded,
    getShortcutLabel,
    isNeonOffscreen,
    setModel,
    triggerPortalEntrance,
    triggerPortalExit,
    togglePortalPresence,
    cycleVoiceRoute,
    openShortcutSheet,
    setDegradedNotice,
    startFreshThread,
    submitComposerPrompt,
    buildMessageBubble,
    feedRows,
    windowFeed,
    buildComposerField,
    buildDiffOrCommandBlock: (opts) => Beta.buildDiffOrCommandBlock(getBetaCtx(), opts),
    copyMessageText,
    transitionPresenceTo,
    getPresenceMode,
    buildProjectChatCard,
  };
}

// Platform-aware shortcut badge (Windows/Linux -> Ctrl+K, Mac -> ⌘K)
function getShortcutLabel() {
  const plat = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '').toLowerCase();
  return /mac|iphone|ipad/.test(plat) ? '⌘K' : 'Ctrl+K';
}

function getGreeting() {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function toggleRowExpanded(key) {
  appState.expandedRows[key] = !appState.expandedRows[key];
}

function defaultPresenceFor(page = appState.page, expandedCard = appState.expandedCard, device = appState.device) {
  if (device === 'mobile') return 'avatar';
  if (page === 'home' && !expandedCard) return 'avatar';
  if (page === 'chat') return 'avatar';
  return 'voice';
}

function getPresenceMode(page = appState.page, expandedCard = appState.expandedCard, device = appState.device) {
  return appState.presenceOverride || defaultPresenceFor(page, expandedCard, device);
}

function isNeonOffscreen(presenceMode = getPresenceMode()) {
  return presenceMode === 'voice' || appState.portalStatus === 'gone' || appState.portalStatus === 'exiting';
}

function toggleCardExpand(cardId, el) {
  const nextExpanded = appState.expandedCard === cardId ? null : cardId;
  appState.expandedCard = nextExpanded;
  appState.presenceOverride = null;
  if (appState.scheme === 'ambient') {
    appState.worldFocusCard = nextExpanded ? cardId : null;
  }
  const nextMode = getPresenceMode();
  if (el && nextMode === 'avatar') {
    reactTo(el, 'present', 'Returned to your ambient room.');
  }
  renderApp();
  transitionPresenceTo(nextMode, {
    reason: nextMode === 'voice'
      ? `Expanded ${cardId} — Neon hidden so you have full width.`
      : 'Returned to Home — stepping back into the room.',
  });
}

function focusWorldCard(cardId, el, pose = null) {
  if (appState.scheme !== 'ambient') return;
  appState.worldFocusCard = cardId;
  if (pose) appState.worldPoseMode = pose;
  if (el) gazeTowardElement(el);
}

// Reusable DOM builder (supports CSS custom properties like --rx, --ry, --h)
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) {
        if (sv === null || sv === undefined) continue;
        if (sk.startsWith('--')) el.style.setProperty(sk, String(sv));
        else el.style[sk] = sv;
      }
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(typeof kid === 'string' ? document.createTextNode(kid) : kid);
  }
  return el;
}

function transitionPresenceTo(targetMode, { reason = '', timeScale = null } = {}) {
  if (targetMode === 'voice') {
    if (appState.portalStatus === 'gone') {
      if (reason) {
        appState.ambientWhisperReply = reason;
        setPersonaLine(reason);
      }
      syncStudioControls();
      return;
    }
    if (appState.portalStatus === 'exiting') {
      syncStudioControls();
      return;
    }
    const seq = ++appState.tabTransitionSeq;
    appState.pendingPage = null;
    appState.portalStatus = 'exiting';
    appState.ambientWhisperReply = reason || 'Neon hidden — tap Show Neon to bring me back.';
    setPersonaLine(appState.ambientWhisperReply);
    syncStudioControls();
    stage.playPortalExit({
      timeScale: timeScale ?? 1.65,
      onDone: () => {
        if (seq !== appState.tabTransitionSeq) return;
        appState.portalStatus = 'gone';
        syncStudioControls();
        // The veil hid the exit while it played. Once the stage has cleared the canvas (a tick or two from now) the
        // layer can go back to its natural state: a hidden canvas layer left holding the veil makes the next page
        // switch spend seconds on it under software GL. Two frames keep the last exit frame from flashing.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const layer = document.querySelector('#app-shell .ambient-world-layer');
          if (!layer) return;
          layer.classList.remove('page-veil');
          layer.style.animationDelay = '';
        }));
        // The exit changes nothing the build reads except the status that syncStudioControls has just patched in
        // place. In the live page a rebuild here swapped the whole page 1.4-2.9 s after the person had switched.
        if (!live) renderApp();
      },
    });
    return;
  }

  // targetMode === 'avatar'
  if (appState.portalStatus === 'present' || appState.portalStatus === 'entering') {
    if (reason) {
      appState.ambientWhisperReply = reason;
      setPersonaLine(reason);
    }
    syncStudioControls();
    return;
  }
  const seq = ++appState.tabTransitionSeq;
  appState.pendingPage = null;
  appState.portalStatus = 'entering';
  stage.worldSnapNext = true;
  appState.ambientWhisperReply = reason || 'Stepping back into the room through the portal.';
  setPersonaLine(appState.ambientWhisperReply);
  syncStudioControls();
  stage.playPortalEntrance({
    timeScale: timeScale ?? 1.35,
    onDone: () => {
      if (seq !== appState.tabTransitionSeq) return;
      appState.portalStatus = 'present';
      appState.ambientWhisperReply = 'Back in the room whenever you need me.';
      setPersonaLine(appState.ambientWhisperReply);
      syncStudioControls();
      // The persona line and the status are both patched in place above; nothing else in the build differs between
      // arriving and arrived, so the live page is not rebuilt (and the canvas not re-mounted) a second time.
      if (!live) renderApp();
    },
  });
}

function triggerPortalEntrance() {
  const defMode = defaultPresenceFor();
  appState.presenceOverride = defMode === 'avatar' ? null : 'avatar';
  resetPerchState();
  stage.worldSnapNext = true;
  renderApp();
  transitionPresenceTo('avatar', {
    reason: 'Stepping back into the room through the portal.',
    timeScale: 1.25,
  });
}

function triggerPortalExit() {
  const defMode = defaultPresenceFor();
  appState.presenceOverride = defMode === 'voice' ? null : 'voice';
  renderApp();
  transitionPresenceTo('voice', {
    reason: 'Neon hidden — tap Show Neon to bring me back.',
    timeScale: 1.55,
  });
}

function togglePortalPresence() {
  if (getPresenceMode() === 'voice' || appState.portalStatus === 'gone' || appState.portalStatus === 'exiting') {
    triggerPortalEntrance();
  } else {
    triggerPortalExit();
  }
}

function resetPerchState() {
  perchState.key = '';
  perchState.best = null;
  perchState.pose = 'stand';
  perchState.kind = 'floor';
  perchState.transition = 'snap';
  perchState.edgeDir = 0;
  perchState.checkAt = 0;
  perchState.blockAt = 0;
  perchState.dodgeUntil = 0;
  perchState.idleNextAt = 0;
  perchState.pendingCommand = null;
  if (perchState.highlightEl) {
    perchState.highlightEl.classList.remove('neon-attention');
    perchState.highlightEl = null;
  }
  perchState.highlight = '';
}

const SANCTUARY_ZONES = {
  'room:center': {
    label: 'Center Dais',
    pose: 'stand',
    sanctuaryPos: { x: 0.0, y: 0.028, z: 0.22, floorY: 0.028, scale: 1.0 },
    sanctuaryYaw: -0.06,
    line: 'Stepping back onto the center dais.',
  },
  'room:bench': {
    label: 'Lounge Bench',
    pose: 'sit',
    sanctuaryPos: {
      x: -1.53,
      y: 0.0,
      z: -0.82,
      floorY: 0.0,
      scale: 1.0,
      approach: { x: -1.29, z: -0.31 },
    },
    sanctuaryYaw: 0.44,
    line: 'Heading over to the lounge bench.',
  },
  'room:console': {
    label: 'Holo-Console',
    pose: 'stand',
    sanctuaryPos: { x: 1.35, y: 0.0, z: -0.43, floorY: 0.0, scale: 1.0 },
    sanctuaryYaw: 2.38,
    line: 'Stepping up to the holo-console — bringing the hard-light deck online.',
  },
  'room:window': {
    label: 'Observatory Window',
    pose: 'stand',
    sanctuaryPos: { x: -0.12, y: 0.0, z: -1.42, floorY: 0.0, scale: 1.0 },
    sanctuaryYaw: 2.52,
    line: 'Taking in the view by the observatory window.',
  },
};

function goToSanctuarySpot(zoneKey, { activity = null, pose = null, silent = false, cycleIfHere = false } = {}) {
  const spec = SANCTUARY_ZONES[zoneKey];
  if (!spec) return;
  let nextPose = pose || spec.pose;
  let nextActivity = activity;
  let line = spec.line;

  if (cycleIfHere && perchState.key === zoneKey && activity === null) {
    if (zoneKey === 'room:bench') {
      const cycle = [null, 'gaming', 'drums'];
      const curIdx = cycle.indexOf(perchState.activity);
      nextActivity = cycle[(curIdx + 1) % cycle.length];
      nextPose = 'sit';
      if (nextActivity === 'gaming') line = 'Summoning the hard-light controller and display.';
      else if (nextActivity === 'drums') line = 'Bringing up the hard-light drum pads.';
      else line = 'Dissolving the prop and relaxing on the bench.';
    } else if (zoneKey === 'room:center') {
      const cycle = [null, 'music', 'dance'];
      const curIdx = cycle.indexOf(perchState.activity);
      nextActivity = cycle[(curIdx + 1) % cycle.length];
      nextPose = 'stand';
      if (nextActivity === 'music') line = 'Projecting the hard-light audio halo on the dais.';
      else if (nextActivity === 'dance') line = 'Lighting up the dais with hard-light equalizer rings.';
      else line = 'Back to calm center on the dais.';
    }
  } else if (nextActivity) {
    const actLabels = {
      gaming: 'Sitting down on the bench — summoning the hard-light game display.',
      drums: 'Heading to the bench — materializing the hard-light drum kit.',
      music: 'Center dais — projecting the hard-light audio equalizer halo.',
      dance: 'Center dais — bringing up the hard-light equalizer stage.',
    };
    line = actLabels[nextActivity] || line;
  }

  perchState.pendingCommand = {
    type: 'sanctuary-spot',
    key: zoneKey,
    pose: nextPose,
    activity: nextActivity,
  };
  if (!silent) {
    appState.ambientWhisperReply = line;
    setPersonaLine(line);
  }
}

function relocateViaPortal(nextSide = null) {
  const targetSide = nextSide || (appState.ambientSide === 'right' ? 'left' : 'right');
  appState.ambientSide = targetSide;
  if (stage.sanctuaryMode) {
    goToSanctuarySpot(targetSide === 'left' ? 'room:bench' : 'room:console');
    renderApp();
    return;
  }
  perchState.pendingCommand = { type: 'walk-side', side: targetSide };
  appState.ambientWhisperReply = `Walking horizontally over to the ${targetSide} side — portals stay reserved for switching screens.`;
  setPersonaLine(appState.ambientWhisperReply);
  renderApp();
}

function triggerClimbAndSit() {
  if (stage.sanctuaryMode) {
    goToSanctuarySpot('room:bench');
    return;
  }
  perchState.pendingCommand = { type: 'climb-card' };
  appState.ambientWhisperReply = 'Climbing up to sit on a card rim.';
  setPersonaLine(appState.ambientWhisperReply);
}

function triggerSitInPlace() {
  if (stage.sanctuaryMode) {
    if (perchState.pose === 'sit') {
      goToSanctuarySpot('room:center');
    } else {
      goToSanctuarySpot('room:bench');
    }
    return;
  }
  perchState.pendingCommand = { type: 'toggle-sit' };
  const nextSit = perchState.pose !== 'sit';
  appState.ambientWhisperReply = nextSit ? 'Taking a seat right here.' : 'Standing back up.';
  setPersonaLine(appState.ambientWhisperReply);
}

function triggerHopVaultDodge() {
  perchState.pendingCommand = { type: 'edge-vault' };
  appState.ambientWhisperReply = 'Walking over the edge to the other side.';
  setPersonaLine(appState.ambientWhisperReply);
}

const IDLE_ACTIVITIES = [
  { clip: 'gaming', pose: 'sit', label: 'Playing games' },
  { clip: 'drums', pose: 'sit', label: 'Playing drums' },
  { clip: 'dance', pose: 'stand', label: 'Dancing' },
  { clip: 'music', pose: 'stand', label: 'Vibing to music' },
];

function triggerIdleActivity(clipName = null) {
  const avail = stage._activityClipNames ? stage._activityClipNames() : [];
  const candidates = IDLE_ACTIVITIES.filter((a) => avail.length === 0 || avail.includes(a.clip));
  if (candidates.length === 0) return;
  let picked = clipName ? candidates.find((a) => a.clip === clipName) : null;
  if (!picked) {
    const curIdx = candidates.findIndex((a) => a.clip === perchState.activity);
    picked = candidates[(curIdx + 1) % candidates.length];
  }
  if (stage.sanctuaryMode) {
    const zone = picked.pose === 'sit' ? 'room:bench' : 'room:center';
    goToSanctuarySpot(zone, { pose: picked.pose, activity: picked.clip });
    return;
  }
  perchState.pendingCommand = { type: 'activity', clip: picked.clip, pose: picked.pose };
  appState.ambientWhisperReply = `${picked.label} while things are quiet.`;
  setPersonaLine(appState.ambientWhisperReply);
}

// Persistent single 3D stage instance
let activeHabitatEl = null;
const stage = new NeonSpatialStage({
  onStatus(info) {
    appState.loadPhase = info.phase;
    if (typeof info.progress === 'number') appState.loadProgress = info.progress;
    syncHabitatOverlays();
  },
  onInteract(kind) {
    if (kind === 'tap-neon') {
      if (appState.device === 'mobile' && appState.mobileDeckSnap !== 'full') {
        appState.mobileDeckSnap = 'full';
        appState.ambientWhisperReply = 'Back to full cards — standing right down by the text input.';
        setPersonaLine(appState.ambientWhisperReply);
        renderApp();
        return;
      }
      stage.triggerReaction('poke');
      const lines = stage.sanctuaryMode
        ? [
          'Click the lounge bench, holo-console, window, or center dais to have me move around the room.',
          'Drag left or right to orbit, or click the bench twice to summon hard-light gaming or drums.',
          'Any prop I use materializes as hard-light and fades back out when I step away.',
        ]
        : [
          'Standing right here by the text input. Tap Portal Exit anytime if you want a clear floor.',
          'Drag me left or right to look around, or tap Enter and Exit up top to preview the portal.',
          'Full figure down by the input — no more getting cut off behind the top rim.',
        ];
      appState.ambientWhisperReply = lines[Math.floor(Math.random() * lines.length)];
      setPersonaLine(appState.ambientWhisperReply);
      renderApp();
    }
  },
});

function setPersonaLine(text) {
  appState.personaLine = text;
  document.querySelectorAll('.neon-persona-text').forEach((n) => {
    // The whisper note holds the text in a span beside its Reply drawer button; replacing the note's own text erased it.
    const span = n.classList.contains('ambient-whisper-note') ? n.querySelector(':scope > span') : null;
    (span || n).textContent = text;
  });
}

// The flat picture stands in only when there is no 3D Neon: 2D mode, or 3D failed. It is not a loading screen. In the
// full-page layout it sat in the middle of whatever page you were on until the model arrived.
function showFlatNeon() {
  return appState.model === '2d' || appState.loadPhase === 'error';
}

function syncHabitatOverlays() {
  document.querySelectorAll('.neon-2d-fallback').forEach((el) => {
    el.classList.toggle('hidden', !showFlatNeon());
    const sp = el.querySelector('.neon-2d-sprite');
    if (sp) {
      const info = STATE_INFO[appState.neonState] || STATE_INFO.idle;
      sp.style.backgroundImage = `url(/neon/${info.sprite}.png)`;
    }
  });
  document.querySelectorAll('.neon-load-bar').forEach((bar) => {
    const loading = appState.model !== '2d' && appState.loadPhase === 'loading';
    bar.style.display = loading ? 'block' : 'none';
    const fill = bar.querySelector('i');
    if (fill) fill.style.width = `${Math.round(appState.loadProgress * 100)}%`;
  });
}

// Compute normalized vector from Neon's active habitat toward a hovered/clicked DOM element
function gazeTowardElement(el) {
  if (!el || !activeHabitatEl) return { x: 0, y: 0 };
  const hRect = activeHabitatEl.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  if (!hRect.width || !hRect.height) return { x: 0, y: 0 };
  const hx = hRect.left + hRect.width / 2;
  const hy = hRect.top + hRect.height / 2;
  const ex = eRect.left + eRect.width / 2;
  const ey = eRect.top + eRect.height / 2;
  const nx = Math.max(-1, Math.min(1, (ex - hx) / 420));
  const ny = Math.max(-0.6, Math.min(0.6, (ey - hy) / 360));
  stage.setGaze(nx, ny);
  return { x: nx, y: ny };
}

function reactTo(el, reaction, line, stateOverride = null) {
  const vec = gazeTowardElement(el);
  if (stateOverride) {
    appState.neonState = stateOverride;
    syncStudioControls();
    stage.setState(stateOverride);
    const shell = document.getElementById('app-shell');
    if (shell) shell.dataset.neonState = stateOverride;
  }
  stage.triggerReaction(reaction, vec);
  if (line) setPersonaLine(line);
}

// ============================================================================
// WORKING COMMAND PALETTE (Ctrl+K on Windows/Linux, ⌘K on Mac, or /)
// ============================================================================
function openCommandPalette() {
  appState.cmdPaletteOpen = true;
  appState.cmdQuery = '';
  renderApp();
  requestAnimationFrame(() => {
    const inp = document.getElementById('cmd-palette-input');
    if (inp) inp.focus();
  });
}

function closeCommandPalette() {
  if (!appState.cmdPaletteOpen) return;
  appState.cmdPaletteOpen = false;
  appState.cmdQuery = '';
  renderApp();
}

function getCommandItems() {
  const pending = appState.needs.filter((n) => !n.done);
  const items = [
    ...PAGES.map((p) => ({
      group: 'Navigate',
      title: `Go to ${p.label}`,
      sub: `Open ${p.label} view`,
      badge: p.ico,
      run: () => setPage(p.id),
    })),
    ...appState.projects.map((p) => ({
      group: 'Projects',
      title: `Project · ${p.name}`,
      sub: `${p.statusLabel} · ${p.branch}`,
      badge: p.statusLabel,
      run: () => {
        appState.activeProject = p.id;
        setPage('projects');
      },
    })),
    {
      group: 'Tech Sanctuary',
      title: 'Walk to Center Dais',
      sub: 'Return front-and-center on the illuminated sanctuary dais',
      badge: 'Dais',
      run: () => goToSanctuarySpot('room:center'),
    },
    {
      group: 'Tech Sanctuary',
      title: 'Sit on Lounge Bench',
      sub: 'Walk over to the left lounge bench and take a seat (click bench again for hard-light props)',
      badge: 'Bench',
      run: () => goToSanctuarySpot('room:bench'),
    },
    {
      group: 'Tech Sanctuary',
      title: 'Work at Holo-Console',
      sub: 'Walk over to the console plinth and materialize the hard-light telemetry workstation',
      badge: 'Console',
      run: () => goToSanctuarySpot('room:console'),
    },
    {
      group: 'Tech Sanctuary',
      title: 'Look out Observatory Window',
      sub: 'Stroll back to the panoramic window overlooking the twilight skyline',
      badge: 'Window',
      run: () => goToSanctuarySpot('room:window'),
    },
    {
      group: 'Portal & Presence',
      title: 'Show Neon',
      sub: 'Drop out of the glowing digital portal down by the text input',
      badge: 'Enter',
      run: () => triggerPortalEntrance(),
    },
    {
      group: 'Portal & Presence',
      title: 'Hide Neon',
      sub: 'Turn and step straight into the digital portal',
      badge: 'Exit',
      run: () => triggerPortalExit(),
    },
    {
      group: 'Portal & Presence',
      title: `Walk to ${appState.ambientSide === 'right' ? 'Left' : 'Right'} floor side`,
      sub: 'Brisk horizontal floor walk across the bottom baseline',
      badge: 'Walk',
      run: () => relocateViaPortal(),
    },
    {
      group: 'Portal & Presence',
      title: 'Hop-vault off screen edge',
      sub: 'Vault off the nearest edge and land back in from the opposite side',
      badge: 'Vault',
      run: () => triggerHopVaultDodge(),
    },
    {
      group: 'Portal & Presence',
      title: 'Climb up & sit on a card',
      sub: 'Walk horizontally to a card edge, climb straight up, and sit on the top rim',
      badge: 'Climb',
      run: () => triggerClimbAndSit(),
    },
    {
      group: 'Portal & Presence',
      title: perchState.pose === 'sit' ? 'Stand back up' : 'Sit right where Neon is',
      sub: 'Toggle seated rest in place (or climb back down from a card)',
      badge: perchState.pose === 'sit' ? 'Stand' : 'Sit',
      run: () => triggerSitInPlace(),
    },
    {
      group: 'Portal & Presence',
      title: 'Play idle activity (Gaming / Drums / Dance / Music)',
      sub: perchState.activity ? `Currently: ${perchState.activity} — run again to cycle` : 'Cycle through baked idle activities',
      badge: perchState.activity || 'Activity',
      run: () => triggerIdleActivity(),
    },
    {
      group: 'Avatar & World',
      title: 'Use Neon Portal & Idle rig',
      sub: 'Approved v47 attentive standing idle + v39 Portal Entrance + v44 Portal Exit',
      badge: appState.model === 'ambientPortal' ? 'Active' : '3D',
      run: () => setModel('ambientPortal', true),
    },
    {
      group: 'Avatar & World',
      title: 'Use Mixamo65 Actions rig',
      sub: 'Standing, seated, greeting, and pushing actions',
      badge: appState.model === 'mixamo65' ? 'Active' : '3D',
      run: () => setModel('mixamo65', true),
    },
    {
      group: 'Avatar & World',
      title: 'Use v72 Thinking rig',
      sub: 'Thinking beat animations',
      badge: appState.model === 'v72' ? 'Active' : '3D',
      run: () => setModel('v72', true),
    },
    {
      group: 'Avatar & World',
      title: 'Toggle 2D low-power fallback',
      sub: 'Zero WebGL GPU usage',
      badge: appState.model === '2d' ? 'On' : 'Off',
      run: () => setModel(appState.model === '2d' ? 'ambientPortal' : '2d', true),
    },
    {
      group: 'Actions',
      title: pending.length ? `Approve "${pending[0].title}"` : 'Reset demo approvals',
      sub: pending.length ? `${pending.length} pending approval(s)` : 'Restore the two demo pending items',
      badge: pending.length ? 'Approve' : 'Reset',
      run: () => {
        if (pending.length) {
          pending[0].done = true;
          const rem = appState.needs.filter((n) => !n.done).length;
          setNeonState(rem === 0 ? 'idle' : 'needs-you');
          setPersonaLine(rem === 0 ? 'All approvals cleared.' : `Approved "${pending[0].title}".`);
        } else {
          appState.needs.forEach((n) => { n.done = false; });
          setNeonState('needs-you');
        }
      },
    },
  ];
  return items;
}

function buildCommandPalette() {
  if (!appState.cmdPaletteOpen) return null;
  const stageItems = getCommandItems().filter((it) =>
    it.group === 'Tech Sanctuary' || it.group === 'Portal & Presence' || it.group === 'Avatar & World',
  );
  return Beta.buildRealCommandPalette(getBetaCtx(), stageItems);
}

// Helper for interactive card header with clean Expand button
function makeCardHead({ cardId, dotKind = null, dotColor = null, title, pillText = null, pillKind = '', extraRight = null, expandable = true }) {
  const isExpanded = appState.expandedCard === cardId;

  return h('div', { class: 'u-card-head' },
    dotKind
      ? h('span', { class: `u-dot ${dotKind}` })
      : (dotColor ? h('span', { class: 'u-dot', style: { background: dotColor } }) : null),
    h('h3', { class: 'u-card-title', text: title }),
    pillText ? h('span', { class: `u-pill ${pillKind}`.trim(), style: { marginLeft: 'auto' }, text: pillText }) : null,
    extraRight,
    expandable && cardId
      ? h('button', {
          class: `card-action-btn ${isExpanded ? 'on' : ''}`,
          type: 'button',
          title: isExpanded ? 'Collapse card' : 'Expand card',
          'aria-label': isExpanded ? `Collapse ${title}` : `Expand ${title}`,
          text: isExpanded ? '✕' : '⤢',
          onclick: (e) => {
            e.stopPropagation();
            toggleCardExpand(cardId, e.currentTarget.closest('.u-card'));
          },
        })
      : null,
  );
}

function cardAttrs(cardId, accentVar, extraClass = '') {
  const isExpanded = appState.expandedCard === cardId;
  return {
    class: `u-card ${isExpanded ? 'expanded' : ''} ${extraClass}`.trim(),
    'data-world-surface': cardId,
    'data-world-card': cardId,
    'data-world-radius': '24',
    style: { '--h': accentVar },
    onmouseenter: (e) => {
      gazeTowardElement(e.currentTarget);
      if (appState.scheme === 'ambient') {
        appState.worldHoverCard = cardId;
      }
    },
    onmouseleave: () => {
      if (appState.scheme === 'ambient' && appState.worldHoverCard === cardId) {
        appState.worldHoverCard = null;
      }
    },
  };
}

// ============================================================================
// UNIFIED PAGE CONTENT BUILDERS (Same clean visual grammar in every scheme!)
// ============================================================================

function buildNeedsCard() {
  if (live?.home && !live.home.needsReady()) return live.home.buildCard(getBetaCtx(), 'needs');
  const allPending = appState.needs.filter((n) => !n.done);
  const categories = [
    { id: 'all', label: `All (${allPending.length})` },
    { id: 'approval', label: 'Approvals' },
    { id: 'memory', label: 'Memory' },
    { id: 'watch', label: 'Watches' },
    { id: 'chat', label: 'Chat' },
  ].filter((c) => !live?.home || c.id === 'all' || c.id === 'approval' || c.id === 'memory');
  const pending = appState.needsFilter === 'all'
    ? allPending
    : allPending.filter((n) => n.category === appState.needsFilter);

  return h('section', cardAttrs('needs', 'var(--need)'),
    makeCardHead({ cardId: 'needs', dotKind: 'need', title: 'Needs you', pillText: `${allPending.length} waiting`, pillKind: 'need' }),
    h('div', { class: 'u-card-body' },
      allPending.length > 0
        ? h('div', { class: 'needs-filter-row', role: 'tablist', 'aria-label': 'Filter needs by category' },
            categories.map((cat) =>
              h('button', {
                class: `needs-filter-chip ${appState.needsFilter === cat.id ? 'on' : ''}`.trim(),
                type: 'button',
                role: 'tab',
                'aria-selected': appState.needsFilter === cat.id ? 'true' : 'false',
                text: cat.label,
                onclick: () => { appState.needsFilter = cat.id; renderApp(); },
              }),
            ),
          )
        : null,
      pending.length === 0
        ? h('div', { class: 'u-empty-state' },
            h('p', { text: allPending.length === 0 ? 'All clear. Nothing waiting on your approval.' : `No waiting items in ${appState.needsFilter}.` }),
            appState.needsFilter !== 'all'
              ? h('button', { class: 'u-btn sm', type: 'button', text: 'Show all', onclick: () => { appState.needsFilter = 'all'; renderApp(); } })
              : null,
          )
        : pending.map((item) => {
            const open = Boolean(appState.expandedRows[`need:${item.id}`]);
            const actionLabel = item.category === 'memory' ? 'Approve' : (item.category === 'watch' ? 'Retry' : 'Approve');
            return h('div', { class: `u-row-wrap ${open ? 'open' : ''}` },
              h('div', {
                class: 'u-row clickable',
                onclick: (e) => {
                  toggleRowExpanded(`need:${item.id}`);
                  reactTo(e.currentTarget, 'inspect', `${item.title} — ${item.detail || item.meta}`);
                  renderApp();
                },
              },
                h('div', { class: 'u-row-main' },
                  h('div', { class: 'u-row-title-line' },
                    h('span', { class: `need-cat-tag cat-${item.category || 'approval'}`, text: item.categoryLabel || 'Approval' }),
                    h('span', { class: 'u-row-title', text: item.title }),
                  ),
                  h('div', { class: 'u-row-sub', text: item.meta }),
                ),
                h('div', { class: 'need-inline-btns' },
                  h('button', {
                    class: 'u-btn sm',
                    type: 'button',
                    'data-inspect-need': item.id,
                    title: 'Inspect command or diff before deciding',
                    text: open ? 'Hide' : 'Inspect',
                    onclick: (e) => {
                      e.stopPropagation();
                      toggleRowExpanded(`need:${item.id}`);
                      renderApp();
                    },
                  }),
                  h('button', {
                    class: 'u-btn need sm',
                    type: 'button',
                    'data-approve-need': item.id,
                    text: actionLabel,
                    onclick: (e) => {
                      e.stopPropagation();
                      approveNeedItem(item, e.currentTarget);
                    },
                  }),
                ),
              ),
              open
                ? h('div', { class: 'u-row-expand' },
                    h('p', { text: item.detail || item.meta }),
                    item.inspectContent
                      ? Beta.buildDiffOrCommandBlock(getBetaCtx(), {
                          title: item.inspectTitle || 'Command / diff preview',
                          type: item.inspectType || 'command',
                          content: item.inspectContent,
                        })
                      : null,
                    h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' } },
                      h('button', {
                        class: 'u-btn sm need',
                        type: 'button',
                        'data-deny-need': item.id,
                        text: 'Deny / Reject',
                        onclick: (e) => {
                          e.stopPropagation();
                          Beta.denyNeedItem(getBetaCtx(), item, e.currentTarget);
                        },
                      }),
                      item.live ? null : h('button', {
                        class: 'u-btn sm',
                        type: 'button',
                        'data-snooze-need': item.id,
                        text: 'Snooze 1h',
                        onclick: (e) => {
                          e.stopPropagation();
                          Beta.snoozeNeedItem(getBetaCtx(), item, e.currentTarget);
                        },
                      }),
                      item.projectId
                        ? h('button', {
                            class: 'u-btn sm',
                            type: 'button',
                            text: 'Open project',
                            onclick: () => {
                              appState.activeProject = item.projectId;
                              setPage('projects');
                            },
                          })
                        : null,
                      item.liveKind === 'memory'
                        ? h('button', { class: 'u-btn sm', type: 'button', text: 'Open Memory inbox', onclick: () => { appState.activeSettingsTab = 'memory'; setPage('settings'); } })
                        : null,
                      item.live ? null : h('button', {
                        class: 'u-btn sm',
                        type: 'button',
                        text: 'Ask Neon',
                        onclick: () => {
                          appState.messages.push({ id: nextMsgId(), role: 'me', text: `Tell me more about ${item.title}.` });
                          appState.messages.push({ id: nextMsgId(), role: 'neon', engine: 'Auto · Neon', meta: 'Approval brief', text: item.detail || item.meta });
                          setPage('chat');
                        },
                      }),
                    ),
                  )
                : null,
            );
          }),
      live?.home?.needsNote() ? h('div', { class: 'u-row-sub', text: live.home.needsNote() }) : null,
      !live?.home && allPending.length < appState.needs.length
        ? h('button', {
            class: 'u-btn sm',
            type: 'button',
            style: { alignSelf: 'flex-start', marginTop: '4px' },
            text: 'Reset demo items',
            onclick: (e) => {
              appState.needs.forEach((n) => { n.done = false; });
              appState.needsFilter = 'all';
              reactTo(e.currentTarget, 'alert', 'Demo items restored — blinking amber again.', 'needs-you');
              renderApp();
            },
          })
        : null,
    ),
  );
}

function buildTodayCard() {
  if (live?.home) return live.home.buildCard(getBetaCtx(), 'today');
  const items = [
    { id: 't1', t: '1:30 PM', title: 'Review Neon UI schemes', sub: 'Desktop · Tablet · Mobile preview', detail: 'Ambient Presence now runs Neon on a continuous world layer around the cards with live edge tracking.', actionLabel: 'Open Projects', action: () => setPage('projects') },
    { id: 't2', t: '3:00 PM', title: 'Home Assistant + Eufy check', sub: '182 entities online · HomeBase 3 armed', detail: 'All cameras online, HomeBase 3 armed home, zero battery warnings across door sensors.', actionLabel: 'Ask in Chat', action: () => { appState.messages.push({ role: 'me', text: 'Status on Home Assistant and Eufy?' }); appState.messages.push({ role: 'neon', meta: 'Home check', text: '182 entities online and HomeBase 3 armed. No alerts.' }); setPage('chat'); } },
    { id: 't3', t: '5:30 PM', title: 'Evening reminder', sub: 'Check GPU node disk and local job queue', detail: 'GPU node VRAM at 54%, Strata MI50 on standby, local broker queue clear.', actionLabel: 'Open Terminal', action: () => { appState.activeWorkbench = 'terminal'; setPage('workbench'); } },
  ];
  return h('section', cardAttrs('today', 'var(--plan)'),
    makeCardHead({ cardId: 'today', dotKind: 'plan', title: 'Today', pillText: '3 items', pillKind: 'plan' }),
    h('div', { class: 'u-card-body' },
      items.map((it) => {
        const open = Boolean(appState.expandedRows[`today:${it.id}`]);
        return h('div', { class: `u-row-wrap ${open ? 'open' : ''}` },
          h('div', {
            class: 'u-row clickable',
            onclick: (e) => {
              toggleRowExpanded(`today:${it.id}`);
              reactTo(e.currentTarget, 'inspect', `${it.t}: ${it.title} — ${it.detail}`);
              renderApp();
            },
          },
            h('span', { class: 'u-pill', text: it.t }),
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: it.title }),
              h('div', { class: 'u-row-sub', text: it.sub }),
            ),
            h('span', { class: 'u-row-chev', text: open ? '▴' : '▾' }),
          ),
          open
            ? h('div', { class: 'u-row-expand' },
                h('p', { text: it.detail }),
                h('button', { class: 'u-btn sm pri', type: 'button', text: it.actionLabel, onclick: it.action }),
              )
            : null,
        );
      }),
    ),
  );
}

function buildInFlightCard() {
  if (live?.home) return live.home.buildCard(getBetaCtx(), 'inflight');
  const sttOpen = Boolean(appState.expandedRows['inflight:stt']);
  return h('section', cardAttrs('inflight', 'var(--run)'),
    makeCardHead({ cardId: 'inflight', dotKind: 'run', title: 'In flight', pillText: '2 active', pillKind: 'run' }),
    h('div', { class: 'u-card-body' },
      h('div', {
        class: 'u-row clickable',
        onclick: (e) => {
          appState.activeProject = 'neon';
          reactTo(e.currentTarget, 'work', 'Opening Neon project workspace so you can check the live plan.', 'working');
          setPage('projects');
        },
      },
        h('div', { class: 'u-row-main' },
          h('div', { class: 'u-row-title', text: 'Neon · Unified UI Preview' }),
          h('div', { class: 'u-row-sub', text: 'Step 3 of 5 · Cards-as-her-world active' }),
        ),
        h('span', { class: 'u-pill run', text: 'Building' }),
      ),
      h('div', { class: `u-row-wrap ${sttOpen ? 'open' : ''}` },
        h('div', {
          class: 'u-row clickable',
          onclick: (e) => {
            toggleRowExpanded('inflight:stt');
            reactTo(e.currentTarget, 'inspect', 'Kyutai STT 1B is streaming on the GPU node at 257 ms end-of-speech.');
            renderApp();
          },
        },
          h('div', { class: 'u-row-main' },
            h('div', { class: 'u-row-title', text: 'Kyutai STT 1B · GPU node' }),
            h('div', { class: 'u-row-sub', text: appState.sttCheckNote || 'Streaming live · 257 ms end-of-speech' }),
          ),
          h('span', { class: 'u-pill accent', text: 'Healthy' }),
        ),
        sttOpen
          ? h('div', { class: 'u-row-expand' },
              h('p', { text: 'Streaming WebSocket active on GPU node (RTX CUDA). Average turn-to-first-token: 257 ms.' }),
              h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                h('button', {
                  class: 'u-btn sm pri',
                  type: 'button',
                  text: 'Run latency ping',
                  onclick: (e) => {
                    e.stopPropagation();
                    const ms = 244 + Math.floor(Math.random() * 24);
                    appState.sttCheckNote = `Pinged just now · ${ms} ms end-of-speech`;
                    reactTo(e.currentTarget, 'approve', `Kyutai STT responded in ${ms} ms.`, 'working');
                    renderApp();
                  },
                }),
                h('button', {
                  class: 'u-btn sm',
                  type: 'button',
                  text: 'Voice settings',
                  onclick: () => setPage('settings'),
                }),
              ),
            )
          : null,
      ),
    ),
  );
}

function buildDoneCard() {
  if (live?.home) return live.home.buildCard(getBetaCtx(), 'done');
  const shipped = [
    {
      id: 'd1',
      title: 'Voice v4 Turbo + Read-speed pacer',
      sub: 'Android 1.0.2 signed & staged',
      detail: 'Spoken head stays under 600 chars with a 250 wpm pacer while long details tuck behind Read the rest.',
      actionLabel: 'Check Settings',
      action: () => setPage('settings'),
    },
    {
      id: 'd2',
      title: 'GenOffice KasmVNC stream + MCP',
      sub: 'Office tab live with Nextcloud sync',
      detail: 'LibreOffice / GenOffice streams inside the Workbench tab with ~/Writing synced over Nextcloud WebDAV.',
      actionLabel: 'Open GenOffice',
      action: () => { appState.activeWorkbench = 'genoffice'; setPage('workbench'); },
    },
  ];
  return h('section', cardAttrs('done', 'var(--mood-2)'),
    makeCardHead({ cardId: 'done', dotColor: 'var(--mood-2)', title: 'Recently shipped', pillText: 'This week' }),
    h('div', { class: 'u-card-body' },
      shipped.map((it) => {
        const open = Boolean(appState.expandedRows[`done:${it.id}`]);
        return h('div', { class: `u-row-wrap ${open ? 'open' : ''}` },
          h('div', {
            class: 'u-row clickable',
            onclick: (e) => {
              toggleRowExpanded(`done:${it.id}`);
              reactTo(e.currentTarget, 'approve', `${it.title}: ${it.detail}`);
              renderApp();
            },
          },
            h('div', { class: 'u-row-main' },
              h('div', { class: 'u-row-title', text: it.title }),
              h('div', { class: 'u-row-sub', text: it.sub }),
            ),
            h('span', { class: 'u-pill run', text: 'Done' }),
          ),
          open
            ? h('div', { class: 'u-row-expand' },
                h('p', { text: it.detail }),
                h('button', { class: 'u-btn sm', type: 'button', text: it.actionLabel, onclick: it.action }),
              )
            : null,
        );
      }),
    ),
  );
}

function buildLabCard() {
  if (live?.home) return live.home.buildCard(getBetaCtx(), 'lab');
  const meters = [
    { id: 'cpu', name: 'Host CPU', val: '24%', pct: 24, detail: 'Host node: 24% CPU, 14.2 GB RAM free, neon1.service active on :8900.' },
    { id: 'gpu', name: 'GPU Node VRAM', val: '54%', pct: 54, detail: 'GPU node: 54% VRAM in use by Kyutai STT 1B streaming worker. Temps nominal at 58°C.' },
    { id: 'mi50', name: 'Strata MI50', val: 'Standby', pct: 18, detail: 'Strata MI50 32 GB: idle on standby, ready for local worker jobs when needed.' },
    { id: 'tts', name: 'ElevenLabs', val: '62% left', pct: 62, detail: 'ElevenLabs v4 Turbo voice quota: 62% remaining this billing cycle.' },
  ];
  const selected = meters.find((m) => m.id === appState.activeLabMeter);
  return h('section', cardAttrs('lab', 'var(--mood-1)', 'home-lab-bar'),
    makeCardHead({ cardId: 'lab', dotKind: 'run', title: 'Home Lab', pillText: 'All nodes calm' }),
    h('div', { class: 'u-card-body' },
      h('div', { class: 'lab-meters' },
        meters.map((m) =>
          h('div', {
            class: `meter-box ${appState.activeLabMeter === m.id ? 'on' : ''}`,
            style: { cursor: 'pointer' },
            onclick: (e) => {
              appState.activeLabMeter = appState.activeLabMeter === m.id ? null : m.id;
              reactTo(e.currentTarget, 'inspect', m.detail);
              renderApp();
            },
          },
            h('div', { class: 'meter-top' }, h('span', { style: { color: 'var(--muted)' }, text: m.name }), h('b', { text: m.val })),
            h('div', { class: 'meter-track' }, h('i', { style: { width: `${m.pct}%` } })),
          ),
        ),
      ),
      selected
        ? h('div', { class: 'u-row-expand', style: { marginTop: '4px' } },
            h('p', { text: selected.detail }),
            h('button', {
              class: 'u-btn sm',
              type: 'button',
              text: 'Open Host Terminal',
              onclick: () => { appState.activeWorkbench = 'terminal'; setPage('workbench'); },
            }),
          )
        : null,
    ),
  );
}

function buildGoalsCard() {
  if (live?.home) return live.home.buildCard(getBetaCtx(), 'goals');
  return h('section', cardAttrs('goals', 'var(--plan)'),
    makeCardHead({ cardId: 'goals', dotKind: 'plan', title: 'Goals', pillText: `${appState.goals.length} active`, pillKind: 'plan' }),
    h('div', { class: 'u-card-body' },
      appState.goals.map((g) =>
        h('div', { class: 'goal-row' },
          h('div', { class: 'goal-row-top' },
            h('span', { class: 'u-row-title', text: g.title }),
            h('b', { class: 'goal-pct', text: `${g.pct}%` }),
          ),
          h('div', { class: 'u-row-sub', text: g.meta }),
          h('div', { class: 'meter-track' }, h('i', { style: { width: `${g.pct}%` } })),
        ),
      ),
    ),
  );
}

function buildMoneyCard() {
  if (live?.home) return live.home.buildCard(getBetaCtx(), 'money');
  const revealed = Boolean(appState.moneyRevealed);
  return h('section', cardAttrs('money', 'var(--mood-2)', `money-card ${revealed ? 'revealed' : 'blurred'}`),
    makeCardHead({
      cardId: 'money',
      dotColor: 'var(--mood-2)',
      title: 'Money Matters',
      extraRight: h('button', {
        class: 'u-pill accent',
        type: 'button',
        'data-money-toggle': 'true',
        style: { marginLeft: 'auto', cursor: 'pointer' },
        text: revealed ? 'Hide' : 'Tap to reveal',
        onclick: (e) => {
          e.stopPropagation();
          appState.moneyRevealed = !appState.moneyRevealed;
          renderApp();
        },
      }),
    }),
    h('div', {
      class: `u-card-body money-body ${revealed ? '' : 'is-blurred'}`.trim(),
      onclick: () => {
        if (!appState.moneyRevealed) {
          appState.moneyRevealed = true;
          renderApp();
        }
      },
    },
      h('div', { class: 'money-grid' },
        h('div', { class: 'money-stat' }, h('span', { text: 'Monthly pace' }), h('b', { text: '$2,140 / $3,200' })),
        h('div', { class: 'money-stat' }, h('span', { text: 'Upcoming bills (7d)' }), h('b', { text: '$482 · 2 due' })),
        h('div', { class: 'money-stat' }, h('span', { text: 'Rental reserve' }), h('b', { text: 'On target · +4%' })),
      ),
      !revealed
        ? h('div', { class: 'money-blur-veil', 'data-money-veil': 'true' },
            h('span', { text: 'Hidden for privacy · Click to reveal' }),
          )
        : h('div', { style: { display: 'flex', gap: '6px', marginTop: '4px' } },
            h('button', {
              class: 'u-btn sm',
              type: 'button',
              text: 'Open Money workbench',
              onclick: (e) => {
                e.stopPropagation();
                appState.activeWorkbench = 'money';
                setPage('workbench');
              },
            }),
          ),
    ),
  );
}

function buildVoiceCatchupBar() {
  const vc = appState.voiceCatchup;
  if (!vc) return null;
  return h('div', { class: 'voice-catchup-bar', 'data-voice-catchup': 'true' },
    h('div', { class: 'voice-catchup-copy' },
      h('span', { class: 'voice-catchup-tag', text: `${vc.source} · ${vc.ago}` }),
      h('span', { class: 'voice-catchup-text', text: vc.text }),
    ),
    h('div', { class: 'voice-catchup-actions' },
      h('button', {
        class: 'u-btn sm',
        type: 'button',
        text: 'Continue in Chat',
        onclick: () => jumpToVoiceCatchup(),
      }),
      h('button', {
        class: 'u-btn sm',
        type: 'button',
        text: 'Replay',
        onclick: () => replayMessageAloud({ id: 'vc-catchup', text: vc.text }),
      }),
    ),
  );
}

function buildHomeCustomizePopover() {
  if (!appState.homeCustomizeOpen) return null;
  const defs = [
    ['needs', 'Needs you'],
    ['today', 'Today'],
    ['inflight', 'In flight'],
    ['goals', 'Goals'],
    ['money', 'Money Matters'],
    ['done', 'Recently shipped'],
    ['lab', 'Home Lab'],
  ];
  return h('div', { class: 'home-customize-bar', 'data-home-customize': 'true' },
    h('span', { class: 'home-customize-lbl', text: 'Visible Home cards:' }),
    defs.map(([key, label]) =>
      h('button', {
        class: `needs-filter-chip ${appState.homeCards[key] ? 'on' : ''}`.trim(),
        type: 'button',
        'aria-pressed': appState.homeCards[key] ? 'true' : 'false',
        text: `${appState.homeCards[key] ? '✓ ' : ''}${label}`,
        onclick: () => {
          appState.homeCards[key] = !appState.homeCards[key];
          renderApp();
        },
      }),
    ),
  );
}

function buildEnabledHomeCards() {
  const builders = [
    ['needs', buildNeedsCard],
    ['today', buildTodayCard],
    ['inflight', buildInFlightCard],
    ['goals', buildGoalsCard],
    ['money', buildMoneyCard],
    ['done', buildDoneCard],
    ['lab', buildLabCard],
  ];
  const cards = builders.filter(([k]) => appState.homeCards[k]).map(([, fn]) => fn());
  if (!cards.length) {
    return [
      h('section', cardAttrs('needs', 'var(--plan)'),
        h('div', { class: 'u-card-body u-empty-state' },
          h('p', { text: 'All Home cards are hidden.' }),
          h('button', {
            class: 'u-btn sm pri',
            type: 'button',
            text: 'Restore default cards',
            onclick: () => {
              Object.keys(appState.homeCards).forEach((k) => { appState.homeCards[k] = true; });
              renderApp();
            },
          }),
        ),
      ),
    ];
  }
  return cards;
}

// Shared structured message renderer (Desktop, Tablet, and Mobile Chat parity!)
// Real replies carry their time in `at`. The phone prints it by itself at the right edge; the desktop bubble gets it here.
// One formatter for every bubble: building a locale formatter per message was the largest single cost of a Projects redraw.
let metaTimeFormat = null;
function liveMetaText(m) {
  if (!live || m.role !== 'neon' || !m.at || appState.device === 'mobile') return m.meta;
  metaTimeFormat ||= new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
  const time = metaTimeFormat.format(new Date(m.at));
  return [time, m.meta].filter(Boolean).join(' · ');
}

const feedWindow = createFeedWindow();

// What one chat window draws: the newest messages, with a button above them for the older ones.
function windowFeed(kind, key, messages) {
  const { hidden, shown } = feedWindow.take(kind, key, messages, { pinned: feedPin[kind], mustShow: appState.highlightMsgId });
  const earlier = hidden ? h('button', {
    class: 'u-btn sm feed-earlier',
    type: 'button',
    text: `Show earlier messages (${hidden})`,
    onclick: (e) => showEarlierMessages(kind, e.currentTarget.parentElement?.closest('.chat-feed, .mob-chat-feed, .proj-chat-feed')),
  }) : null;
  return { earlier, shown };
}

function feedRows(kind, key, messages) {
  const { earlier, shown } = windowFeed(kind, key, messages);
  return [earlier, ...shown.map((m) => buildMessageBubble(m))];
}

function showEarlierMessages(kind, feed) {
  if (!feed) return;
  const feedClass = feed.classList[0];
  const fromBottom = feed.scrollHeight - feed.scrollTop;
  feedPin[kind] = false;
  feedWindow.showEarlier(kind);
  renderApp();
  // The new rows go above what was being read, so keep the same distance from the bottom.
  const now = document.querySelector(`.${feedClass}`);
  if (!now) return;
  now.scrollTop = now.scrollHeight - fromBottom;
  const phone = appState.pcScroll?.[kind === 'proj' ? `proj:${appState.activeProject}` : appState.activeThread];
  if (phone) Object.assign(phone, { atBottom: false, top: now.scrollTop });
}

function buildMessageBubble(m) {
  if ((m.role === 'thinking' || m.role === 'tool') && live) return live.parts(m);
  if (m.role === 'system-compact') {
    return h('div', { class: 'msg-compact-divider', 'data-compact-divider': m.id || 'true' },
      h('span', { text: `✦ ${m.text}` }),
    );
  }
  const isMe = m.role === 'me';
  const isSpeakingThis = appState.speakingMsgId && appState.speakingMsgId === m.id;
  const isCopiedThis = appState.copiedMsgId && appState.copiedMsgId === m.id;
  const isEditing = isMe && appState.editingMsgId && appState.editingMsgId === m.id;
  const isHighlighted = appState.highlightMsgId && appState.highlightMsgId === m.id;
  const cards = m.cards || null;

  const editArea = isEditing
    ? (() => {
        const ta = h('textarea', {
          class: 'msg-edit-ta',
          rows: '2',
          value: appState.editingMsgText || m.text,
          oninput: (e) => { appState.editingMsgText = e.target.value; },
          onkeydown: (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              Beta.saveEditedUserMessage(getBetaCtx(), m, ta.value);
            } else if (e.key === 'Escape') {
              appState.editingMsgId = null;
              renderApp();
            }
          },
        });
        ta.value = appState.editingMsgText || m.text;
        return h('div', { class: 'msg-edit-box', 'data-msg-editor': m.id },
          ta,
          h('div', { class: 'msg-edit-btns' },
            h('button', {
              class: 'u-btn sm pri',
              type: 'button',
              'data-save-edit': m.id,
              text: 'Save & resend',
              onclick: () => Beta.saveEditedUserMessage(getBetaCtx(), m, ta.value),
            }),
            h('button', {
              class: 'u-btn sm',
              type: 'button',
              text: 'Cancel',
              onclick: () => { appState.editingMsgId = null; renderApp(); },
            }),
          ),
        );
      })()
    : null;

  const metaText = liveMetaText(m);
  return h('div', { class: `msg ${isMe ? 'me' : ''} ${m.privateOnly ? 'is-private' : ''} ${isHighlighted ? 'is-highlighted' : ''}`.trim(), 'data-msg-id': m.id || '' },
    h('div', { class: 'msg-head-row' },
      metaText ? h('span', { class: 'msg-meta', text: metaText }) : null,
      m.edited ? h('span', { class: 'msg-meta', text: 'edited' }) : null,
      !isMe && m.engine
        ? h('span', { class: `msg-engine-chip ${m.privateOnly ? 'private' : ''}`.trim(), text: m.engine })
        : (isMe && m.privateOnly ? h('span', { class: 'msg-engine-chip private', text: 'Private' }) : null),
    ),
    isEditing ? editArea : h('div', { class: 'msg-spoken-head', text: m.text }),
    m.attachmentObjects && m.attachmentObjects.length
      ? h('div', { class: 'msg-attachments' },
          m.attachmentObjects.map((att) =>
            att.kind === 'image'
              ? h('button', {
                  class: 'msg-attach-thumb',
                  type: 'button',
                  'data-open-lightbox': att.id || att.name,
                  title: `Preview ${att.name}`,
                  onclick: () => { appState.lightboxAttachment = att; renderApp(); },
                },
                  h('img', { src: att.previewUrl || Beta.makeSamplePreviewDataUrl(att.name), alt: att.name }),
                  h('span', { text: att.name }),
                )
              : h('span', { class: 'composer-attach-chip', text: `📎 ${att.name}` }),
          ),
        )
      : (m.attachments && m.attachments.length
          ? h('div', { class: 'msg-attachments' },
              m.attachments.map((name) => h('span', { class: 'composer-attach-chip', text: `📎 ${name}` })),
            )
          : null),
    m.codeBlocks && m.codeBlocks.length
      ? m.codeBlocks.map((cb) => Beta.buildSyntaxCodeBlock(getBetaCtx(), cb))
      : null,
    m.live && live ? live.parts(m) : null,
    cards && cards.plan
      ? h('div', { class: 'msg-card msg-card-plan', 'data-reply-card': 'plan' },
          h('div', { class: 'msg-card-title', text: cards.plan.title || 'Plan' }),
          h('ol', { class: 'msg-plan-list' },
            cards.plan.steps.map((s) =>
              h('li', { class: s.done ? 'done' : '' },
                h('span', { class: 'msg-plan-mark', text: s.done ? '✓' : '○' }),
                h('span', { text: s.text }),
              ),
            ),
          ),
        )
      : null,
    cards && cards.draft
      ? h('div', { class: 'msg-card msg-card-draft', 'data-reply-card': 'draft' },
          h('div', { class: 'msg-card-head' },
            h('span', { class: 'msg-card-title', text: cards.draft.title || 'Draft' }),
            h('button', {
              class: 'msg-action-btn',
              type: 'button',
              text: 'Copy draft',
              onclick: () => copyMessageText(m, cards.draft.body),
            }),
          ),
          h('blockquote', { class: 'msg-draft-quote', text: cards.draft.body }),
        )
      : null,
    cards && cards.checked && cards.checked.length
      ? h('details', { class: 'msg-card msg-card-checked', 'data-reply-card': 'checked' },
          h('summary', { text: `What I checked (${cards.checked.length})` }),
          h('ul', { class: 'msg-checked-list' },
            cards.checked.map((line) => h('li', { text: line })),
          ),
        )
      : null,
    cards && cards.needsFromYou && cards.needsFromYou.length
      ? h('div', { class: 'msg-card msg-card-needs', 'data-reply-card': 'needs' },
          h('div', { class: 'msg-card-title', text: 'What I need from you' }),
          cards.needsFromYou.map((q) =>
            h('div', { class: 'msg-need-row' },
              h('span', { text: q }),
              h('button', {
                class: 'u-btn sm pri',
                type: 'button',
                text: 'Go ahead',
                onclick: () => submitComposerPrompt('Go ahead and do it.'),
              }),
            ),
          ),
        )
      : null,
    !isMe
      ? h('div', { class: 'msg-actions' },
          h('button', {
            class: 'msg-action-btn',
            type: 'button',
            'data-msg-copy': m.id || 'true',
            text: isCopiedThis ? '✓ Copied' : 'Copy',
            onclick: () => copyMessageText(m),
          }),
          h('button', {
            class: 'msg-action-btn',
            type: 'button',
            'data-msg-regen': m.id || 'true',
            text: '↻ Regenerate',
            onclick: () => Beta.regenerateNeonMessage(getBetaCtx(), m),
          }),
          h('button', {
            class: `msg-action-btn ${isSpeakingThis ? 'on' : ''}`.trim(),
            type: 'button',
            'data-msg-replay': m.id || 'true',
            text: isSpeakingThis ? '■ Stop reading' : '◉ Replay',
            onclick: () => replayMessageAloud(m),
          }),
        )
      : (m.failed
          ? h('div', { class: 'msg-failed-bar', 'data-msg-failed': m.id || 'true' },
              h('span', { class: 'msg-failed-text', text: m.failReason || 'Failed to send · Connection dropped' }),
              h('button', {
                class: 'u-btn sm need',
                type: 'button',
                'data-retry-send': m.id || 'true',
                text: 'Retry send',
                onclick: () => {
                  const textToRetry = m.text;
                  appState.messages = appState.messages.filter((x) => x.id !== m.id);
                  const activeTh = appState.threads.find((t) => t.id === appState.activeThread);
                  if (activeTh) activeTh.messages = appState.messages;
                  appState.simulateNextSendFail = false;
                  submitComposerPrompt(textToRetry);
                },
              }),
              h('button', {
                class: 'msg-action-btn',
                type: 'button',
                text: 'Dismiss',
                onclick: () => {
                  appState.messages = appState.messages.filter((x) => x.id !== m.id);
                  const activeTh = appState.threads.find((t) => t.id === appState.activeThread);
                  if (activeTh) activeTh.messages = appState.messages;
                  renderApp();
                },
              }),
            )
          : (!isEditing
              ? h('div', { class: 'msg-actions user-actions' },
                  h('button', {
                    class: 'msg-action-btn',
                    type: 'button',
                    'data-msg-edit': m.id || 'true',
                    text: '✎ Edit & resend',
                    onclick: () => {
                      appState.editingMsgId = m.id;
                      appState.editingMsgText = m.text;
                      renderApp();
                    },
                  }),
                )
              : null)),
  );
}

function buildChatPage({ singleColumn = false } = {}) {
  const quickReplies = [
    { label: 'Sounds good', reply: 'Got it — keeping this direction.', reaction: 'approve', state: 'speaking' },
    { label: 'Check GPU node', reply: 'GPU node is at 54% VRAM with Kyutai STT running smoothly.', reaction: 'inspect', state: 'working' },
    { label: 'Switch to Tablet look', reply: 'Jumping to the Tablet viewport so you can check the split layout.', reaction: 'poke', action: () => setDevice('tablet') },
    { label: 'Show Projects', reply: 'Pulling up Projects in the exact same unified theme.', reaction: 'work', action: () => setPage('projects') },
  ];

  const activeTh = appState.threads.find((t) => t.id === appState.activeThread) || appState.threads[0];
  const jumpBtn = h('button', {
    class: `jump-latest-btn ${appState.chatScrolledUp ? 'visible' : ''}`.trim(),
    type: 'button',
    'data-jump-latest': 'true',
    text: '↓ Jump to latest',
    onclick: () => {
      feedEl.scrollTo({ top: feedEl.scrollHeight, behavior: 'smooth' });
      appState.chatScrolledUp = false;
      jumpBtn.classList.remove('visible');
    },
  });
  const feedEl = h('div', {
    class: 'chat-feed',
    onscroll: () => {
      const dist = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight;
      const far = dist > 48;
      appState.chatScrolledUp = far;
      jumpBtn.classList.toggle('visible', far);
    },
  },
    feedRows('chat', appState.activeThread, appState.messages),
  );

  const chatCard = h('section', cardAttrs('chat-conv', 'var(--mood-2)'),
    makeCardHead({
      cardId: 'chat-conv',
      dotKind: appState.neonState === 'working' || appState.neonState === 'thinking' ? 'need' : 'run',
      title: activeTh ? activeTh.title : 'Conversation',
      extraRight: composerMenuMode() ? null : h('button', {
        class: `u-pill ${appState.voiceMode === 'Muted' ? 'paused' : 'accent'}`.trim(),
        type: 'button',
        style: { marginLeft: 'auto', cursor: 'pointer' },
        text: `Voice: ${appState.voiceMode}`,
        onclick: (e) => cycleVoiceRoute(e.currentTarget),
      }),
    }),
    composerMenuMode() ? null : Beta.buildChatControlsBar(getBetaCtx(), { mobile: false }),
    h('div', { class: 'chat-feed-wrap' }, feedEl, jumpBtn),
    h('div', { class: 'quick-replies' },
      quickReplies.map((qr) =>
        h('button', {
          class: 'u-chip',
          type: 'button',
          text: qr.label,
          onclick: (e) => {
            appState.messages.push({ id: nextMsgId(), role: 'me', text: qr.label });
            appState.messages.push({ id: nextMsgId(), role: 'neon', engine: 'Auto · Neon', meta: 'Quick follow-up', text: qr.reply });
            if (qr.state) syncRunTimerForState(qr.state, qr.label);
            reactTo(e.currentTarget, qr.reaction, qr.reply, qr.state || null);
            if (qr.action) qr.action();
            else renderApp();
          },
        }),
      ),
    ),
    h('div', { class: 'chat-composer unified', 'data-world-surface': 'chat-composer', 'data-world-radius': '16' },
      composerMenuMode() ? null : buildNeonToggle(),
      buildComposerField({
        placeholder: 'Message Neon…',
        sendLabel: 'Send',
        compact: false,
        showScope: true,
      }),
    ),
  );

  if (singleColumn) {
    return h('div', { class: 'chat-layout single' }, chatCard);
  }

  const threadsCard = h('section', cardAttrs('chat-threads', 'var(--mood-1)', 'chat-stage-pane'),
    makeCardHead({
      cardId: 'chat-threads',
      title: 'Threads',
      pillText: `${appState.threads.filter((t) => !t.archived).length}`,
      extraRight: h('button', {
        class: 'card-action-btn',
        type: 'button',
        title: 'Start a fresh thread',
        text: '+ New',
        onclick: () => startFreshThread(),
      }),
    }),
    h('div', { class: 'u-card-body' },
      Beta.buildThreadHygieneList(getBetaCtx(), { compact: false }),
    ),
  );

  const wantLeft = appState.ambientSide === 'left';
  return wantLeft
    ? h('div', { class: 'chat-layout side-left' }, threadsCard, chatCard)
    : h('div', { class: 'chat-layout side-right' }, chatCard, threadsCard);
}

// True when the Projects page shows the chat as a card of its own (live, desktop or tablet, with a project selected).
function projectsHasChatCard() {
  if (!live || appState.page !== 'projects' || appState.device === 'mobile') return false;
  return Boolean(appState.projects.find((p) => p.id === appState.activeProject) || appState.projects[0]);
}

function buildProjectsPage() {
  return Beta.buildFullProjectsPage(getBetaCtx());
}

// The live Projects page on a desktop or tablet shows the project's chat in a card of its own,
// with the same Plan-First/Build, engine and voice controls and the same message box as the Chat page.
function buildProjectChatCard(current) {
  const betaCtx = getBetaCtx();
  // This card is the project's chat, so its message box always talks to the project.
  if (appState.scopeOverride === 'main') appState.scopeOverride = null;
  const msgs = current.chatMessages || [];
  const projBusy = Boolean(live && live.projects.isChatRunning(current.id));
  const ops = Beta.buildLiveOpsApprovals(betaCtx, current);
  return h('section', { ...cardAttrs('proj-chat', 'var(--mood-2)', 'proj-chat-card'), 'data-project-chat': current.id },
    makeCardHead({
      cardId: 'proj-chat',
      dotKind: projBusy ? 'need' : 'run',
      title: `Chat · ${current.name}`,
      extraRight: composerMenuMode() ? null : h('button', {
        class: `u-pill ${appState.voiceMode === 'Muted' ? 'paused' : 'accent'}`.trim(),
        type: 'button',
        style: { marginLeft: 'auto', cursor: 'pointer' },
        text: `Voice: ${appState.voiceMode}`,
        onclick: (e) => cycleVoiceRoute(e.currentTarget),
      }),
    }),
    composerMenuMode() ? null : Beta.buildChatControlsBar(betaCtx, { mobile: false }),
    ops,
    h('div', { class: 'proj-chat-feed' },
      msgs.length === 0
        ? h('div', { class: 'u-empty-state' }, h('p', { text: `No scoped messages in ${current.name} yet.` }))
        : feedRows('proj', current.id, msgs),
    ),
    h('div', { class: 'chat-composer unified proj-chat-composer', 'data-world-surface': 'chat-composer', 'data-world-radius': '16' },
      composerMenuMode() ? null : buildNeonToggle(),
      buildComposerField({
        placeholder: projBusy ? 'Steer Neon…' : 'Message Neon…',
        sendLabel: 'Send',
        compact: false,
        showScope: false,
      }),
    ),
  );
}

function buildSettingsPage() {
  return Beta.buildFullSettingsPage(getBetaCtx());
}

function buildWorkbenchPage() {
  return Beta.buildPersistentWorkbenchPage(getBetaCtx());
}

// ============================================================================
// AMBIENT PRESENCE — DESKTOP & TABLET (Full-bleed cards, Neon walks the foreground)
// ============================================================================

// Shared live pointer position in client space (drives 150px proximity dodge + subtle gaze)
const pointerState = { cx: -1e5, cy: -1e5, movedAt: 0 };

// Strict proximity-only dodge + relaxed idle choreography (throttled: worldProvider runs every frame)
const PERCH = {
  PROXIMITY_PX: 150,      // only evict Neon when the cursor enters within ~150px of her silhouette
  CHECK_MS: 65,           // proximity check cadence (~15Hz) so dodges react crisply
  BLOCK_MS: 180,          // live obstacle rect refresh cadence
  DODGE_COOLDOWN_MS: 320, // short post-landing settle before another dodge can fire
  IDLE_MIN_MS: 28000,     // quiet autonomous idle interval (sit in place / climb card / horizontal stroll)
  IDLE_MAX_MS: 42000,
};

// Kept across re-renders so her active perch and idle clock never reset on a repaint
const perchState = {
  key: '',
  best: null,
  pose: 'stand',          // 'stand' | 'sit'
  activity: null,         // Phase 2 idle activity ('gaming' | 'drums' | 'dance' | 'music' | null)
  kind: 'floor',          // 'floor' | 'card-top'
  transition: 'snap',     // 'snap' | 'walk' | 'edge-vault' | 'climb' | 'pose'
  transitionSeq: 0,       // incremented only on deliberate relocations or pose toggles
  edgeDir: 0,             // -1 (left edge) | +1 (right edge) for hop-vault wrap
  chosenAt: 0,
  checkAt: 0,
  blockAt: 0,
  dodgeUntil: 0,
  idleNextAt: 0,
  idleStep: 0,
  activityStep: 0,
  lastAutoState: 'idle',
  blocks: [],
  highlight: '',
  highlightEl: null,
  pendingCommand: null,
};

function perchHash(str) {
  let acc = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    acc ^= str.charCodeAt(i);
    acc = (acc * 16777619) >>> 0;
  }
  return (acc % 1000) / 1000;
}

function scheduleNextIdleBeat(now) {
  const jitter = perchHash(`idle:${perchState.idleStep}:${Math.floor(now / 1000)}`);
  perchState.idleNextAt = now + PERCH.IDLE_MIN_MS + jitter * (PERCH.IDLE_MAX_MS - PERCH.IDLE_MIN_MS);
}

function createDesktopAmbientWorldProvider(rootEl) {
  const collectBlocks = () => {
    perchState.blocks = [];
    const sel = 'button, input, a, kbd, .u-chip, .u-btn, .u-pill, .u-row, .msg, p, h1, h2, h3, li';
    for (const el of rootEl.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      const tag = el.tagName.toLowerCase();
      const clickable = tag === 'button' || tag === 'input' || tag === 'a' || tag === 'kbd'
        || el.classList.contains('u-chip') || el.classList.contains('u-btn')
        || el.classList.contains('u-pill') || el.classList.contains('u-row');
      perchState.blocks.push({
        left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        wgt: clickable ? 2.6 : 1.0,
      });
    }
  };

  // Measure UI text/button overlap so chosen destinations avoid covering active controls
  const overlapPenalty = (left, top, right, bottom) => {
    const area = Math.max(1, (right - left) * (bottom - top));
    let pen = 0;
    for (const b of perchState.blocks) {
      const ox = Math.min(right, b.right) - Math.max(left, b.left);
      if (ox <= 0) continue;
      const oy = Math.min(bottom, b.bottom) - Math.max(top, b.top);
      if (oy <= 0) continue;
      pen += b.wgt * ((ox * oy) / area);
    }
    return pen;
  };

  const highlightCard = (srcId) => {
    if (perchState.highlight === srcId) {
      if (perchState.highlightEl && perchState.highlightEl.parentNode) return;
    }
    if (perchState.highlightEl) perchState.highlightEl.classList.remove('neon-attention');
    const el = (srcId && srcId !== 'corner' && srcId !== 'whisper-pill')
      ? rootEl.querySelector(`[data-world-surface="${srcId}"]`)
      : null;
    if (el) el.classList.add('neon-attention');
    perchState.highlight = srcId || '';
    perchState.highlightEl = el;
  };

  return (hostRect) => {
    const W = hostRect.width;
    const H = hostRect.height;
    if (W < 4 || H < 4) return null;

    const surfaceEls = [...rootEl.querySelectorAll('[data-world-surface]')];
    const surfaces = surfaceEls.map((el) => ({
      id: el.dataset.worldSurface,
      rect: el.getBoundingClientRect(),
      radius: Number(el.dataset.worldRadius || 20),
      topOnly: el.dataset.worldTopOnly === 'true',
      z: 0,
    })).filter((s) => s.rect.width > 8 && s.rect.height > 8);

    const now = performance.now();
    if (now - perchState.blockAt > PERCH.BLOCK_MS) {
      perchState.blockAt = now;
      collectBlocks();
    }

    const isTablet = appState.device === 'tablet';
    const roomEl = rootEl.querySelector('[data-neon-room="true"]');
    const roomRectRaw = roomEl ? roomEl.getBoundingClientRect() : null;
    const hasOpenRoom = Boolean(roomRectRaw && roomRectRaw.width > 120 && roomRectRaw.height > 120);
    const roomDockEl = roomEl ? roomEl.querySelector('.ambient-whisper-dock') : null;
    const roomDockRect = roomDockEl ? roomDockEl.getBoundingClientRect() : null;
    const hasRoomDock = Boolean(hasOpenRoom && roomDockRect && roomDockRect.height > 8);
    const sanctuaryRoomRect = hasOpenRoom ? {
      left: roomRectRaw.left - hostRect.left,
      top: roomRectRaw.top - hostRect.top,
      width: roomRectRaw.width,
      height: roomRectRaw.height,
      hasDock: hasRoomDock,
      radius: isTablet ? 18 : 22,
    } : null;

    // Freeze Neon's world anchor while Neon is hidden or finishing a non-blocking v44 portal exit
    if ((getPresenceMode() === 'voice' || stage.portalPhase === 'exiting' || stage.portalPhase === 'gone') && perchState.best) {
      const frozen = perchState.best;
      const frozenH = frozen.heightPx || Math.round(isTablet ? Math.max(240, Math.min(340, H * 0.45)) : Math.max(360, Math.min(520, H * 0.58)));
      return {
        surfaces,
        roomRect: sanctuaryRoomRect,
        anchor: {
          key: frozen.key,
          kind: frozen.kind,
          pose: perchState.pose,
          activity: perchState.activity,
          xPx: frozen.xPx,
          yPx: frozen.yPx,
          floorYPx: frozen.floorYPx ?? frozen.yPx,
          climbEdgeXPx: frozen.climbEdgeXPx,
          climbEdgeSide: frozen.climbEdgeSide,
          sanctuaryPos: frozen.sanctuaryPos || null,
          transition: 'snap',
          transitionSeq: perchState.transitionSeq,
          edgeDir: perchState.edgeDir,
          heightPx: frozenH,
          z: 0.22,
          yawOffset: frozen.sanctuaryYaw ?? -0.06,
        },
      };
    }

    const pill = surfaces.find((s) => s.id === 'whisper-pill') || null;
    const wideRoom = hasOpenRoom && roomRectRaw.width >= 440;
    const footH = Math.round(
      wideRoom
        ? Math.max(380, Math.min(540, roomRectRaw.height * 0.64))
        : (isTablet
          ? Math.max(260, Math.min(380, H * 0.46))
          : Math.max(220, Math.min(300, H * 0.36))),
    );
    const halfW = footH * 0.22;

    // Grounded baseline: inside her framed Tech Sanctuary, stand cleanly on the illuminated dais above the Ask Neon dock
    const floorY = hasRoomDock
      ? Math.round(roomDockRect.top - hostRect.top - 16)
      : (hasOpenRoom ? Math.round(roomRectRaw.bottom - hostRect.top - 48) : (H - 14));

    const cursorX = pointerState.cx - hostRect.left;
    const cursorY = pointerState.cy - hostRect.top;
    const cursorMoved = pointerState.movedAt > 0;
    const cursorInside = cursorMoved && cursorX > -40 && cursorX < W + 40 && cursorY > -40 && cursorY < H + 40;

    // 1) Grounded floor spots (strictly centered inside her framed 3D Tech Sanctuary when open!)
    const floorCands = [];
    const pushFloor = (cand) => {
      if (!hasOpenRoom && (cand.xPx < halfW + 8 || cand.xPx > W - halfW - 8)) return;
      if (!hasOpenRoom && floorCands.some((existing) => Math.abs(existing.xPx - cand.xPx) < 42)) return;
      const pen = hasOpenRoom ? 0 : overlapPenalty(
        hostRect.left + cand.xPx - halfW, hostRect.top + floorY - footH,
        hostRect.left + cand.xPx + halfW, hostRect.top + floorY,
      );
      floorCands.push({
        ...cand,
        yPx: floorY,
        floorYPx: floorY,
        heightPx: footH,
        kind: 'floor',
        pose: cand.pose || 'stand',
        occPenalty: hasOpenRoom ? 0 : Math.min(2.4, pen * 1.15),
      });
    };

    if (hasOpenRoom) {
      const rLeft = roomRectRaw.left - hostRect.left;
      const rW = roomRectRaw.width;
      const rMid = rLeft + rW * 0.5;
      const benchX = rLeft + rW * 0.24;
      const consoleX = rLeft + rW * 0.76;
      // Calibrated 3D Tech Sanctuary anchors aligned to the actual dais, bench, console, and observatory window meshes
      pushFloor({
        key: 'room:center',
        xPx: rMid,
        faceX: rLeft,
        src: 'living-room',
        side: 'right',
        priority: 0.45,
        pose: 'stand',
        sanctuaryPos: SANCTUARY_ZONES['room:center'].sanctuaryPos,
        sanctuaryYaw: SANCTUARY_ZONES['room:center'].sanctuaryYaw,
      });
      pushFloor({
        key: 'room:bench',
        xPx: benchX,
        faceX: rMid,
        src: 'living-room',
        side: 'left',
        priority: 0.16,
        pose: 'sit',
        sanctuaryPos: SANCTUARY_ZONES['room:bench'].sanctuaryPos,
        sanctuaryYaw: SANCTUARY_ZONES['room:bench'].sanctuaryYaw,
      });
      pushFloor({
        key: 'room:console',
        xPx: consoleX,
        faceX: rMid,
        src: 'living-room',
        side: 'right',
        priority: 0.14,
        pose: 'stand',
        sanctuaryPos: SANCTUARY_ZONES['room:console'].sanctuaryPos,
        sanctuaryYaw: SANCTUARY_ZONES['room:console'].sanctuaryYaw,
      });
      pushFloor({
        key: 'room:window',
        xPx: rMid - 18,
        faceX: rMid,
        src: 'living-room',
        side: 'left',
        priority: 0.10,
        pose: 'stand',
        sanctuaryPos: SANCTUARY_ZONES['room:window'].sanctuaryPos,
        sanctuaryYaw: SANCTUARY_ZONES['room:window'].sanctuaryYaw,
      });
    } else {
      pushFloor({ key: 'floor:corner:l', xPx: 22 + halfW, faceX: W * 0.5, src: 'corner', side: 'left', priority: 0 });
      pushFloor({ key: 'floor:corner:r', xPx: W - 22 - halfW, faceX: W * 0.5, src: 'corner', side: 'right', priority: 0 });
      if (pill) {
        const pr = pill.rect;
        const pMid = pr.left - hostRect.left + pr.width * 0.5;
        pushFloor({ key: 'floor:whisper:l', xPx: pr.left - hostRect.left - halfW - 18, faceX: pMid, src: 'whisper-pill', side: 'left', priority: 0.14 });
        pushFloor({ key: 'floor:whisper:r', xPx: pr.right - hostRect.left + halfW + 18, faceX: pMid, src: 'whisper-pill', side: 'right', priority: 0.14 });
      }
    }

    // 2) Card-top sitting perches (disabled when bounded inside the framed Tech Sanctuary so Neon respects the wall boundary)
    const cardTopCands = [];
    const minCardTopY = Math.max(76, Math.round(footH * 0.54));
    const maxCardTopY = floorY - 36;
    if (!hasOpenRoom) for (const s of surfaces) {
      if (s.id === 'whisper-pill' || s.id === 'chat-composer' || s.id === 'mob-input' || s.id === 'deck') continue;
      const r = s.rect;
      const topY = r.top - hostRect.top;
      if (topY < minCardTopY || topY > maxCardTopY) continue;
      const cardLeft = r.left - hostRect.left;
      const cardRight = r.right - hostRect.left;
      const cardMid = (cardLeft + cardRight) * 0.5;
      const clampX = (x) => Math.max(halfW + 8, Math.min(W - halfW - 8, x));
      const seatLeftX = clampX(cardLeft + halfW + 18);
      const seatRightX = clampX(cardRight - halfW - 18);
      const climbLeftX = clampX(cardLeft);
      const climbRightX = clampX(cardRight);
      const makeCardCand = (suffix, seatX, climbX, edgeSide) => {
        const pen = overlapPenalty(
          hostRect.left + seatX - halfW, hostRect.top + topY - footH * 0.7,
          hostRect.left + seatX + halfW, hostRect.top + topY + 6,
        );
        return {
          key: `card-top:${s.id}:${suffix}`,
          xPx: seatX,
          yPx: topY,
          floorYPx: floorY,
          climbEdgeXPx: climbX,
          climbEdgeSide: edgeSide,
          faceX: cardMid,
          src: s.id,
          side: seatX < W * 0.5 ? 'left' : 'right',
          kind: 'card-top',
          pose: 'sit',
          occPenalty: Math.min(2.4, pen * 0.9),
        };
      };
      if (seatRightX > seatLeftX + 28) {
        cardTopCands.push(makeCardCand('l', seatLeftX, climbLeftX, 'left'));
        cardTopCands.push(makeCardCand('r', seatRightX, climbRightX, 'right'));
      } else {
        const useLeftEdge = Math.abs(cardLeft - W * 0.5) >= Math.abs(cardRight - W * 0.5);
        cardTopCands.push(makeCardCand(
          'c',
          clampX(cardMid),
          useLeftEdge ? climbLeftX : climbRightX,
          useLeftEdge ? 'left' : 'right',
        ));
      }
    }

    const allCands = [...floorCands, ...cardTopCands];
    if (allCands.length === 0) return { surfaces, anchor: null };

    const distToCursor = (c) => {
      if (!cursorInside) return 1e5;
      const cy = c.yPx - footH * (c.kind === 'card-top' ? 0.35 : 0.48);
      return Math.hypot(c.xPx - cursorX, cy - cursorY);
    };

    const pickBestFloor = ({ side = null, excludeKey = null, minCursorDist = 0 } = {}) => {
      let pool = floorCands.filter((c) => (!excludeKey || c.key !== excludeKey));
      if (side) {
        const sidePool = pool.filter((c) => c.side === side);
        if (sidePool.length > 0) pool = sidePool;
      }
      if (minCursorDist > 0) {
        const safePool = pool.filter((c) => distToCursor(c) >= minCursorDist);
        if (safePool.length > 0) pool = safePool;
      }
      if (pool.length === 0) pool = floorCands;
      return pool.reduce((best, c) => {
        const sBest = (best.priority || 0) - best.occPenalty + Math.min(0.4, distToCursor(best) / 1200);
        const sCand = (c.priority || 0) - c.occPenalty + Math.min(0.4, distToCursor(c) / 1200);
        return sCand > sBest ? c : best;
      }, pool[0]);
    };

    const pickBestCardTop = ({ excludeKey = null, minCursorDist = PERCH.PROXIMITY_PX + 50 } = {}) => {
      if (cardTopCands.length === 0) return null;
      let pool = cardTopCands.filter((c) => (!excludeKey || c.key !== excludeKey));
      if (pool.length === 0) pool = cardTopCands;
      const safePool = pool.filter((c) => distToCursor(c) >= minCursorDist);
      if (safePool.length > 0) pool = safePool;
      return pool.reduce((best, c) => {
        const hBest = perchHash(`${best.key}:${perchState.idleStep}`) * 0.25 - best.occPenalty;
        const hCand = perchHash(`${c.key}:${perchState.idleStep}`) * 0.25 - c.occPenalty;
        return hCand > hBest ? c : best;
      }, pool[0]);
    };

    const commitPerch = (cand, { pose = cand.pose, activity = null, transition = 'walk', edgeDir = 0, bumpSeq = true } = {}) => {
      perchState.key = cand.key;
      perchState.best = cand;
      perchState.pose = pose;
      perchState.activity = activity;
      perchState.kind = cand.kind;
      perchState.transition = transition;
      perchState.edgeDir = edgeDir;
      perchState.chosenAt = now;
      if (bumpSeq) perchState.transitionSeq += 1;
      highlightCard(cand.src);
      scheduleNextIdleBeat(now);
    };

    // Initial landing perch on page load / viewport switch (always dead-center inside her Tech Sanctuary!)
    let current = allCands.find((c) => c.key === perchState.key) || null;
    if (!current) {
      const initial = hasOpenRoom
        ? (floorCands.find((c) => c.key === 'room:center') || floorCands[0])
        : pickBestFloor({ side: appState.ambientSide || 'left' });
      commitPerch(initial, { pose: 'stand', transition: 'snap', bumpSeq: true });
      current = initial;
    } else {
      // Refresh live coordinates after layout shifts or resize without triggering movement
      perchState.best = current;
    }

    // Live silhouette bounds for strict 150px proximity check
    if (stage.calmFocus && perchState.activity) {
      perchState.activity = null;
    }
    const liveBounds = stage.getWorldScreenBounds(hostRect);
    const liveCx = liveBounds ? liveBounds.cx : current.xPx;
    const liveCy = liveBounds ? liveBounds.cy : (current.yPx - footH * 0.48);
    const liveDistToCursor = cursorInside ? Math.hypot(cursorX - liveCx, cursorY - liveCy) : 1e5;
    const stageBusy = stage.isLocomoting() || stage.isDragging || stage.portalPhase !== 'present';
    // Keep dodge cooldown trailing cleanly behind the full walk-hop-walk duration so it never double-triggers on arrival
    if (stage.locoMode === 'edge-vault') {
      perchState.dodgeUntil = Math.max(perchState.dodgeUntil, now + PERCH.DODGE_COOLDOWN_MS);
    }

    // Handle explicit commands (Command Palette / Sanctuary clicks / side switch) or state-driven & idle beats
    if (perchState.pendingCommand && !stageBusy) {
      const cmd = perchState.pendingCommand;
      perchState.pendingCommand = null;
      if (cmd.type === 'sanctuary-spot') {
        const dest = floorCands.find((c) => c.key === cmd.key) || current;
        const targetPose = cmd.pose || dest.pose || 'stand';
        const sameSpot = dest.key === current.key;
        const trans = sameSpot ? 'pose' : 'sanctuary-walk';
        commitPerch(dest, { pose: targetPose, activity: cmd.activity ?? null, transition: trans });
      } else if (cmd.type === 'edge-vault') {
        const edgeDir = liveCx < W * 0.5 ? -1 : 1;
        const targetSide = edgeDir < 0 ? 'right' : 'left';
        const dest = pickBestFloor({ side: targetSide, excludeKey: current.key, minCursorDist: PERCH.PROXIMITY_PX + 70 });
        appState.ambientSide = dest.side;
        perchState.dodgeUntil = now + 980 + PERCH.DODGE_COOLDOWN_MS;
        commitPerch(dest, { pose: 'stand', transition: 'edge-vault', edgeDir });
      } else if (cmd.type === 'walk-side') {
        const dest = pickBestFloor({ side: cmd.side, excludeKey: current.key });
        const trans = current.kind === 'card-top' ? 'climb' : (hasOpenRoom ? 'sanctuary-walk' : 'walk');
        commitPerch(dest, { pose: 'stand', transition: trans });
      } else if (cmd.type === 'climb-card') {
        const dest = pickBestCardTop({ excludeKey: current.key });
        if (dest) {
          commitPerch(dest, { pose: 'sit', transition: 'climb' });
        } else {
          // Fallback if current viewport has no card with headroom: sit right where she is
          commitPerch(current, { pose: 'sit', transition: 'pose' });
        }
      } else if (cmd.type === 'toggle-sit') {
        if (current.kind === 'card-top') {
          // Climb cleanly down to the floor on her current side
          const dest = pickBestFloor({ side: current.side });
          commitPerch(dest, { pose: 'stand', transition: 'climb' });
        } else {
          const nextPose = perchState.pose === 'sit' ? 'stand' : 'sit';
          commitPerch(current, { pose: nextPose, transition: 'pose' });
        }
      } else if (cmd.type === 'floor') {
        const dest = pickBestFloor({ side: current.side });
        const trans = current.kind === 'card-top' ? 'climb' : (hasOpenRoom ? 'sanctuary-walk' : 'walk');
        commitPerch(dest, { pose: 'stand', activity: null, transition: trans });
      } else if (cmd.type === 'activity') {
        if (hasOpenRoom) {
          const destKey = cmd.pose === 'sit' ? 'room:bench' : 'room:center';
          const dest = floorCands.find((c) => c.key === destKey) || current;
          const trans = dest.key === current.key ? 'pose' : 'sanctuary-walk';
          commitPerch(dest, { pose: cmd.pose, activity: cmd.clip, transition: trans });
        } else if (cmd.pose === 'stand' && current.kind === 'card-top') {
          // Climb down to the floor first for standing activities (dance / music)
          const dest = pickBestFloor({ side: current.side });
          commitPerch(dest, { pose: 'stand', activity: cmd.clip, transition: 'climb' });
        } else {
          commitPerch(current, { pose: cmd.pose, activity: cmd.clip, transition: 'pose' });
        }
      }
    } else if (!stageBusy && hasOpenRoom && appState.neonState !== perchState.lastAutoState) {
      // State-driven room movement inside the Tech Sanctuary:
      // thinking/working -> holo-console (hard-light workstation wakes); listening/speaking/needs-you -> center dais
      const st = appState.neonState;
      perchState.lastAutoState = st;
      if (st === 'thinking' || st === 'working') {
        const consoleSpot = floorCands.find((c) => c.key === 'room:console');
        if (consoleSpot && current.key !== 'room:console') {
          commitPerch(consoleSpot, { pose: 'stand', activity: null, transition: 'sanctuary-walk' });
        }
      } else if (st === 'listening' || st === 'speaking' || st === 'needs-you') {
        const centerSpot = floorCands.find((c) => c.key === 'room:center');
        if (centerSpot && (current.key !== 'room:center' || perchState.pose !== 'stand' || perchState.activity)) {
          commitPerch(centerSpot, {
            pose: 'stand',
            activity: null,
            transition: current.key === 'room:center' ? 'pose' : 'sanctuary-walk',
          });
        }
      }
    } else if (!stageBusy && (now - perchState.checkAt >= PERCH.CHECK_MS)) {
      perchState.checkAt = now;

      // 1) STRICT ~150px PROXIMITY EVICTION — disabled inside her bounded Tech Sanctuary so you can freely click props!
      if (!hasOpenRoom && cursorInside && now >= perchState.dodgeUntil && liveDistToCursor < PERCH.PROXIMITY_PX) {
        const edgeDir = liveCx < W * 0.5 ? -1 : 1; // exit off whichever left/right edge is nearer
        const targetSide = edgeDir < 0 ? 'right' : 'left';
        const dest = pickBestFloor({
          side: targetSide,
          excludeKey: current.key,
          minCursorDist: PERCH.PROXIMITY_PX + 80,
        });
        appState.ambientSide = dest.side;
        perchState.dodgeUntil = now + 980 + PERCH.DODGE_COOLDOWN_MS;
        commitPerch(dest, { pose: 'stand', activity: null, transition: 'edge-vault', edgeDir });
      } else if (
        // 2) RELAXED AUTONOMOUS IDLE (only after 28-42s of total quiet, never while typing or working)
        !stage.calmFocus
        && appState.neonState === 'idle'
        && perchState.idleNextAt > 0
        && now >= perchState.idleNextAt
        && (!cursorMoved || (now - pointerState.movedAt) > PERCH.IDLE_MIN_MS * 0.6)
      ) {
        perchState.idleStep += 1;
        const seatedActs = stage._seatedActivityNames ? stage._seatedActivityNames() : [];
        const standingActs = stage._standingActivityNames ? stage._standingActivityNames() : [];
        const nextSeated = seatedActs.length > 0 ? seatedActs[perchState.activityStep++ % seatedActs.length] : null;
        const nextStanding = standingActs.length > 0 ? standingActs[perchState.activityStep++ % standingActs.length] : null;

        if (hasOpenRoom) {
          // Living Tech Sanctuary idle routine: lounge bench (+ hard-light gaming/drums) -> observatory window -> dais (+ hard-light audio halo)
          const beat = perchState.idleStep % 5;
          const benchSpot = floorCands.find((c) => c.key === 'room:bench');
          const windowSpot = floorCands.find((c) => c.key === 'room:window');
          const centerSpot = floorCands.find((c) => c.key === 'room:center');
          if (beat === 1 && benchSpot) {
            commitPerch(benchSpot, {
              pose: 'sit',
              activity: null,
              transition: current.key === 'room:bench' ? 'pose' : 'sanctuary-walk',
            });
          } else if (beat === 2 && benchSpot) {
            commitPerch(benchSpot, {
              pose: 'sit',
              activity: nextSeated,
              transition: current.key === 'room:bench' ? 'pose' : 'sanctuary-walk',
            });
          } else if (beat === 3 && windowSpot) {
            commitPerch(windowSpot, {
              pose: 'stand',
              activity: null,
              transition: current.key === 'room:window' ? 'pose' : 'sanctuary-walk',
            });
          } else if (beat === 4 && centerSpot && nextStanding) {
            commitPerch(centerSpot, {
              pose: 'stand',
              activity: nextStanding,
              transition: current.key === 'room:center' ? 'pose' : 'sanctuary-walk',
            });
          } else if (centerSpot) {
            commitPerch(centerSpot, {
              pose: 'stand',
              activity: null,
              transition: current.key === 'room:center' ? 'pose' : 'sanctuary-walk',
            });
          } else {
            scheduleNextIdleBeat(now);
          }
        } else {
          const slot = perchState.idleStep % 5;
          if (current.kind === 'card-top') {
            if (!perchState.activity && nextSeated) {
              commitPerch(current, { pose: 'sit', activity: nextSeated, transition: 'pose' });
            } else {
              const dest = pickBestFloor({ side: current.side, minCursorDist: PERCH.PROXIMITY_PX + 60 });
              commitPerch(dest, { pose: 'stand', activity: null, transition: 'climb' });
            }
          } else if (slot === 1 && cardTopCands.length > 0) {
            const dest = pickBestCardTop({ excludeKey: current.key });
            if (dest) commitPerch(dest, { pose: 'sit', activity: nextSeated, transition: 'climb' });
            else scheduleNextIdleBeat(now);
          } else if (slot === 2) {
            if (perchState.pose === 'sit') {
              commitPerch(current, { pose: 'stand', activity: null, transition: 'pose' });
            } else {
              const act = (perchState.idleStep % 2 === 0) ? nextSeated : null;
              commitPerch(current, { pose: 'sit', activity: act, transition: 'pose' });
            }
          } else if (slot === 3 && nextStanding) {
            const toggleOff = perchState.activity === nextStanding;
            commitPerch(current, { pose: 'stand', activity: toggleOff ? null : nextStanding, transition: 'pose' });
          } else {
            const dest = pickBestFloor({ excludeKey: current.key, minCursorDist: PERCH.PROXIMITY_PX + 60 });
            if (dest && dest.key !== current.key) {
              appState.ambientSide = dest.side;
              commitPerch(dest, { pose: 'stand', activity: null, transition: 'walk' });
            } else {
              scheduleNextIdleBeat(now);
            }
          }
        }
      }
    }

    const chosen = perchState.best;
    if (!chosen) return { surfaces, anchor: null };

    // Turn gently toward the card/center she settled beside (or use exact sanctuary facing)
    const faceDx = chosen.faceX - chosen.xPx;
    const yaw = typeof chosen.sanctuaryYaw === 'number'
      ? chosen.sanctuaryYaw
      : (faceDx >= 0 ? 1 : -1) * Math.min(0.48, Math.max(0.20, Math.abs(faceDx) * 0.0018));

    return {
      surfaces,
      roomRect: sanctuaryRoomRect,
      anchor: {
        key: chosen.key,
        kind: chosen.kind,
        pose: perchState.pose,
        activity: perchState.activity,
        xPx: chosen.xPx,
        yPx: chosen.yPx,
        floorYPx: chosen.floorYPx ?? floorY,
        climbEdgeXPx: chosen.climbEdgeXPx,
        climbEdgeSide: chosen.climbEdgeSide,
        sanctuaryPos: chosen.sanctuaryPos || null,
        transition: perchState.transition,
        transitionSeq: perchState.transitionSeq,
        edgeDir: perchState.edgeDir,
        heightPx: footH,
        z: 0.22,
        yawOffset: yaw,
      },
    };
  };
}

// The one Show Neon / Hide Neon control. It sits at the left end of whichever
// message bar is on screen, and the label always matches what a click will do.
function buildNeonToggle(beforeToggle = null) {
  const hidden = getPresenceMode() === 'voice';
  const state = appState.neonState || 'idle';
  const label = hidden ? 'Show Neon' : 'Hide Neon';
  return h('button', {
    class: `neon-toggle state-${state} ${hidden ? 'is-hidden' : 'is-shown'}`,
    type: 'button',
    'data-neon-toggle': hidden ? 'show' : 'hide',
    title: hidden ? 'Bring Neon back into the room' : 'Hide Neon and use the full width',
    onclick: () => {
      if (beforeToggle) beforeToggle();
      if (hidden) triggerPortalEntrance();
      else triggerPortalExit();
    },
  },
    h('span', { class: `u-dot ${state === 'needs-you' ? 'need' : 'run'}`, 'aria-hidden': 'true' }),
    h('span', { class: 'neon-toggle-label', text: label }),
  );
}

function buildPortalEdgeAura({ mobile = false, active = isNeonOffscreen() } = {}) {
  const state = appState.neonState || 'idle';
  const phase = appState.portalStatus || 'gone';
  // Live: the seam keeps full strength while Neon leaves. The page is no longer rebuilt when the exit ends, so a build
  // that landed mid-exit (late data arriving) would have left the seam dimmed until the next rebuild.
  const phaseClass = live && phase === 'exiting' ? 'present' : phase;
  return h('div', {
    class: `neon-portal-edge-aura state-${state} phase-${phaseClass} ${mobile ? 'mobile' : 'desktop'} ${active ? 'active' : ''}`.trim(),
    'data-offscreen-aura': 'true',
    'data-portal-status': phase,
    'aria-hidden': active ? 'false' : 'true',
  },
    !mobile ? h('div', { class: 'neon-portal-edge-seam', 'aria-hidden': 'true' }) : null,
    h('div', { class: 'neon-portal-bottom-seam', 'aria-hidden': 'true' }),
  );
}

// ============================================================================
// LIVE INDICATORS, SCOPE, UNDO TOASTS, DEGRADED NOTICES, SLASH MENU, AND
// TWO-BUTTON VOICE SYSTEM:
//   1. Dictate mic inside the multi-line text field (appends cleaned speech to
//      your draft only; never fires commands or auto-submits)
//   2. Dedicated Voice Control / Live Talk button beside the header status pill
//      (deterministic spoken commands, confirm read-back, and Stop barge-in)
// ============================================================================

const DICTATION_SAMPLE = 'um can you, uh, check on the rental listing draft and then, you know, summarize what changed';

const SLASH_COMMANDS = [
  { cmd: '/new', label: 'New chat', desc: 'Start a fresh conversation thread', run: () => startFreshThread() },
  { cmd: '/plan', label: 'Plan-First', desc: 'Switch to Plan-First mode (propose steps before edits)', run: () => {
    appState.chatMode = 'plan';
    pushToast({ text: 'Plan-First mode active.', kind: 'info' });
    setPersonaLine('Plan-First active — I will lay out concrete steps before editing.');
    renderApp();
  } },
  { cmd: '/build', label: 'Build mode', desc: 'Switch to Build mode (execute changes directly)', run: () => {
    appState.chatMode = 'build';
    pushToast({ text: 'Build mode active.', kind: 'run' });
    setPersonaLine('Build mode active — ready to edit and verify directly.');
    renderApp();
  } },
  { cmd: '/compact', label: 'Compact context', desc: 'Summarize earlier turns to free context window headroom', run: () => Beta.runCompactContext(getBetaCtx()) },
  { cmd: '/private', label: 'Toggle Private', desc: 'Lock exchange to local Strata GPU only', run: () => togglePrivateMode() },
  { cmd: '/voice', label: 'Voice Control', desc: 'Toggle hands-free spoken commands & live talk', run: () => toggleLiveTalk() },
  { cmd: '/stop', label: 'Stop / Barge-in', desc: 'Interrupt current speech or active run', run: () => bargeInStop() },
  { cmd: '/help', label: 'Shortcuts & Voice', desc: 'Open keyboard shortcuts and spoken commands', run: () => openShortcutSheet() },
];

const DEGRADED_PRESETS = {
  sse: { id: 'sse', kind: 'warn', title: 'Live stream reconnecting…', detail: 'SSE channel interrupted — retrying automatically with backoff.' },
  auth401: { id: 'auth401', kind: 'need', title: 'Session expired (401)', detail: 'Authelia token expired — sign in again to resume approvals and live sync.' },
  stt: { id: 'stt', kind: 'warn', title: 'STT fallback · Browser mic', detail: 'Kyutai GPU node unreachable — fell back cleanly to browser speech.' },
  tts: { id: 'tts', kind: 'warn', title: 'TTS fallback · Local voice', detail: 'ElevenLabs quota low — speaking with local Piper voice.' },
  autoplay: { id: 'autoplay', kind: 'info', title: 'Audio paused · Tap to enable', detail: 'Browser blocked autoplay; tap once to unlock spoken replies.' },
  node: { id: 'node', kind: 'need', title: 'Node offline · Strata MI50', detail: 'Local worker node offline — Private mode will wait until reconnected.' },
};

const SAMPLE_ATTACHMENTS = [
  { name: 'sanctuary-capture.png', kind: 'image', size: '412 KB' },
  { name: 'hvac-notice-draft.md', kind: 'doc', size: '3.4 KB' },
  { name: 'voice-latency-log.txt', kind: 'log', size: '18 KB' },
];

let dictationTimer = null;
let dictationBase = '';
let runElapsedTimer = null;
let toastSeq = 0;
let attachSeq = 0;
let msgSeq = 100;
let speakClearTimer = null;
let copyClearTimer = null;

function nextMsgId() {
  msgSeq += 1;
  return `m-${msgSeq}`;
}

function formatElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function syncRunTimerForState(state, activity = null) {
  const isBusy = state === 'working' || state === 'thinking';
  if (isBusy) {
    if (!appState.runStartedAt) appState.runStartedAt = Date.now();
    appState.runHeartbeatAt = Date.now();
    appState.runStalled = false;
    appState.runActivity = activity || (state === 'working' ? 'Running layout & contrast checks' : 'Weighing options');
    if (!runElapsedTimer) {
      runElapsedTimer = setInterval(() => {
        if (!appState.runStartedAt) return;
        const elapsedMs = Date.now() - appState.runStartedAt;
        if (!appState.runStalled && !live) {
          // Advance simulated heartbeat & tool step gently every 4s (live mode shows the real steps instead)
          if (Math.floor(elapsedMs / 1000) % 4 === 0 && appState.runSteps.length) {
            appState.runHeartbeatAt = Date.now();
            appState.runStepIdx = (appState.runStepIdx + 1) % appState.runSteps.length;
            const step = appState.runSteps[appState.runStepIdx];
            if (step) {
              document.querySelectorAll('[data-run-step-label]').forEach((el) => { el.textContent = step.label; });
            }
          }
        }
        const txt = `${appState.runActivity}… ${formatElapsed(elapsedMs)}`;
        document.querySelectorAll('[data-run-elapsed]').forEach((el) => { el.textContent = txt; });
        // The banner chip shows the elapsed time on its own, without the activity sentence.
        const clock = formatElapsed(elapsedMs);
        document.querySelectorAll('[data-run-clock]').forEach((el) => { el.textContent = clock; });
        const hbSec = appState.runHeartbeatAt ? Math.max(0, Math.floor((Date.now() - appState.runHeartbeatAt) / 1000)) : 0;
        document.querySelectorAll('[data-run-heartbeat]').forEach((el) => { el.textContent = `heartbeat ${hbSec}s ago`; });
      }, 1000);
    }
  } else {
    appState.runStartedAt = null;
    appState.runHeartbeatAt = null;
    appState.runStalled = false;
    appState.runActivity = '';
    if (runElapsedTimer) { clearInterval(runElapsedTimer); runElapsedTimer = null; }
  }
}

function getRunProgressLabel() {
  if (!appState.runStartedAt) return '';
  return `${appState.runActivity || 'Working'}… ${formatElapsed(Date.now() - appState.runStartedAt)}`;
}

function getActiveScope() {
  if (appState.scopeOverride === 'main') {
    return { id: 'main', label: 'Main chat', kind: 'main', canToggle: true };
  }
  if (appState.page === 'projects') {
    const cur = appState.projects.find((p) => p.id === appState.activeProject) || appState.projects[0];
    if (cur) return { id: `proj:${cur.id}`, label: `Project · ${cur.name}`, kind: 'project', canToggle: true };
  }
  // Live mode routes the composer by chat, not by Workbench tool, so these labels would promise something that does not happen.
  if (appState.page === 'workbench' && !live) {
    if (appState.activeWorkbench === 'genoffice') {
      return { id: 'doc:writing', label: appState.activeGenOfficeTab === 'grading' ? 'Doc · Grading' : 'Doc · Writing', kind: 'doc', canToggle: true };
    }
    if (appState.activeWorkbench === 'money') {
      return { id: 'money', label: 'Money Matters', kind: 'money', canToggle: true };
    }
  }
  if (appState.page === 'chat') {
    const th = appState.threads.find((t) => t.id === appState.activeThread);
    if (th && th.scopeLabel && th.scopeLabel !== 'Main chat') {
      return { id: `thread:${th.id}`, label: th.scopeLabel, kind: th.id === 't-voice-phone' ? 'voice' : 'project', canToggle: true };
    }
  }
  return { id: 'main', label: 'Main chat', kind: 'main', canToggle: false };
}

function toggleScopeOverride() {
  appState.scopeOverride = appState.scopeOverride === 'main' ? null : 'main';
  const sc = getActiveScope();
  pushToast({ text: `Composer routed to ${sc.label}.`, kind: 'info', durationMs: 3200 });
  renderApp();
}

function pushToast({ text, detail = '', kind = 'info', undo = null, durationMs = 5000 }) {
  const id = `toast-${++toastSeq}`;
  const entry = { id, text, detail, kind, undo, createdAt: Date.now(), durationMs };
  appState.toasts = [entry, ...appState.toasts].slice(0, 3);
  setTimeout(() => {
    dismissToast(id, { silent: true });
  }, durationMs);
  renderApp();
  return id;
}

function dismissToast(id, { silent = false } = {}) {
  const before = appState.toasts.length;
  appState.toasts = appState.toasts.filter((t) => t.id !== id);
  if (appState.toasts.length !== before && !silent) renderApp();
  else if (appState.toasts.length !== before) {
    const node = document.querySelector(`[data-toast-id="${id}"]`);
    if (node) node.remove();
  }
}

function buildToastStack() {
  if (!appState.toasts.length) return null;
  return h('div', { class: 'ambient-toast-stack', role: 'status', 'aria-live': 'polite', 'data-toast-stack': 'true' },
    appState.toasts.map((t) =>
      h('div', {
        class: `ambient-toast kind-${t.kind}`,
        'data-toast-id': t.id,
        style: { '--toast-ms': `${t.durationMs}ms` },
      },
        h('span', { class: `u-dot ${t.kind === 'need' ? 'need' : 'run'}` }),
        h('div', { class: 'ambient-toast-copy' },
          h('div', { class: 'ambient-toast-text', text: t.text }),
          t.detail ? h('div', { class: 'ambient-toast-sub', text: t.detail }) : null,
        ),
        t.undo
          ? h('button', {
              class: 'ambient-toast-undo',
              type: 'button',
              'data-toast-undo': t.id,
              text: 'Undo',
              onclick: () => {
                const fn = t.undo;
                dismissToast(t.id, { silent: true });
                fn();
              },
            })
          : null,
        h('button', {
          class: 'ambient-toast-close',
          type: 'button',
          'aria-label': 'Dismiss notification',
          text: '×',
          onclick: () => dismissToast(t.id),
        }),
        h('span', { class: 'ambient-toast-bar', 'aria-hidden': 'true' }),
      ),
    ),
  );
}

function setDegradedNotice(presetKey) {
  appState.degradedNotice = presetKey ? (DEGRADED_PRESETS[presetKey] || null) : null;
  if (presetKey === 'sse') appState.sseReconnectAttempt = 2;
  if (appState.degradedNotice) {
    setPersonaLine(`${appState.degradedNotice.title} — ${appState.degradedNotice.detail}`);
    Beta.logActivity(appState, { kind: 'system', title: appState.degradedNotice.title, detail: appState.degradedNotice.detail });
  } else {
    setPersonaLine('All speech, voice, and local GPU paths healthy.');
  }
  renderApp();
}

function buildDegradedNoticeBar() {
  return Beta.buildEnhancedDegradedBar(getBetaCtx());
}

// Unified approval action with 5-second Undo toast everywhere (Home, Voice, Palette, Mobile)
function approveNeedItem(item, sourceEl = null) {
  if (!item || item.done) return;
  if (item.live && live?.home) { live.home.decide(item, 'approve', sourceEl); return; }
  item.done = true;
  item.decision = 'approved';
  Beta.logActivity(appState, { kind: 'approvals', title: `Approved: ${item.title}`, detail: item.meta, page: item.projectId ? 'projects' : 'home', projectId: item.projectId || null });
  const rem = appState.needs.filter((n) => !n.done).length;
  const nextState = rem === 0 ? 'idle' : 'needs-you';
  syncRunTimerForState(nextState);
  const msg = rem === 0
    ? `Approved "${item.title}". All items cleared.`
    : `Approved "${item.title}". ${rem} left.`;
  appState.ambientWhisperReply = msg;
  if (sourceEl && !isNeonOffscreen()) {
    reactTo(sourceEl, 'approve', msg, nextState);
  } else {
    appState.neonState = nextState;
    stage.setState(nextState);
    setPersonaLine(msg);
  }
  pushToast({
    text: `Approved: ${item.title}`,
    detail: '5 seconds to undo before executing',
    kind: 'run',
    durationMs: 5000,
    undo: () => {
      item.done = false;
      appState.neonState = 'needs-you';
      syncRunTimerForState('needs-you');
      stage.setState('needs-you');
      appState.ambientWhisperReply = `Undid approval for "${item.title}". Back in Needs you.`;
      setPersonaLine(appState.ambientWhisperReply);
      pushToast({ text: `Restored "${item.title}" to Needs you.`, kind: 'info', durationMs: 3000 });
      renderApp();
    },
  });
}

function startFreshThread() {
  if (live) { live.newChat(); if (appState.page !== 'chat') setPage('chat'); return; }
  const idx = appState.threads.length + 1;
  const id = `t-new-${idx}`;
  const fresh = {
    id,
    title: `Quick Chat ${idx}`,
    scopeLabel: 'Main chat',
    preview: 'Fresh thread ready for your prompt.',
    time: 'Just now',
    badge: 'New',
    kind: 'run',
    messages: [
      { id: nextMsgId(), role: 'neon', engine: appState.privateMode ? 'Private · Local GPU' : 'Auto · Neon', privateOnly: appState.privateMode, meta: 'New thread', text: 'Fresh thread open. What are we tackling?' },
    ],
  };
  appState.threads.unshift(fresh);
  appState.activeThread = id;
  appState.messages = fresh.messages;
  appState.slashMenuOpen = false;
  setPersonaLine('Opened a fresh chat thread.');
  if (appState.page !== 'chat') setPage('chat');
  else renderApp();
}

function jumpToVoiceCatchup() {
  const voiceTh = appState.threads.find((t) => t.id === 't-voice-phone');
  if (voiceTh) {
    appState.activeThread = voiceTh.id;
    appState.messages = voiceTh.messages;
  }
  setPersonaLine('Loaded your last phone voice exchange in Chat.');
  setPage('chat');
}

function replayMessageAloud(msg) {
  if (!msg) return;
  if (live) { live.replayMessage(msg); return; }
  if (appState.speakingMsgId === msg.id) {
    bargeInStop();
    return;
  }
  appState.speakingMsgId = msg.id;
  appState.neonState = 'speaking';
  syncRunTimerForState('speaking');
  stage.setState('speaking');
  setPersonaLine(`Reading aloud (${appState.voiceMode}): "${msg.text.slice(0, 84)}${msg.text.length > 84 ? '…' : ''}"`);
  if (speakClearTimer) clearTimeout(speakClearTimer);
  speakClearTimer = setTimeout(() => {
    if (appState.speakingMsgId === msg.id) {
      appState.speakingMsgId = null;
      if (appState.neonState === 'speaking') {
        appState.neonState = 'idle';
        stage.setState('idle');
      }
      renderApp();
    }
  }, 4500);
  renderApp();
}

function copyMessageText(msg, overrideText = null) {
  const txt = overrideText || msg?.text || '';
  if (!txt) return;
  try { navigator.clipboard?.writeText(txt); } catch {}
  appState.copiedMsgId = msg?.id || 'draft';
  pushToast({ text: overrideText ? 'Draft copied to clipboard.' : 'Reply copied to clipboard.', kind: 'info', durationMs: 2400 });
  if (copyClearTimer) clearTimeout(copyClearTimer);
  copyClearTimer = setTimeout(() => {
    appState.copiedMsgId = null;
    renderApp();
  }, 2000);
  renderApp();
}

function bargeInStop() {
  if (live) {
    live.stopVoice();
    if (live.running()) live.cancel();
  }
  const wasActive = appState.liveTalk || appState.dictating || appState.neonState === 'working' || appState.neonState === 'thinking' || appState.neonState === 'speaking' || Boolean(appState.speakingMsgId);
  if (dictationTimer) { clearInterval(dictationTimer); dictationTimer = null; }
  if (speakClearTimer) { clearTimeout(speakClearTimer); speakClearTimer = null; }
  appState.liveTalk = false;
  appState.pendingConfirm = null;
  appState.liveTalkHeard = '';
  appState.dictating = false;
  appState.speakingMsgId = null;
  appState.runStalled = false;
  appState.neonState = 'idle';
  syncRunTimerForState('idle');
  stage.setState('idle');
  appState.ambientWhisperReply = wasActive ? 'Stopped. Back to calm.' : 'Already calm.';
  setPersonaLine(appState.ambientWhisperReply);
  if (wasActive) pushToast({ text: 'Stopped active speech / task.', kind: 'info', durationMs: 2600 });
  renderApp();
}

function cleanDictationText(raw) {
  let out = String(raw || '')
    .replace(/\b(?:um+|uh+|er+|hmm+)\b,?/gi, '')
    .replace(/\byou know,?/gi, '')
    .replace(/\s+,/g, ',')
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/[,;:\s]+$/, '')
    .trim();
  if (out && /^[a-z]/.test(out)) out = out[0].toUpperCase() + out.slice(1);
  if (out && !/[.!?]$/.test(out)) out += '.';
  return out;
}

function dictationInputs() {
  return Array.from(document.querySelectorAll('.composer-input'));
}

function autoResizeTextarea(ta) {
  if (!ta || ta.tagName !== 'TEXTAREA') return;
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(104, Math.max(24, ta.scrollHeight))}px`;
}

function paintDictation() {
  const text = appState.dictationDraft;
  dictationInputs().forEach((inp) => {
    inp.value = text;
    Phone.syncPhoneField(inp);
    autoResizeTextarea(inp);
  });
}

function startDictation(fromEl) {
  if (appState.dictating) return;
  appState.dictating = true;
  appState.dictationCleaned = false;
  const field = fromEl && fromEl.closest ? fromEl.closest('.composer-shell') : null;
  const inp = field ? field.querySelector('.composer-input') : null;
  dictationBase = inp ? inp.value.trim() : '';
  appState.dictationDraft = dictationBase;
  appState.neonState = 'listening';
  syncRunTimerForState('listening');
  stage.setState('listening');
  setPersonaLine('Dictating into the text box — words stay in your draft only and never fire commands.');
  const words = DICTATION_SAMPLE.split(' ');
  let i = 0;
  dictationTimer = setInterval(() => {
    if (!appState.dictating) return;
    appState.dictationDraft = (dictationBase ? dictationBase + ' ' : '') + words.slice(0, i + 1).join(' ');
    paintDictation();
    i += 1;
    if (i >= words.length) stopDictation({ silent: false, autoClean: true });
  }, 280);
  renderApp();
}

function stopDictation({ silent = false, autoClean = true } = {}) {
  if (!appState.dictating) return;
  appState.dictating = false;
  if (dictationTimer) { clearInterval(dictationTimer); dictationTimer = null; }
  if (autoClean && appState.dictationDraft) {
    appState.dictationDraft = cleanDictationText(appState.dictationDraft);
    appState.dictationCleaned = true;
  }
  paintDictation();
  if (!silent) {
    appState.neonState = 'idle';
    syncRunTimerForState('idle');
    stage.setState('idle');
    setPersonaLine('Dictation cleaned and ready in your draft — edit it, tap Polish, or hit Send.');
  }
  renderApp();
}

function toggleDictation(fromEl) {
  if (live) { live.toggleMic({ liveTalk: false }); return; }
  if (appState.dictating) stopDictation();
  else startDictation(fromEl);
}

function polishDraft(fromEl) {
  if (live) { live.polishDraft(); return; }
  const inp = document.querySelector('.composer-input');
  const raw = inp ? inp.value : appState.dictationDraft;
  const polished = cleanDictationText(raw)
    .replace(/\bcan you check on the rental listing draft and then summarize what changed\.?$/i, 'Check the Rental listing draft and summarize what changed.');
  appState.dictationDraft = polished;
  appState.dictationCleaned = true;
  dictationInputs().forEach((el) => { el.value = polished; autoResizeTextarea(el); });
  pushToast({ text: 'Draft polished on local Strata GPU.', kind: 'run', durationMs: 3200 });
  reactTo(fromEl, 'inspect', 'Polished on the local GPU — filler words out, grammar tightened.', null);
  renderApp();
}

function toggleLiveTalk() {
  if (live) { live.toggleMic({ liveTalk: true }); return; }
  appState.liveTalk = !appState.liveTalk;
  appState.pendingConfirm = null;
  appState.voiceHint = '';
  if (appState.liveTalk) {
    appState.liveTalkHeard = '';
    appState.neonState = 'listening';
    syncRunTimerForState('listening');
    stage.setState('listening');
    appState.ambientWhisperReply = 'Voice Control active — say a command or ask Neon directly. Risky actions wait for "confirm".';
    setPersonaLine(appState.ambientWhisperReply);
  } else {
    appState.liveTalkHeard = '';
    appState.neonState = 'idle';
    syncRunTimerForState('idle');
    stage.setState('idle');
    appState.ambientWhisperReply = 'Voice Control stopped. Back to calm.';
    setPersonaLine(appState.ambientWhisperReply);
  }
  renderApp();
}

function confirmPendingVoiceAction() {
  const pending = appState.pendingConfirm;
  if (!pending) return;
  appState.pendingConfirm = null;
  appState.liveTalkHeard = 'Confirmed.';
  pending.onConfirm();
  renderApp();
}

function cancelPendingVoiceAction() {
  if (!appState.pendingConfirm) return;
  const label = appState.pendingConfirm.label;
  appState.pendingConfirm = null;
  appState.liveTalkHeard = 'Cancelled.';
  appState.neonState = appState.liveTalk ? 'listening' : 'idle';
  stage.setState(appState.neonState);
  pushToast({ text: `Cancelled: ${label}`, kind: 'info', durationMs: 3000 });
  renderApp();
}

// Deterministic spoken command dispatcher mirroring v1/src/voice/commands.mjs
function handleSpokenCommand(phrase) {
  const text = String(phrase || '').trim();
  if (!text) return;
  const norm = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  appState.liveTalkHeard = `"${text}"`;
  appState.voiceHint = '';

  if (appState.pendingConfirm) {
    if (/^(confirm|yes|go ahead|do it|approve)$/.test(norm)) {
      confirmPendingVoiceAction();
      return;
    }
    if (/^(cancel|no|stop|never mind)$/.test(norm)) {
      cancelPendingVoiceAction();
      return;
    }
  }

  if (/^(stop|cancel|halt|stop talking)$/.test(norm)) {
    bargeInStop();
    return;
  }
  if (/^(open|go to|show)\s+(home|chat|projects|workbench|settings)$/.test(norm)) {
    const dest = norm.split(' ').pop();
    pushToast({ text: `Voice command: Opened ${PAGES.find((p) => p.id === dest)?.label || dest}`, kind: 'run', durationMs: 3200 });
    setPage(dest);
    return;
  }
  if (/^(approve|allow|accept)/.test(norm)) {
    const nextNeed = appState.needs.find((n) => !n.done);
    if (!nextNeed) {
      pushToast({ text: 'Nothing waiting for approval.', kind: 'info', durationMs: 3000 });
      renderApp();
      return;
    }
    appState.pendingConfirm = {
      id: nextNeed.id,
      label: nextNeed.title,
      detail: `Ready to approve "${nextNeed.title}". Say "confirm" or tap Confirm.`,
      onConfirm: () => approveNeedItem(nextNeed),
    };
    appState.neonState = 'needs-you';
    stage.setState('needs-you');
    setPersonaLine(appState.pendingConfirm.detail);
    renderApp();
    return;
  }
  if (/^(read that again|repeat that|read last reply)$/.test(norm)) {
    const lastNeon = [...appState.messages].reverse().find((m) => m.role === 'neon');
    if (lastNeon) replayMessageAloud(lastNeon);
    else pushToast({ text: 'Nothing to read yet.', kind: 'info', durationMs: 2800 });
    return;
  }
  if (/^scroll\s+(down|up)$/.test(norm)) {
    const dir = norm.endsWith('up') ? -240 : 240;
    const scroller = document.querySelector('.chat-feed, .mob-chat-feed, .ambient-compact-cards');
    if (scroller) scroller.scrollBy({ top: dir, behavior: 'smooth' });
    pushToast({ text: `Voice command: Scrolled ${dir > 0 ? 'down' : 'up'}`, kind: 'info', durationMs: 2400 });
    renderApp();
    return;
  }
  if (/^new chat$/.test(norm)) {
    startFreshThread();
    pushToast({ text: 'Voice command: Started a new chat.', kind: 'run', durationMs: 3000 });
    return;
  }
  // Gentle near-miss hint like live voice-control.js
  if (/\b(project|approve|switch|scroll)\b/.test(norm) && norm.split(' ').length <= 5) {
    appState.voiceHint = 'Tip: try "Open Projects", "Approve it", "Scroll down", or "Read that again".';
    renderApp();
    return;
  }
  // Not a command -> direct spoken turn to Neon
  submitComposerPrompt(text, { fromVoiceControl: true });
}

// Plain words for the top-right pill. It only exists while something is going on.
const STATUS_PILL_LABELS = {
  listening: 'Listening',
  speaking: 'Speaking',
  'needs-you': 'Needs you',
};

function buildStatusPill() {
  const state = appState.neonState || 'idle';
  // Thinking, working and stalled runs are already reported by the run bar under the header.
  if (appState.runStalled || state === 'thinking' || state === 'working') return null;
  // While Live Talk is on, the Voice button already says "Listening".
  if (state === 'idle' || (state === 'listening' && appState.liveTalk)) return null;
  const label = STATUS_PILL_LABELS[state] || state;
  return h('button', {
    class: `ambient-status-pill ${appState.activityDrawerOpen ? 'on' : ''}`.trim(),
    type: 'button',
    'data-status-pill': 'true',
    'data-activity-btn': 'true',
    title: `${label} · Show recent activity`,
    'aria-label': `${label}. Show recent activity`,
    onclick: () => { appState.activityDrawerOpen = !appState.activityDrawerOpen; renderApp(); },
  },
    h('span', { class: `u-dot ${state === 'needs-you' ? 'need' : 'run'}`, 'aria-hidden': 'true' }),
    h('span', { text: label }),
  );
}

function buildVoiceControlBtn({ mobile = false } = {}) {
  const isConfirming = Boolean(appState.pendingConfirm);
  const active = appState.liveTalk || isConfirming;
  return h('button', {
    class: `ambient-voice-control-btn ${active ? 'on' : ''} ${isConfirming ? 'confirming' : ''} ${mobile ? 'mobile' : ''}`.trim(),
    type: 'button',
    'data-voice-control-btn': 'true',
    'aria-pressed': active ? 'true' : 'false',
    title: active
      ? 'Stop Voice Control / Live Talk (V or Esc)'
      : 'Voice Control — spoken commands & live talk (V)',
    onclick: () => toggleLiveTalk(),
  },
    h('span', { class: 'vc-wave', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
    h('span', { class: 'vc-label', text: isConfirming ? 'Confirm?' : (active ? 'Listening' : 'Voice') }),
  );
}

function buildVoiceControlBar({ mobile = false } = {}) {
  if (!appState.liveTalk && !appState.pendingConfirm) return null;
  const demoCommands = [
    { label: '“Open Projects”', say: 'Open Projects' },
    { label: '“Approve it”', say: 'Approve it' },
    { label: '“Read that again”', say: 'Read that again' },
    { label: '“Scroll down”', say: 'Scroll down' },
  ];

  return h('div', {
    class: `voice-control-bar ${appState.pendingConfirm ? 'confirming' : ''} ${mobile ? 'mobile' : ''}`.trim(),
    'data-voice-control-bar': 'true',
    role: 'region',
    'aria-label': 'Voice Control',
  },
    appState.pendingConfirm
      ? h('div', { class: 'vc-confirm-row', 'data-voice-confirm': 'true' },
          h('span', { class: 'u-dot need' }),
          h('span', { class: 'vc-confirm-text', text: appState.pendingConfirm.detail }),
          h('div', { class: 'vc-confirm-actions' },
            h('button', {
              class: 'u-btn need sm',
              type: 'button',
              'data-voice-confirm-yes': 'true',
              text: 'Confirm',
              onclick: () => confirmPendingVoiceAction(),
            }),
            h('button', {
              class: 'u-btn sm',
              type: 'button',
              text: 'Cancel',
              onclick: () => cancelPendingVoiceAction(),
            }),
          ),
        )
      : h('div', { class: 'vc-live-row' },
          h('div', { class: 'vc-status-head' },
            h('span', { class: 'vc-wave on', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
            h('span', { class: 'vc-tag', text: 'Voice Control' }),
            h('span', { class: 'vc-heard', text: appState.liveTalkHeard || 'Listening for commands or spoken questions…' }),
          ),
          h('div', { class: 'vc-cmd-chips' },
            demoCommands.map((c) =>
              h('button', {
                class: 'u-chip sm',
                type: 'button',
                text: c.label,
                onclick: () => handleSpokenCommand(c.say),
              }),
            ),
            h('button', {
              class: 'u-btn sm vc-stop-btn',
              type: 'button',
              text: '■ Stop',
              onclick: () => bargeInStop(),
            }),
          ),
        ),
    appState.voiceHint ? h('div', { class: 'vc-hint', text: appState.voiceHint }) : null,
  );
}

function cycleVoiceRoute(fromEl) {
  if (live) { live.cycleVoiceRoute(); return; }
  const modes = ['Headphones', 'Speakers', 'Muted'];
  const idx = modes.indexOf(appState.voiceMode);
  appState.voiceMode = modes[(idx + 1) % modes.length];
  const line = appState.voiceMode === 'Muted'
    ? 'Voice replies muted — text-only until you switch it back.'
    : `Voice replies routed to ${appState.voiceMode}.`;
  pushToast({ text: line, kind: 'info', durationMs: 2600 });
  if (fromEl && !isNeonOffscreen()) {
    reactTo(fromEl, 'poke', line, appState.voiceMode === 'Muted' ? 'idle' : 'speaking');
  } else {
    setPersonaLine(line);
  }
  renderApp();
}

function togglePrivateMode(fromEl = null) {
  appState.privateMode = !appState.privateMode;
  appState.selectedEngine = appState.privateMode ? 'local' : 'auto';
  const line = appState.privateMode
    ? 'Private mode on — local Strata GPU only, nothing sent to cloud.'
    : 'Private mode off — back to Auto routing.';
  pushToast({ text: line, kind: appState.privateMode ? 'run' : 'info', durationMs: 3000 });
  if (fromEl && !isNeonOffscreen()) reactTo(fromEl, 'inspect', line, null);
  else setPersonaLine(line);
  renderApp();
}

// ---- The ⋯ options menu in the message box -------------------------------------------------------------
// On the live desktop and tablet layouts the message box carries one ⋯ button that holds the chat options
// (Show/Hide Neon, Plan-First/Build, engine, voice output, Private) and the commands that "/" lists.
// The phone and the sandbox keep the controls where they were.
function composerMenuMode(phone = false) {
  return Boolean(live) && !phone && appState.device !== 'mobile';
}

// Commands the ⋯ menu already offers as controls, and one that only has sample numbers behind it in the live app.
const MENU_COVERED_COMMANDS = new Set(['/plan', '/build', '/private']);
const LIVE_HIDDEN_COMMANDS = new Set(['/compact']);

function listSlashCommands({ menu = false } = {}) {
  return SLASH_COMMANDS.filter((c) => !(menu && LIVE_HIDDEN_COMMANDS.has(c.cmd)));
}

function closeComposerMenuQuietly() {
  if (!appState.composerMenuOpen) return;
  appState.composerMenuOpen = false;
  document.querySelectorAll('.composer-menu').forEach((el) => el.remove());
  document.querySelectorAll('[data-composer-menu]').forEach((el) => el.setAttribute('aria-expanded', 'false'));
}

// A click anywhere outside the ⋯ menu and its button closes it. It is removed directly, not redrawn, so the
// click that closed it still reaches whatever was under the pointer.
document.addEventListener('click', (e) => {
  if (!appState.composerMenuOpen) return;
  const t = e.target;
  if (t instanceof Element && t.closest('.composer-menu, [data-composer-menu]')) return;
  closeComposerMenuQuietly();
}, true);

function composerMenuSummary() {
  const engine = Beta.getEngineMeta(appState.privateMode ? 'local' : appState.selectedEngine).short;
  const mode = appState.chatMode === 'build' ? 'Build' : 'Plan-First';
  return `${mode} · ${engine} · Voice ${appState.voiceMode}`;
}

// The dot on the ⋯ button: Private is on, or a named engine is picked instead of Auto.
function composerMenuHasNonDefault() {
  return Boolean(appState.privateMode) || Boolean(appState.selectedEngine && appState.selectedEngine !== 'auto');
}

function buildComposerMenu() {
  const hidden = getPresenceMode() === 'voice';
  const state = appState.neonState || 'idle';
  const effectiveEngine = appState.privateMode ? 'local' : appState.selectedEngine;
  // A pick closes the menu first, then does what the old control did.
  const pick = (fn) => () => { appState.composerMenuOpen = false; fn(); };
  const title = (text) => h('div', { class: 'composer-menu-title', text });
  const section = (label, ...rows) => h('div', { class: 'composer-menu-section', role: 'group', 'aria-label': label }, title(label), rows.flat());

  const neonRow = h('button', {
    class: 'composer-menu-row',
    type: 'button',
    role: 'menuitem',
    'data-neon-toggle': hidden ? 'show' : 'hide',
    title: hidden ? 'Bring Neon back into the room' : 'Hide Neon and use the full width',
    onclick: pick(() => { if (hidden) triggerPortalEntrance(); else triggerPortalExit(); }),
  },
    h('span', { class: `u-dot ${state === 'needs-you' ? 'need' : 'run'}`, 'aria-hidden': 'true' }),
    h('span', { class: 'composer-menu-label', text: hidden ? 'Show Neon' : 'Hide Neon' }),
  );

  const modeRow = h('div', { class: 'composer-menu-seg', role: 'group', 'aria-label': 'Operating mode' },
    [['plan', 'Plan-First', 'Propose steps and confirm before edits'], ['build', 'Build', 'Execute changes directly']].map(([id, label, tip]) =>
      h('button', {
        class: `composer-menu-seg-btn ${appState.chatMode === id ? 'on' : ''}`.trim(),
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': appState.chatMode === id ? 'true' : 'false',
        'data-chat-mode': id,
        title: tip,
        text: label,
        onclick: pick(() => Beta.setChatMode(getBetaCtx(), id)),
      })),
  );

  const engineRows = Beta.ENGINE_OPTIONS.map((eng) =>
    h('button', {
      class: `composer-menu-row ${effectiveEngine === eng.id ? 'on' : ''} ${eng.disabled ? 'off' : ''}`.trim(),
      type: 'button',
      role: 'menuitemradio',
      'aria-checked': effectiveEngine === eng.id ? 'true' : 'false',
      'data-engine-option': eng.id,
      disabled: eng.disabled ? true : null,
      title: eng.sub || eng.label,
      onclick: pick(() => Beta.setChatEngine(getBetaCtx(), eng.id)),
    },
      h('span', { class: 'composer-menu-check', 'aria-hidden': 'true', text: effectiveEngine === eng.id ? '✓' : '' }),
      h('span', { class: 'composer-menu-label', text: eng.label }),
    ));

  // Voice output cycles Headphones / Speakers / Muted, so the menu stays open for another click.
  const voiceRow = h('button', {
    class: `composer-menu-row ${appState.voiceMode === 'Muted' ? 'muted' : ''}`.trim(),
    type: 'button',
    role: 'menuitem',
    'data-composer-route': 'true',
    title: 'Click to cycle Headphones / Speakers / Muted',
    onclick: (e) => cycleVoiceRoute(e.currentTarget),
  },
    h('span', { class: 'composer-menu-label', text: 'Voice output' }),
    h('span', { class: 'composer-menu-value', text: appState.voiceMode }),
  );

  const privateRow = h('button', {
    class: `composer-menu-row ${appState.privateMode ? 'on' : ''}`.trim(),
    type: 'button',
    role: 'menuitemcheckbox',
    'aria-checked': appState.privateMode ? 'true' : 'false',
    'data-composer-private': 'true',
    title: appState.privateMode ? 'Private mode ON (local GPU only)' : 'Private mode (keep on the local GPU only)',
    onclick: pick(() => togglePrivateMode()),
  },
    h('span', { class: 'composer-menu-label', text: 'Private' }),
    h('span', { class: 'composer-menu-value', text: appState.privateMode ? 'On · local GPU only' : 'Off' }),
  );

  const commandRows = listSlashCommands({ menu: true })
    .filter((c) => !MENU_COVERED_COMMANDS.has(c.cmd))
    .map((c) => h('button', {
      class: 'composer-menu-row command',
      type: 'button',
      role: 'menuitem',
      'data-menu-command': c.cmd,
      title: c.desc,
      onclick: pick(() => c.run()),
    },
      h('code', { text: c.cmd }),
      h('span', { class: 'composer-menu-label', text: c.label }),
    ));

  return h('div', { class: 'composer-menu', role: 'menu', 'aria-label': 'Chat options and commands', 'data-composer-menu-panel': 'true' },
    section('Neon', neonRow),
    section('Mode', modeRow),
    section('Engine', engineRows),
    section('Output', voiceRow, privateRow),
    section('Commands', commandRows),
  );
}

function addSampleAttachment({ simulateError = false } = {}) {
  if (live) { live.pickDesktopFiles(); return; }
  if (simulateError) {
    Beta.queueAttachmentWithProgress(getBetaCtx(), {
      name: 'screen-recording-4k.mov',
      kind: 'doc',
      size: '38.4 MB',
      simulateError: true,
    });
    return;
  }
  const sample = SAMPLE_ATTACHMENTS[attachSeq % SAMPLE_ATTACHMENTS.length];
  attachSeq += 1;
  // Every 4th sample click demonstrates the upload error + Retry state
  const triggerErr = attachSeq % 4 === 0;
  Beta.queueAttachmentWithProgress(getBetaCtx(), {
    name: triggerErr ? 'large-capture.mov' : sample.name,
    kind: sample.kind,
    size: triggerErr ? '32 MB' : sample.size,
    simulateError: triggerErr,
  });
}

// Files on the clipboard. Some browsers list a pasted screenshot only under items, not under files.
function clipboardFiles(clipboard) {
  if (!clipboard) return [];
  if (clipboard.files && clipboard.files.length) return Array.from(clipboard.files);
  const out = [];
  for (const item of Array.from(clipboard.items || [])) {
    if (item.kind !== 'file') continue;
    const f = item.getAsFile?.();
    if (f) out.push(f);
  }
  return out;
}

function removeAttachment(id) {
  if (live) { live.removeAttachment(id); return; }
  appState.attachments = appState.attachments.filter((a) => a.id !== id);
  renderApp();
}

function openShortcutSheet() {
  appState.shortcutSheetOpen = true;
  appState.slashMenuOpen = false;
  renderApp();
}

function closeShortcutSheet() {
  appState.shortcutSheetOpen = false;
  renderApp();
}

function buildShortcutSheet() {
  if (!appState.shortcutSheetOpen) return null;
  const keyRows = [
    [getShortcutLabel(), 'Open Command Palette'],
    ['V', 'Toggle Voice Control (commands & live talk)'],
    ['M', 'Cycle Voice output (Headphones / Speakers / Muted)'],
    ['/', 'Open Slash Commands inside the composer'],
    ['Shift + Enter', 'Insert a new line in the composer'],
    ['Esc', 'Stop active speech / close overlays / collapse card'],
    ['?', 'Show or hide this shortcuts sheet'],
  ];
  const voiceRows = [
    ['“Open Projects / Home / Chat / Workbench”', 'Switch view immediately'],
    ['“Approve it” → “Confirm”', 'Reads back pending approval, waits for spoken confirm'],
    ['“Read that again” / “Read the rest”', 'Replays spoken head or detail cards aloud'],
    ['“Scroll down” / “Scroll up”', 'Scrolls the active feed or deck'],
    ['“New chat” / “Stop”', 'Starts a fresh thread or barges in to stop speech'],
  ];
  return h('div', {
    class: 'cmd-palette-backdrop',
    'data-shortcut-sheet': 'true',
    onclick: (e) => { if (e.target === e.currentTarget) closeShortcutSheet(); },
  },
    h('div', { class: 'shortcut-sheet-dialog', role: 'dialog', 'aria-label': 'Keyboard and Voice Shortcuts' },
      h('div', { class: 'shortcut-sheet-head' },
        h('div', {},
          h('h3', { text: 'Keyboard & Voice Shortcuts' }),
          h('p', { text: 'Deterministic voice commands run in code without touching your unsent text draft.' }),
        ),
        h('button', { class: 'u-btn sm', type: 'button', text: 'Esc', onclick: closeShortcutSheet }),
      ),
      h('div', { class: 'shortcut-sheet-cols' },
        h('div', { class: 'shortcut-col' },
          h('h4', { text: 'Keyboard' }),
          keyRows.map(([k, d]) =>
            h('div', { class: 'shortcut-row' }, h('kbd', { text: k }), h('span', { text: d })),
          ),
        ),
        h('div', { class: 'shortcut-col' },
          h('h4', { text: 'Spoken Commands (Voice Control)' }),
          voiceRows.map(([k, d]) =>
            h('div', { class: 'shortcut-row' }, h('code', { text: k }), h('span', { text: d })),
          ),
        ),
      ),
    ),
  );
}

// Unified message submission (handles slash commands, Queue/Steer while busy, attachments, private mode, scope)
function submitComposerPrompt(rawText, { sourceEl = null, fromVoiceControl = false } = {}) {
  const text = String(rawText || '').trim();
  const hasLiveAttachment = Boolean(live && (appState.attachments || []).some((a) => a.status !== 'error' && a.serverId));
  if (!text && !hasLiveAttachment) return;

  if (text.startsWith('/')) {
    if (live && /^\/(new|local)\b/i.test(text)) {
      appState.slashMenuOpen = false;
      appState.slashQuery = '';
      appState.dictationDraft = '';
      live.send(text, { fromVoiceControl });
      return;
    }
    const match = SLASH_COMMANDS.find((c) => text.toLowerCase().startsWith(c.cmd) && (!live || c.cmd !== '/compact'));
    appState.slashMenuOpen = false;
    appState.slashQuery = '';
    if (match) {
      match.run();
      return;
    }
  }

  if (live && (appState.attachments || []).some((a) => a.status === 'uploading')) {
    pushToast({ text: 'Wait for the upload to finish before sending.', kind: 'info', durationMs: 2600 });
    return;
  }

  if (dictationTimer) { clearInterval(dictationTimer); dictationTimer = null; }
  appState.dictating = false;
  appState.dictationDraft = '';
  appState.dictationCleaned = false;
  appState.slashMenuOpen = false;

  if (live) { live.send(text, { fromVoiceControl }); return; }

  const isBusy = appState.neonState === 'working' || appState.neonState === 'thinking' || Boolean(live?.running());
  if (isBusy && appState.deliveryMode === 'queue' && !fromVoiceControl) {
    appState.queuedPrompts.push({ id: `q-${Date.now()}`, text });
    pushToast({ text: `Queued next (${appState.queuedPrompts.length}): "${text.slice(0, 44)}"`, kind: 'info', durationMs: 3200 });
    renderApp();
    return;
  }

  const scope = getActiveScope();
  const readyAttachments = appState.attachments.filter((a) => a.status !== 'error');
  const attachedNames = readyAttachments.map((a) => a.name);
  const attachedObjects = readyAttachments.map((a) => ({ ...a }));
  appState.attachments = [];

  if (appState.simulateNextSendFail) {
    appState.simulateNextSendFail = false;
    appState.messages.push({
      id: nextMsgId(),
      role: 'me',
      text,
      attachments: attachedNames,
      attachmentObjects: attachedObjects,
      privateOnly: appState.privateMode,
      failed: true,
      failReason: 'Failed to deliver · SSE write timed out',
    });
    Beta.logActivity(appState, { kind: 'system', title: 'Message delivery failed', detail: `"${text.slice(0, 48)}" — awaiting Retry`, page: 'chat' });
    pushToast({ text: 'Send failed — tap Retry send on the message bubble.', kind: 'need', durationMs: 4500 });
    renderApp();
    return;
  }

  appState.messages.push({
    id: nextMsgId(),
    role: 'me',
    text,
    attachments: attachedNames,
    attachmentObjects: attachedObjects,
    privateOnly: appState.privateMode,
  });

  appState.contextPct = Math.min(94, (appState.contextPct || 68) + 6);
  const engMeta = Beta.getEngineMeta(appState.privateMode ? 'local' : appState.selectedEngine);
  const engineLabel = fromVoiceControl ? 'Voice Control · v4 Turbo' : engMeta.label;
  const modeTag = appState.chatMode === 'plan' ? 'Plan-First' : 'Build';
  const steerPrefix = isBusy ? 'Steered active run: ' : '';
  const replyText = `${steerPrefix}Handled "${text}" in ${scope.label} (${modeTag})${attachedNames.length ? ` with ${attachedNames.join(', ')}` : ''}.`;
  const wantsCode = /\b(code|snippet|js|css|example|diff)\b/i.test(text);
  const replyMsg = {
    id: nextMsgId(),
    role: 'neon',
    engine: engineLabel,
    privateOnly: appState.privateMode,
    meta: `${scope.label} · ${modeTag} · ${appState.voiceMode === 'Muted' ? 'Muted' : 'Spoken head'}`,
    text: replyText,
    codeBlocks: wantsCode
      ? [{
          id: `cb-${Date.now()}`,
          lang: 'js',
          filename: 'example.mjs',
          code: `// ${modeTag} mode · ${engineLabel}\nexport function checkScope() {\n  return { scope: "${scope.label}", ready: true };\n}`,
        }]
      : undefined,
    cards: {
      checked: [
        `Scope: ${scope.label} · Mode: ${modeTag}`,
        `Routing: ${engineLabel} · Context: ${appState.contextPct}%`,
      ],
    },
  };
  appState.messages.push(replyMsg);
  Beta.logActivity(appState, { kind: 'runs', title: `Prompt in ${scope.label}`, detail: text.slice(0, 64), page: appState.page });

  if (appState.page === 'workbench' || appState.page === 'projects' || appState.page === 'settings') {
    appState.replyDrawerMessages.push(
      { id: nextMsgId(), role: 'me', text, attachments: attachedNames, attachmentObjects: attachedObjects, privateOnly: appState.privateMode },
      { ...replyMsg, id: nextMsgId() },
    );
    if (appState.page === 'workbench') {
      appState.replyDrawerOpen = true;
    }
  }

  appState.ambientWhisperReply = appState.voiceMode === 'Muted'
    ? `Text reply (${scope.label}): ${replyText}`
    : replyText;
  const nextState = appState.voiceMode === 'Muted' ? 'idle' : 'speaking';
  syncRunTimerForState(nextState);
  if (sourceEl && !isNeonOffscreen()) {
    reactTo(sourceEl, 'approve', appState.ambientWhisperReply, nextState);
  } else {
    appState.neonState = nextState;
    stage.setState(nextState);
    setPersonaLine(appState.ambientWhisperReply);
  }
  renderApp();
}

// One unified composer shared by Home dock, Neon-hidden dock, Chat, Mobile Chat, and Mobile Ask bar:
// - Multi-line textarea (Shift+Enter newline, Enter sends, '/' opens slash menu)
// - Dictate mic INSIDE the text field (never fires commands)
// - Scope chip, Attachments, Queue/Steer while busy, Attach, Private, Voice route/Mute, and Send/Stop barge-in
function buildComposerField({ placeholder, sendLabel = 'Send', compact = false, showScope = true, onFocusInput = null, leadingAction = null, phone = false } = {}) {
  const scope = getActiveScope();
  const isBusy = appState.neonState === 'working' || appState.neonState === 'thinking' || Boolean(live?.running());
  const isInterruptible = isBusy || appState.neonState === 'speaking' || appState.liveTalk;

  const menuMode = composerMenuMode(phone);
  // With the ⋯ menu, the box says that "/" lists the commands (unless the line already does).
  const hintedPlaceholder = menuMode && placeholder && !placeholder.includes('/')
    ? `${placeholder.replace(/…$/, '')}… (type / for commands)`
    : placeholder;

  const ta = h('textarea', {
    class: 'composer-input',
    rows: '1',
    placeholder: appState.dictating
      ? 'Dictating into draft… (edit freely before sending)'
      : hintedPlaceholder,
    onfocus: () => { if (onFocusInput) onFocusInput(true); },
    oninput: (e) => {
      autoResizeTextarea(e.target);
      const val = e.target.value;
      appState.dictationDraft = val;
      if (typeof wantsStop === 'function' && sendBtn) {
        const stopNow = wantsStop();
        sendBtn.textContent = labelFor(stopNow);
        sendBtn.classList.toggle('stop', stopNow);
        sendBtn.classList.toggle('pri', !stopNow);
      }
      const shouldOpenSlash = val.startsWith('/') && !val.includes(' ');
      if (shouldOpenSlash !== appState.slashMenuOpen || (shouldOpenSlash && appState.slashQuery !== val)) {
        appState.slashMenuOpen = shouldOpenSlash;
        if (shouldOpenSlash) appState.composerMenuOpen = false;
        appState.slashQuery = val.toLowerCase();
        renderApp();
        const freshTa = document.querySelector('.composer-input');
        if (freshTa) {
          freshTa.focus();
          freshTa.setSelectionRange(val.length, val.length);
        }
      }
    },
    onkeydown: (e) => {
      if (e.key === 'Escape' && appState.slashMenuOpen) {
        e.preventDefault();
        appState.slashMenuOpen = false;
        renderApp();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const val = ta.value.trim();
        if (val) {
          ta.value = '';
          submitComposerPrompt(val, { sourceEl: ta });
        }
      }
    },
  });
  if (appState.dictationDraft) ta.value = appState.dictationDraft;

  const micBtn = h('button', {
    class: `composer-mic ${appState.dictating ? 'on' : ''}`.trim(),
    type: 'button',
    title: appState.dictating ? 'Stop dictation (draft stays in box)' : 'Dictate into text box (voice-to-text only, never fires commands)',
    'aria-label': appState.dictating ? 'Stop dictation' : 'Dictate into text box',
    'data-composer-mic': 'true',
    onclick: (e) => toggleDictation(e.currentTarget),
  },
    h('span', { class: 'composer-mic-ico', 'aria-hidden': 'true' }),
  );

  // The button follows what is typed right now: with text in the box a busy run is
  // steered (or queued), with an empty box the same button stops it.
  const wantsStop = () => isInterruptible && !(isBusy && Boolean(ta.value.trim()));
  const labelFor = (stop) => (stop
    ? '■ Stop'
    : (isBusy && appState.deliveryMode === 'queue' ? 'Queue' : (isBusy ? 'Steer' : sendLabel)));
  const showStop = wantsStop();

  const sendBtn = h('button', {
    class: `u-btn sm ${showStop ? 'stop' : 'pri'} composer-send`.trim(),
    type: 'button',
    'data-composer-send': 'true',
    text: labelFor(showStop),
    onclick: () => {
      if (wantsStop()) {
        bargeInStop();
        return;
      }
      const val = live ? ta.value.trim() : (ta.value.trim() || 'What needs my attention next?');
      if (live && (appState.attachments || []).some((a) => a.status === 'uploading')) {
        pushToast({ text: 'Wait for the upload to finish before sending.', kind: 'info', durationMs: 2600 });
        return;
      }
      if (!val && !(live && (appState.attachments || []).some((a) => a.status !== 'error' && a.serverId))) return;
      ta.value = '';
      submitComposerPrompt(val, { sourceEl: ta });
    },
  });

  const slashMenu = appState.slashMenuOpen
    ? h('div', { class: 'composer-slash-menu', role: 'menu', 'data-slash-menu': 'true' },
        listSlashCommands({ menu: menuMode }).filter((c) => !appState.slashQuery || c.cmd.startsWith(appState.slashQuery)).map((c) =>
          h('button', {
            class: 'composer-slash-item',
            type: 'button',
            role: 'menuitem',
            onclick: () => {
              appState.dictationDraft = '';
              appState.slashMenuOpen = false;
              appState.slashQuery = '';
              c.run();
            },
          },
            h('code', { text: c.cmd }),
            h('span', { class: 'slash-label', text: c.label }),
            h('span', { class: 'slash-desc', text: c.desc }),
          ),
        ),
      )
    : null;

  const metaStripItems = [];
  if (showScope && !compact) {
    metaStripItems.push(
      h('button', {
        class: `composer-scope-chip kind-${scope.kind}`,
        type: 'button',
        'data-scope-chip': scope.id,
        title: scope.canToggle ? 'Click to switch between context scope and Main chat' : 'Active conversation scope',
        onclick: () => { if (scope.canToggle) toggleScopeOverride(); },
      },
        h('span', { class: 'scope-dot', 'aria-hidden': 'true' }),
        h('span', { text: scope.label }),
      ),
    );
  }
  // The phone box marks Private and dictation on the box itself, so it skips these pills.
  if (appState.privateMode && !phone) {
    metaStripItems.push(
      h('span', { class: 'composer-meta-pill private', text: 'Local GPU only' }),
    );
  }
  if (appState.dictating && !phone) {
    metaStripItems.push(
      h('span', { class: 'composer-meta-pill dictating', text: 'Dictating into draft…' }),
    );
  } else if (appState.dictationCleaned && appState.dictationDraft && !phone) {
    metaStripItems.push(
      h('span', { class: 'composer-meta-pill cleaned', text: 'Cleaned draft · edit or Send' }),
    );
  }
  if (isBusy && !phone) {
    metaStripItems.push(
      h('div', { class: 'composer-delivery-toggle', 'data-delivery-toggle': 'true' },
        h('button', {
          class: appState.deliveryMode === 'steer' ? 'on' : '',
          type: 'button',
          text: 'Steer',
          onclick: () => { appState.deliveryMode = 'steer'; renderApp(); },
        }),
        h('button', {
          class: appState.deliveryMode === 'queue' ? 'on' : '',
          type: 'button',
          text: 'Queue',
          onclick: () => { appState.deliveryMode = 'queue'; renderApp(); },
        }),
      ),
    );
  }
  appState.attachments.forEach((att) => {
    const isErr = att.status === 'error';
    const isUploading = att.status === 'uploading';
    metaStripItems.push(
      h('span', {
        class: `composer-attach-chip ${isErr ? 'is-error' : ''} ${isUploading ? 'is-uploading' : ''}`.trim(),
        'data-attachment-chip': att.id,
        'data-attachment-status': att.status || 'ready',
      },
        att.kind === 'image' && !isErr
          ? h('button', {
              class: 'attach-thumb-btn',
              type: 'button',
              title: `Preview ${att.name}`,
              onclick: () => { appState.lightboxAttachment = att; renderApp(); },
            },
              h('img', { src: att.previewUrl || Beta.makeSamplePreviewDataUrl(att.name), alt: att.name }),
            )
          : null,
        h('span', { text: isErr ? `⚠ ${att.name} (${att.error})` : (isUploading ? `↑ ${att.name} ${att.progress}%` : `📎 ${att.name}`) }),
        isUploading ? h('span', { class: 'attach-prog-bar' }, h('i', { style: { width: `${att.progress}%` } })) : null,
        isErr
          ? h('button', {
              class: 'attach-retry-btn',
              type: 'button',
              text: 'Retry',
              onclick: () => (live ? live.retryAttachment(att) : Beta.retryFailedAttachment(getBetaCtx(), att)),
            })
          : null,
        h('button', {
          type: 'button',
          'aria-label': `Remove ${att.name}`,
          text: '×',
          onclick: () => removeAttachment(att.id),
        }),
      ),
    );
  });
  appState.queuedPrompts.forEach((q, idx) => {
    metaStripItems.push(
      h('span', { class: 'composer-attach-chip queued', 'data-queued-chip': q.id },
        h('span', { text: `Next #${idx + 1}: ${q.text.slice(0, 26)}${q.text.length > 26 ? '…' : ''}` }),
        h('button', {
          type: 'button',
          'aria-label': 'Cancel queued prompt',
          text: '×',
          onclick: () => { appState.queuedPrompts = appState.queuedPrompts.filter((x) => x.id !== q.id); renderApp(); },
        }),
      ),
    );
  });

  const auxGroup = menuMode ? h('div', { class: `composer-aux ${compact ? 'compact' : ''}`.trim() },
    h('button', {
      class: 'composer-aux-btn icon',
      type: 'button',
      'data-composer-attach': 'true',
      title: 'Attach a file or screenshot',
      'aria-label': 'Attach file',
      onclick: () => addSampleAttachment(),
    }, h('span', { class: 'composer-clip-ico', 'aria-hidden': 'true' })),

  ) : h('div', { class: `composer-aux ${compact ? 'compact' : ''}`.trim() },
    h('button', {
      class: 'composer-aux-btn',
      type: 'button',
      'data-composer-attach': 'true',
      title: 'Attach a file or screenshot',
      'aria-label': 'Attach file',
      onclick: () => addSampleAttachment(),
    }, h('span', { class: 'composer-aux-ico', text: '⊕' })),
    h('button', {
      class: `composer-aux-btn ${appState.privateMode ? 'on' : ''}`.trim(),
      type: 'button',
      'data-composer-private': 'true',
      title: appState.privateMode ? 'Private mode ON (local Strata GPU only)' : 'Private mode (keep on local GPU only)',
      'aria-pressed': appState.privateMode ? 'true' : 'false',
      onclick: (e) => togglePrivateMode(e.currentTarget),
    }, h('span', { class: 'composer-aux-dot', 'aria-hidden': 'true' }), compact ? null : h('span', { class: 'composer-aux-label', text: 'Private' })),
    h('button', {
      class: `composer-aux-btn ${appState.voiceMode === 'Muted' ? 'muted' : ''}`.trim(),
      type: 'button',
      'data-composer-route': 'true',
      title: `Voice output: ${appState.voiceMode} — click to cycle Headphones / Speakers / Muted (M)`,
      'aria-label': `Voice output ${appState.voiceMode}`,
      onclick: (e) => cycleVoiceRoute(e.currentTarget),
    },
      h('span', { class: 'composer-aux-ico', text: appState.voiceMode === 'Muted' ? '⊘' : '◉' }),
      compact ? null : h('span', { class: 'composer-aux-label', text: appState.voiceMode }),
    ),
  );

  const optionsButton = menuMode ? h('button', {
      class: `composer-aux-btn icon composer-menu-btn ${appState.composerMenuOpen ? 'open' : ''} ${composerMenuHasNonDefault() ? 'flagged' : ''}`.trim(),
      type: 'button',
      'data-composer-menu': 'true',
      'aria-haspopup': 'menu',
      'aria-expanded': appState.composerMenuOpen ? 'true' : 'false',
      'aria-label': 'Chat options and commands',
      title: `Options and commands — ${composerMenuSummary()}`,
      onclick: () => {
        appState.composerMenuOpen = !appState.composerMenuOpen;
        appState.slashMenuOpen = false;
        renderApp();
      },
    },
      h('span', { class: 'composer-dots-ico', 'aria-hidden': 'true' }),
      composerMenuHasNonDefault() ? h('span', { class: 'composer-menu-flag', 'aria-hidden': 'true' }) : null,
    ) : null;

  const handleFilesDropOrPaste = (files) => {
    if (!files || !files.length) return;
    if (live) { live.uploadFiles(files); return; }
    Array.from(files).slice(0, 4).forEach((file) => {
      const isImg = (file.type || '').startsWith('image/');
      const tooBig = file.size > 25 * 1024 * 1024;
      const previewUrl = isImg ? URL.createObjectURL(file) : null;
      Beta.queueAttachmentWithProgress(getBetaCtx(), {
        name: file.name || 'pasted-image.png',
        kind: isImg ? 'image' : 'doc',
        size: `${Math.max(1, Math.round(file.size / 1024))} KB`,
        previewUrl,
        simulateError: tooBig,
      });
    });
  };

  ta.addEventListener('paste', (e) => {
    const items = live ? clipboardFiles(e.clipboardData) : e.clipboardData?.files;
    if (items && items.length) {
      e.preventDefault();
      handleFilesDropOrPaste(items);
    }
  });

  if (phone) {
    return Phone.buildPhoneComposer(getBetaCtx(), {
      ta,
      micBtn,
      slashMenu,
      chips: metaStripItems,
      running: isInterruptible,
      sendWord: isBusy ? (appState.deliveryMode === 'queue' ? 'Queue' : 'Steer') : null,
      autoResize: autoResizeTextarea,
      onStop: () => bargeInStop(),
      onSend: () => {
        const val = live ? ta.value.trim() : (ta.value.trim() || 'What needs my attention next?');
        if (live && (appState.attachments || []).some((a) => a.status === 'uploading')) {
          pushToast({ text: 'Wait for the upload to finish before sending.', kind: 'info', durationMs: 2600 });
          return;
        }
        if (!val && !(live && (appState.attachments || []).some((a) => a.status !== 'error' && a.serverId))) return;
        ta.value = '';
        submitComposerPrompt(val, { sourceEl: ta });
      },
    });
  }

  return h('div', {
    class: `composer-shell ${compact ? 'compact' : ''} ${appState.chatDragOver ? 'drag-over' : ''}`.trim(),
    'data-composer-shell': 'true',
    ondragover: (e) => {
      e.preventDefault();
      if (!appState.chatDragOver) {
        appState.chatDragOver = true;
        e.currentTarget.classList.add('drag-over');
      }
    },
    ondragleave: (e) => {
      if (e.currentTarget.contains(e.relatedTarget)) return;
      appState.chatDragOver = false;
      e.currentTarget.classList.remove('drag-over');
    },
    ondrop: (e) => {
      e.preventDefault();
      appState.chatDragOver = false;
      e.currentTarget.classList.remove('drag-over');
      if (e.dataTransfer?.files?.length) handleFilesDropOrPaste(e.dataTransfer.files);
      else if (!live) addSampleAttachment();
    },
  },
    h('div', { class: 'composer-drop-hint', 'aria-hidden': 'true', text: 'Drop images, logs, or docs to attach' }),
    slashMenu,
    menuMode && appState.composerMenuOpen ? buildComposerMenu() : null,
    metaStripItems.length ? h('div', { class: 'composer-meta-strip' }, metaStripItems) : null,
    h('div', { class: `composer-field ${appState.dictating ? 'dictating' : ''} ${appState.privateMode ? 'private' : ''}`.trim(), 'data-composer-field': 'true' },
      optionsButton,
      h('div', { class: 'composer-input-wrap' },
        ta,
        micBtn,
      ),
      leadingAction,
      auxGroup,
      (appState.dictating || appState.dictationDraft)
        ? h('button', {
            class: 'composer-polish',
            type: 'button',
            'data-composer-polish': 'true',
            title: 'Polish grammar on local Strata GPU',
            onclick: (e) => polishDraft(e.currentTarget),
          }, h('span', { text: '✦ Polish' }))
        : null,
      sendBtn,
    ),
  );
}

function buildAmbientWhisperDock({ isSubPage = false, presenceMode = getPresenceMode(), inRoom = false } = {}) {
  const pending = appState.needs.filter((n) => !n.done);
  const isVoiceMode = isNeonOffscreen(presenceMode);
  const quickChips = appState.page === 'home'
    ? [
        pending.length > 0
          ? { label: `Approve ${pending[0].id === 'n1' ? 'APK 1.0.2' : pending[0].categoryLabel}`, reaction: 'approve', run: (el) => approveNeedItem(pending[0], el) }
          : { label: 'Projects', reaction: 'work', run: () => setPage('projects') },
        { label: 'Chat', reaction: 'poke', run: () => setPage('chat') },
        { label: 'Workbench', reaction: 'inspect', run: () => { appState.activeWorkbench = 'previews'; setPage('workbench'); } },
      ]
    : appState.page === 'projects'
      ? [
          { label: 'Check next step', reaction: 'approve', run: () => {
            const cur = appState.projects.find((p) => p.id === appState.activeProject) || appState.projects[0];
            if (!cur) return;
            const idx = (cur.steps || []).findIndex((s) => !s.done);
            const next = idx >= 0 ? cur.steps[idx] : null;
            if (next) {
              if (live) {
                live.projects.togglePlanStep(cur.id, next, idx);
                return;
              }
              next.done = true;
              const msg = `Checked off "${next.text}" on ${cur.name}.`;
              appState.ambientWhisperReply = msg;
              setPersonaLine(msg);
              pushToast({
                text: `Completed step on ${cur.name}`,
                detail: next.text,
                kind: 'run',
                durationMs: 5000,
                undo: () => { next.done = false; renderApp(); },
              });
            } else {
              pushToast({ text: `All steps on ${cur.name} are already done.`, kind: 'info', durationMs: 3000 });
            }
          } },
          { label: 'Terminal', reaction: 'work', run: () => { appState.activeWorkbench = 'terminal'; setPage('workbench'); } },
        ]
      : appState.page === 'workbench'
        ? [
            { label: 'Previews', reaction: 'inspect', run: () => { appState.activeWorkbench = 'previews'; renderApp(); } },
            { label: 'GenOffice', reaction: 'inspect', run: () => { appState.activeWorkbench = 'genoffice'; renderApp(); } },
            { label: 'Terminal', reaction: 'work', run: () => { appState.activeWorkbench = 'terminal'; renderApp(); } },
          ]
        : [
            { label: 'Shortcuts (?)', reaction: 'inspect', run: () => openShortcutSheet() },
            { label: 'Home', reaction: 'present', run: () => setPage('home') },
          ];

  const pageLabel = PAGES.find((p) => p.id === appState.page)?.label || 'this view';
  return h('div', {
    class: `ambient-whisper-dock ${isSubPage ? 'sub' : ''} ${inRoom ? 'in-room' : ''} ${isVoiceMode ? 'is-voice' : 'is-avatar'}`.trim(),
  },
    h('div', {
      class: `ambient-whisper-pill ${isVoiceMode ? 'voice-mode' : 'room-mode'}`.trim(),
      'data-world-surface': 'whisper-pill',
      'data-world-radius': '24',
    },
      composerMenuMode() ? null : buildNeonToggle(),
      buildComposerField({
        placeholder: isVoiceMode
          ? 'Ask Neon or type /…'
          : (appState.page === 'home' ? 'Ask Neon…' : `Ask about ${pageLabel}…`),
        sendLabel: isVoiceMode ? 'Send' : 'Ask',
        compact: inRoom,
        showScope: !inRoom,
      }),
      h('div', { class: 'ambient-whisper-chips' },
        quickChips.map((chip) =>
          h('button', {
            class: 'u-chip sm',
            type: 'button',
            text: chip.label,
            onclick: (e) => {
              if (!isVoiceMode) reactTo(e.currentTarget, chip.reaction);
              chip.run(e.currentTarget);
            },
          }),
        ),
      ),
    ),
    appState.ambientWhisperReply
      ? h('div', { class: 'ambient-whisper-note visible neon-persona-text' },
          h('span', { text: appState.ambientWhisperReply }),
          isSubPage
            ? h('button', {
                class: 'msg-action-btn',
                type: 'button',
                style: { marginLeft: '8px' },
                'data-open-reply-drawer': 'true',
                text: appState.replyDrawerOpen ? 'Hide drawer' : 'Reply drawer ↗',
                onclick: () => { appState.replyDrawerOpen = !appState.replyDrawerOpen; renderApp(); },
              })
            : null,
        )
      : null,
  );
}

function buildCompactThreadStrip() {
  const visible = Beta.getFilteredThreads(appState);
  const filters = ['all', 'unread', 'pinned', 'archived'];
  return h('div', { class: 'ambient-thread-strip-wrap' },
    h('div', { class: 'ambient-thread-strip', role: 'tablist', 'aria-label': 'Chat threads' },
      h('div', { class: 'ambient-thread-pills' },
        visible.map((th) => {
          const isActive = appState.activeThread === th.id;
          return h('button', {
            class: `ambient-thread-pill ${isActive ? 'on' : ''}`.trim(),
            type: 'button',
            role: 'tab',
            'aria-selected': isActive ? 'true' : 'false',
            'data-thread-pill': th.id,
            onclick: (e) => {
              Beta.selectThread(getBetaCtx(), th);
              reactTo(e.currentTarget, 'inspect', `Switched to "${th.title}".`);
            },
          },
            h('span', { class: `u-dot ${th.kind === 'need' ? 'need' : 'run'}` }),
            th.pinned ? h('span', { text: '📌' }) : null,
            h('span', { text: th.title }),
            th.unread > 0 ? h('span', { class: 'thread-unread-badge', text: String(th.unread) }) : null,
          );
        }),
      ),
      h('button', {
        class: 'card-action-btn ambient-thread-manage',
        type: 'button',
        title: 'Filter / manage threads',
        'data-thread-manage-btn': 'true',
        text: appState.threadFilter === 'all' ? '⚙' : appState.threadFilter,
        onclick: () => {
          appState.threadManageOpen = !appState.threadManageOpen;
          renderApp();
        },
      }),
      h('button', {
        class: 'card-action-btn ambient-thread-new',
        type: 'button',
        title: 'Start a fresh thread',
        text: '+ New',
        onclick: () => startFreshThread(),
      }),
    ),
    appState.threadManageOpen
      ? h('div', { class: 'thread-manage-popover', 'data-thread-manage-popover': 'true' },
          Beta.buildThreadHygieneList(getBetaCtx(), {
            compact: true,
            onSelect: () => { appState.threadManageOpen = false; renderApp(); },
          }),
        )
      : null,
  );
}

function buildLivingRoomPanel({ includeDock = false, compact = false } = {}) {
  const info = STATE_INFO[appState.neonState] || STATE_INFO.idle;
  const line = appState.personaLine || info.line;
  const hintEl = h('div', { class: 'ambient-sanctuary-hint', 'aria-hidden': 'true' });

  const updateHoverHint = (e) => {
    const hit = stage.pickSanctuaryTarget(e.clientX, e.clientY);
    const zone = hit?.zone && SANCTUARY_ZONES[hit.zone] ? hit.zone : null;
    const spacer = e.currentTarget;
    if (zone) {
      spacer.style.cursor = 'pointer';
      const label = SANCTUARY_ZONES[zone].label;
      let actionHint = label;
      if (perchState.key === zone && zone === 'room:bench') {
        actionHint = `${label} · Click to cycle hard-light prop`;
      } else if (perchState.key === zone && zone === 'room:center') {
        actionHint = `${label} · Click to toggle audio halo`;
      } else {
        actionHint = `Move to ${label}`;
      }
      hintEl.textContent = actionHint;
      hintEl.classList.add('visible');
    } else {
      spacer.style.cursor = 'default';
      hintEl.classList.remove('visible');
    }
  };

  const spacerEl = h('div', {
    class: 'ambient-room-spacer',
    'data-sanctuary-click-layer': 'true',
    onpointermove: updateHoverHint,
    onpointerleave: (e) => {
      e.currentTarget.style.cursor = 'default';
      hintEl.classList.remove('visible');
    },
    onclick: (e) => {
      const hit = stage.pickSanctuaryTarget(e.clientX, e.clientY);
      if (hit?.zone && SANCTUARY_ZONES[hit.zone]) {
        goToSanctuarySpot(hit.zone, { cycleIfHere: true });
      }
    },
  });

  return h('div', {
    class: `ambient-living-room ${compact ? 'compact' : ''}`.trim(),
    'data-neon-room': 'true',
  },
    h('div', { class: 'ambient-sanctuary-bezel', 'aria-hidden': 'true' }),
    h('div', { class: 'ambient-room-header' },
      h('div', { class: 'ambient-sanctuary-tag' },
        h('span', { class: `u-dot ${appState.neonState === 'needs-you' ? 'need' : 'run'}` }),
        h('span', { text: 'Tech Sanctuary' }),
      ),
      h('div', { class: 'ambient-room-caption' },
        h('span', { class: 'ambient-room-caption-text neon-persona-text', text: line }),
      ),
    ),
    spacerEl,
    hintEl,
    includeDock ? buildAmbientWhisperDock({ isSubPage: false, presenceMode: 'avatar', inRoom: true }) : null,
  );
}

// The title and status line of the Projects, Workbench and Settings pages. The sandbox shows them as a row under the
// banner with sample text; live mode puts them in the banner itself, with the real project counts.
function subPageMeta(page) {
  if (!live) {
    return {
      projects: { title: 'Projects', sub: '1 building · 1 waiting on your tap · live plans synced' },
      workbench: { title: 'Workbench', sub: 'Previews, Mockups, Dev Environments, GenOffice (Writing & Grading), Finance & Host Terminals' },
      settings: { title: 'Settings', sub: 'All 7 workspace settings tabs · unified across desktop and mobile' },
    }[page] || { title: 'Neon', sub: '' };
  }
  if (page === 'projects') {
    const list = appState.projects || [];
    const building = list.filter((p) => p.status === 'building').length;
    const needs = list.filter((p) => p.status === 'needs').length;
    const parts = [];
    if (building) parts.push(`${building} building`);
    if (needs) parts.push(`${needs} waiting on your tap`);
    const sub = !appState.projectsLoaded ? 'Loading…' : (parts.join(' · ') || (list.length ? 'All quiet' : 'No projects yet'));
    return { title: 'Projects', sub };
  }
  if (page === 'workbench') return { title: 'Workbench', sub: 'Previews, mockups, terminals' };
  if (page === 'settings') return { title: 'Settings', sub: 'Engines, devices, memory, tokens' };
  return { title: 'Neon', sub: '' };
}

function renderAmbientDesktop() {
  const isHome = appState.page === 'home';
  const isChat = appState.page === 'chat';
  const presenceMode = getPresenceMode();
  const isAvatarMode = presenceMode === 'avatar';
  const pendingCount = appState.needs.filter((n) => !n.done).length;
  const info = STATE_INFO[appState.neonState] || STATE_INFO.idle;
  const worldPortal = makeStageHost({ framing: 'full' });
  const worldLayer = h('div', {
    class: `ambient-world-layer ${isAvatarMode ? 'presence-avatar' : 'presence-voice'}`.trim(),
    'data-neon-habitat': 'true',
  }, worldPortal.host);

  // Live mode: the page title and its status line sit in the banner instead of a row of their own under it.
  const titleInBanner = Boolean(live) && !isHome && !isChat;
  const bannerMeta = titleInBanner ? subPageMeta(appState.page) : null;
  const bannerPage = bannerMeta
    ? h('div', { class: 'ambient-bar-page', 'data-banner-page': appState.page, title: `${bannerMeta.title}${bannerMeta.sub ? ` · ${bannerMeta.sub}` : ''}` },
        h('strong', { class: 'ambient-bar-page-title', text: bannerMeta.title }),
        bannerMeta.sub ? h('span', { class: 'ambient-bar-page-sub', text: bannerMeta.sub }) : null,
      )
    : null;

  // Live mode runs the indicator inside the banner as a chip; the sandbox keeps its strip under the banner.
  const runChip = live ? Beta.buildRunChip(getBetaCtx()) : null;

  // Unified 3-part frosted floating navigation & command bar (clear wayfinding + presence toggle)
  const cmdBar = h('header', { class: 'ambient-cmd-bar' },
    h('div', { class: 'ambient-bar-left' },
      h('div', { class: 'ambient-brand-mark' },
        h('div', { class: 'orbital-logo', text: 'N' }),
        h('span', { text: 'Neon' }),
      ),
      h('button', {
        class: 'ambient-cmd-input',
        type: 'button',
        'aria-label': 'Search or ask',
        onclick: () => openCommandPalette(),
      },
        h('span', { text: 'Search or ask…' }),
        h('kbd', { text: getShortcutLabel() }),
      ),
      bannerPage,
      runChip,
    ),
    h('nav', { class: 'ambient-nav-pills', 'aria-label': 'Ambient navigation' },
      PAGES.map((p) => {
        const unreadTotal = Beta.getUnreadThreadTotal(appState);
        const badge = p.id === 'home'
          ? (pendingCount > 0 ? { text: String(pendingCount), need: true } : null)
          : (p.id === 'chat'
              ? (unreadTotal > 0 ? { text: String(unreadTotal), need: false } : null)
              : (p.badge ? { text: p.badge, need: false } : null));
        const activeNavPage = appState.pendingPage || appState.page;
        return h('button', {
          class: `ambient-nav-tab ${activeNavPage === p.id ? 'on' : ''}`,
          type: 'button',
          'data-nav-page': p.id,
          onclick: () => setPage(p.id),
        },
          h('span', { class: 'ico', text: p.ico }),
          h('span', { text: p.label }),
          badge ? h('span', { class: `ambient-nav-badge ${badge.need ? 'need' : ''}`.trim(), text: badge.text }) : null,
        );
      }),
    ),
    h('div', { class: 'ambient-bar-right' },
      buildVoiceControlBtn({ mobile: false }),
      buildStatusPill(),
      Beta.buildAccountIdentityChip(getBetaCtx(), { mobile: false }),
    ),
  );

  const voiceControlBar = buildVoiceControlBar({ mobile: false });
  // A chip in the banner already says what the run is doing: a second strip row under it would only repeat it.
  const liveRunBar = runChip ? null : Beta.buildLiveRunBar(getBetaCtx(), { mobile: false });
  const degradedBar = buildDegradedNoticeBar();

  const homeCustomizeBtn = h('button', {
    class: `home-customize-btn ${appState.homeCustomizeOpen ? 'on' : ''}`.trim(),
    type: 'button',
    'data-home-customize-btn': 'true',
    text: appState.homeCustomizeOpen ? 'Done' : '⚙ Cards',
    onclick: () => { appState.homeCustomizeOpen = !appState.homeCustomizeOpen; renderApp(); },
  });

  const splitStyle = { '--ambient-left-pct': `${appState.desktopSplitPct || 36.5}%` };
  let body;
  if (isHome && !appState.expandedCard) {
    if (isAvatarMode) {
      // Avatar-Present Home: resizable left single-column card stack + draggable divider + right Tech Sanctuary
      body = h('div', { class: 'ambient-home-world presence-avatar' },
        h('div', { class: 'ambient-room-split home-split', style: splitStyle },
          h('div', { class: 'ambient-left-deck' },
            h('div', { class: 'ambient-home-head' },
              h('div', { class: 'ambient-home-head-left' },
                h('h1', { text: getGreeting() }),
                h('p', { text: live?.home ? live.home.summary(pendingCount) : `${pendingCount === 0 ? 'All clear' : `${pendingCount} need you`} · 1 building · Lab calm` }),
              ),
              homeCustomizeBtn,
            ),
            buildHomeCustomizePopover(),
            Beta.buildFirstRunOnboarding(getBetaCtx(), { mobile: false }),
            buildVoiceCatchupBar(),
            Beta.buildCompactCardsDeck(getBetaCtx(), buildEnabledHomeCards()),
          ),
          Beta.buildDraggableSplitDivider(getBetaCtx()),
          buildLivingRoomPanel({ includeDock: true, compact: false }),
        ),
      );
    } else {
      // Full-width Home (Neon hidden): 100% full-bleed bento cards + live whisper dock
      body = h('div', { class: 'ambient-home-world presence-voice' },
        h('div', { class: 'ambient-home-head' },
          h('div', { class: 'ambient-home-head-left' },
            h('h1', { text: getGreeting() }),
            h('p', { text: live?.home ? live.home.summary(pendingCount) : `${pendingCount === 0 ? 'All clear' : `${pendingCount} items need you`} · 1 project building · Lab calm` }),
          ),
          homeCustomizeBtn,
        ),
        buildHomeCustomizePopover(),
        Beta.buildFirstRunOnboarding(getBetaCtx(), { mobile: false }),
        buildVoiceCatchupBar(),
        Beta.buildBentoCardsDeck(getBetaCtx(), buildEnabledHomeCards()),
        buildAmbientWhisperDock({ isSubPage: false, presenceMode: 'voice' }),
      );
    }
  } else if (isHome && appState.expandedCard) {
    const cardMap = {
      needs: buildNeedsCard,
      done: buildDoneCard,
      today: buildTodayCard,
      inflight: buildInFlightCard,
      goals: buildGoalsCard,
      money: buildMoneyCard,
      lab: buildLabCard,
    };
    const focusedBuilder = cardMap[appState.expandedCard];
    const focusContent = h('div', { class: 'ambient-focus-stage' }, focusedBuilder ? focusedBuilder() : buildNeedsCard());
    body = h('div', { class: `ambient-sub-world ${isAvatarMode ? 'presence-avatar' : 'presence-voice'}` },
      h('div', { class: 'ambient-sub-head' },
        h('div', { class: 'ambient-sub-title' },
          h('h2', { text: 'Focused card' }),
          h('p', { text: 'Press Esc or ✕ to return to your ambient room.' }),
        ),
      ),
      isAvatarMode
        ? h('div', { class: 'ambient-room-split work-summon', style: splitStyle },
            focusContent,
            Beta.buildDraggableSplitDivider(getBetaCtx()),
            buildLivingRoomPanel({ includeDock: false, compact: true }),
          )
        : focusContent,
      buildAmbientWhisperDock({ isSubPage: true, presenceMode }),
    );
  } else if (isChat) {
    if (isAvatarMode) {
      // Avatar-Present Chat (default): resizable chat on the left + draggable divider + Neon's room on the right
      body = h('div', { class: 'ambient-chat-world presence-avatar' },
        h('div', { class: 'ambient-room-split chat-split', style: splitStyle },
          h('div', { class: 'ambient-left-deck chat-deck' },
            buildCompactThreadStrip(),
            h('div', { class: 'ambient-chat-card-host' }, buildChatPage({ singleColumn: true })),
          ),
          Beta.buildDraggableSplitDivider(getBetaCtx()),
          buildLivingRoomPanel({ includeDock: false, compact: false }),
        ),
      );
    } else {
      // Neon-hidden Chat: 100% full-bleed 2-column Threads + Conversation + Live Voice bar
      body = h('div', { class: 'ambient-sub-world presence-voice' },
        h('div', { class: 'ambient-sub-head' },
          h('div', { class: 'ambient-sub-title' },
            h('h2', { text: 'Chat' }),
            h('p', { text: 'Full-width Threads + Conversation · Neon hidden, still listening' }),
          ),
        ),
        // No whisper dock here: the conversation's own composer is the message bar.
        h('div', { class: 'ambient-sub-cards' }, buildChatPage()),
      );
    }
  } else {
    const subMeta = subPageMeta(appState.page);

    const pageView = appState.page === 'projects' ? buildProjectsPage()
      : appState.page === 'settings' ? buildSettingsPage()
      : buildWorkbenchPage();

    body = h('div', { class: `ambient-sub-world ${isAvatarMode ? 'presence-avatar' : 'presence-voice'}` },
      titleInBanner ? null : h('div', { class: 'ambient-sub-head' },
        h('div', { class: 'ambient-sub-title' },
          h('h2', { text: subMeta.title }),
          h('p', { text: subMeta.sub }),
        ),
      ),
      isAvatarMode
        ? h('div', { class: 'ambient-room-split work-summon', style: splitStyle },
            h('div', { class: 'ambient-sub-cards' }, pageView),
            Beta.buildDraggableSplitDivider(getBetaCtx()),
            buildLivingRoomPanel({ includeDock: false, compact: true }),
          )
        : h('div', { class: 'ambient-sub-cards' }, pageView),
      // The live Projects page has its own chat card with a message box, so the bottom dock would be a second one.
      projectsHasChatCard() ? null : buildAmbientWhisperDock({ isSubPage: true, presenceMode }),
    );
  }

  const isOffscreen = isNeonOffscreen(presenceMode);
  const edgeAura = buildPortalEdgeAura({ mobile: false, active: isOffscreen });
  const root = h('div', {
    class: `layout-ambient world-active presence-${presenceMode} ${isOffscreen ? 'is-offscreen' : ''}`.trim(),
    'data-presence-mode': presenceMode,
    'data-portal-status': appState.portalStatus,
    'data-offscreen': isOffscreen ? 'true' : 'false',
  }, cmdBar, voiceControlBar, liveRunBar, degradedBar, body, worldLayer, edgeAura);
  return {
    root,
    mountInfo: {
      box: worldLayer,
      host: worldPortal.host,
      framing: 'full',
      worldMode: true,
      worldProvider: createDesktopAmbientWorldProvider(root),
    },
  };
}

// ============================================================================
// SPACIOUS MOBILE DIRECTOR ARCHITECTURE (Neon directing every screen)
// ============================================================================

function makeStageHost({ framing = 'directorHero' } = {}) {
  const info = STATE_INFO[appState.neonState] || STATE_INFO.idle;
  const host = h('div', { class: 'neon-stage-host', 'data-framing': framing });
  // Build the overlays in the state syncHabitatOverlays() would give them. Created visible,
  // the 2D sprite showed for a moment on every re-render even with the 3D model ready.
  const loading = appState.model !== '2d' && appState.loadPhase === 'loading';
  const fallback = h('div', { class: `neon-2d-fallback${showFlatNeon() ? '' : ' hidden'}` },
    h('div', { class: 'neon-2d-sprite', style: { backgroundImage: `url(/neon/${info.sprite}.png)` } }),
  );
  const loadBar = h('div', { class: 'neon-load-bar', style: { display: loading ? 'block' : 'none' } },
    h('i', { style: { width: `${Math.round((appState.loadProgress || 0) * 100)}%` } }));
  host.append(fallback, loadBar);
  return { host, framing };
}

// Context-aware director cue: Neon actively guides and offers a 1-tap move on every screen
function getMobileDirectorCue() {
  const pending = appState.needs.filter((n) => !n.done);
  const currentProj = appState.projects.find((p) => p.id === appState.activeProject) || appState.projects[0];

  if (appState.page === 'home') {
    if (live?.home) return live.home.cue(appState.mobileHomeTab);
    if (appState.mobileHomeTab === 'now') {
      if (pending.length > 0) {
        const idx = appState.mobileNeedIdx % pending.length;
        const item = pending[idx];
        return {
          text: pending.length === 1
            ? `One item waiting on you: ${item.title}.`
            : `${pending.length} items waiting — starting with ${item.title}.`,
          actionLabel: 'Approve',
          onAction: () => {
            item.done = true;
            const rem = appState.needs.filter((n) => !n.done).length;
            appState.neonState = rem === 0 ? 'idle' : 'needs-you';
            stage.setState(appState.neonState);
            stage.directTo(0, 0.25, 'approve');
            if (rem === 0) appState.mobileHomeTab = 'inflight';
            renderApp();
          },
        };
      }
      return {
        text: 'Everything waiting on you is clear. Want to check what is building?',
        actionLabel: 'Show In flight',
        onAction: () => {
          appState.mobileHomeTab = 'inflight';
          stage.directTo(0, 0.28, 'present');
          renderApp();
        },
      };
    }
    if (appState.mobileHomeTab === 'today') {
      return {
        text: 'Three items on today’s slate. Home Assistant + Eufy check is up at 3:00 PM.',
        actionLabel: 'Open Projects',
        onAction: () => setPage('projects'),
      };
    }
    if (appState.mobileHomeTab === 'inflight') {
      return {
        text: 'UI Preview is active and Kyutai STT is holding 257 ms on the GPU node.',
        actionLabel: 'View plan',
        onAction: () => {
          appState.activeProject = 'neon';
          setPage('projects');
        },
      };
    }
    return {
      text: 'Host is at 24% CPU and GPU node VRAM is at 54%. Plenty of headroom.',
      actionLabel: 'Back to Now',
      onAction: () => {
        appState.mobileHomeTab = 'now';
        stage.directTo(0, 0.22, 'present');
        renderApp();
      },
    };
  }

  if (appState.page === 'chat') {
    if (live) return { text: appState.personaLine || STATE_INFO.idle.line };
    return {
      text: 'I am right here — tap a suggested move or tell me what you want steered.',
      actionLabel: 'Check lab',
      onAction: () => {
        appState.messages.push({ role: 'me', text: 'Quick lab check' });
        appState.messages.push({ role: 'neon', meta: 'Spoken head · live', text: 'Host 24% CPU, GPU node 54% VRAM, Kyutai STT healthy at 257 ms.' });
        appState.neonState = 'speaking';
        stage.setState('speaking');
        stage.directTo(0, 0.3, 'approve');
        renderApp();
      },
    };
  }

  if (appState.page === 'projects') {
    if (!currentProj) {
      return {
        text: 'No projects added yet. Tap + New to register a project repo.',
        actionLabel: '+ New',
        onAction: () => {
          appState.newProjectOpen = true;
          renderApp();
        },
      };
    }
    const nextIdx = (currentProj.steps || []).findIndex((s) => !s.done);
    const nextStep = nextIdx >= 0 ? currentProj.steps[nextIdx] : null;
    if (nextStep) {
      return {
        text: `${currentProj.name}: next up is "${nextStep.text}".`,
        actionLabel: 'Mark done',
        onAction: () => {
          if (live) {
            live.projects.togglePlanStep(currentProj.id, nextStep, nextIdx);
            stage.directTo(0, 0.3, 'approve');
            return;
          }
          nextStep.done = true;
          appState.neonState = 'working';
          stage.setState('working');
          stage.directTo(0, 0.3, 'approve');
          renderApp();
        },
      };
    }
    return {
      text: currentProj.plan
        ? `Every step on ${currentProj.name} is checked off. Want to jump to another project?`
        : `${currentProj.name} has no active plan yet.`,
      actionLabel: 'Switch project',
      onAction: () => {
        appState.mobileProjectPickerOpen = true;
        stage.directTo(0, 0.2, 'present');
        renderApp();
      },
    };
  }

  if (appState.page === 'workbench' && live?.workbench) {
    return {
      text: 'These tools run on this Neon. The terminal is a real shell, so anything you type there runs.',
      actionLabel: appState.activeWorkbench === 'terminal' ? 'Open Dev Env' : 'Open terminal',
      onAction: () => {
        appState.activeWorkbench = appState.activeWorkbench === 'terminal' ? 'dev-env' : 'terminal';
        stage.directTo(0, 0.3, 'work');
        renderApp();
      },
    };
  }

  if (appState.page === 'workbench') {
    return {
      text: appState.mobileWorkbenchCheckNote || 'Keeping workbench chrome out of your way. Tap if you want me to run a quick host check.',
      actionLabel: 'Run check',
      onAction: () => {
        appState.activeWorkbench = 'terminal';
        appState.mobileWorkbenchCheckNote = 'Checked: neon1.service active on port 8900, Nextcloud mount synced.';
        appState.neonState = 'working';
        stage.setState('working');
        stage.directTo(0, 0.3, 'work');
        renderApp();
      },
    };
  }

  // Settings
  return {
    text: 'One theme across every page. Tap to compare the v72 Thinking rig against Mixamo65 Actions.',
    actionLabel: appState.model === 'mixamo65' ? 'Use v72' : 'Try Mixamo65',
    onAction: () => {
      const next = appState.model === 'ambientPortal' ? 'mixamo65' : 'ambientPortal';
      setModel(next, true);
      stage.directTo(0, 0.15, 'poke');
    },
  };
}

// Spacious single-focus Mobile Home body (ONE spotlight card at a time, never 5 stacked cards!)
function buildMobileHomeBody({ compactTabs = false } = {}) {
  const pending = appState.needs.filter((n) => !n.done);
  const allTabs = [
    { id: 'now',      cardKey: 'needs',    label: 'Now',       badge: pending.length > 0 ? String(pending.length) : null },
    { id: 'today',    cardKey: 'today',    label: 'Today' },
    { id: 'inflight', cardKey: 'inflight', label: 'In flight' },
    { id: 'goals',    cardKey: 'goals',    label: 'Goals' },
    { id: 'money',    cardKey: 'money',    label: 'Money' },
    { id: 'done',     cardKey: 'done',     label: 'Shipped' },
    { id: 'lab',      cardKey: 'lab',      label: 'Lab' },
  ];
  const tabs = allTabs.filter((t) => appState.homeCards[t.cardKey] !== false);
  const safeTabs = tabs.length ? tabs : [allTabs[0]];
  if (!safeTabs.some((t) => t.id === appState.mobileHomeTab)) {
    appState.mobileHomeTab = safeTabs[0].id;
  }

  const segRow = h('div', { class: 'mob-home-tabs-bar' },
    h('div', { class: 'mob-seg-pills scrollable', role: 'tablist', 'aria-label': 'Home focus' },
      safeTabs.map((t) =>
        h('button', {
          class: `mob-seg-btn ${appState.mobileHomeTab === t.id ? 'on' : ''}`,
          type: 'button',
          'data-mob-home-tab': t.id,
          onclick: () => {
            appState.mobileHomeTab = t.id;
            stage.directTo(0, 0.3, 'present');
            renderApp();
          },
        },
          h('span', { text: t.label }),
          t.badge ? h('span', { class: 'badge-num', text: t.badge }) : null,
        ),
      ),
    ),
    h('button', {
      class: `mob-home-cust-btn ${appState.mobileHomeCustomizeOpen ? 'on' : ''}`.trim(),
      type: 'button',
      'data-mob-home-customize': 'true',
      title: 'Customize Home cards',
      text: appState.mobileHomeCustomizeOpen ? 'Done' : '⚙',
      onclick: () => { appState.mobileHomeCustomizeOpen = !appState.mobileHomeCustomizeOpen; renderApp(); },
    }),
  );

  const custPanel = appState.mobileHomeCustomizeOpen
    ? h('div', { class: 'home-customize-popover mob', 'data-mob-customize-panel': 'true' },
        allTabs.map((t) =>
          h('label', { class: 'home-cust-item' },
            h('input', {
              type: 'checkbox',
              checked: appState.homeCards[t.cardKey] !== false ? 'checked' : null,
              onchange: (e) => {
                appState.homeCards[t.cardKey] = e.target.checked;
                renderApp();
              },
            }),
            h('span', { text: t.label }),
          ),
        ),
      )
    : null;

  let spotlight;
  if (live?.home && appState.mobileHomeTab !== 'now') {
    spotlight = live.home.buildSpot(getBetaCtx(), appState.mobileHomeTab);
  } else if (live?.home && !live.home.needsReady()) {
    spotlight = live.home.buildSpot(getBetaCtx(), 'now');
  } else if (appState.mobileHomeTab === 'now') {
    if (pending.length > 0) {
      const idx = appState.mobileNeedIdx % pending.length;
      const item = pending[idx];
      const mobInspectOpen = Boolean(appState.expandedRows[`mob-need:${item.id}`]);
      spotlight = h('section', { class: 'mob-spot-card' },
        h('div', { class: 'mob-spot-kicker' },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px' } },
            h('span', { class: 'u-dot need' }),
            h('span', { text: 'Needs your tap' }),
          ),
          h('span', { class: 'u-pill need', text: `${idx + 1} of ${pending.length}` }),
        ),
        h('h2', { class: 'mob-spot-title', text: item.title }),
        h('p', { class: 'mob-spot-sub', text: item.meta }),
        mobInspectOpen && item.inspectContent
          ? Beta.buildDiffOrCommandBlock(getBetaCtx(), {
              title: item.inspectTitle || 'Inspect',
              type: item.inspectType || 'command',
              content: item.inspectContent,
            })
          : null,
        h('div', { class: 'mob-spot-actions' },
          h('button', {
            class: 'u-btn need',
            type: 'button',
            'data-approve-need': item.id,
            text: item.category === 'watch' ? 'Retry' : 'Approve',
            onclick: (e) => {
              approveNeedItem(item, e.currentTarget);
            },
          }),
          h('button', {
            class: 'u-btn sm',
            type: 'button',
            'data-deny-need': item.id,
            text: 'Deny',
            onclick: (e) => Beta.denyNeedItem(getBetaCtx(), item, e.currentTarget),
          }),
          item.live ? null : h('button', {
            class: 'u-btn sm',
            type: 'button',
            'data-snooze-need': item.id,
            text: 'Snooze',
            onclick: (e) => Beta.snoozeNeedItem(getBetaCtx(), item, e.currentTarget),
          }),
          item.inspectContent
            ? h('button', {
                class: `u-btn sm ${mobInspectOpen ? 'pri' : ''}`.trim(),
                type: 'button',
                'data-inspect-need': item.id,
                text: mobInspectOpen ? 'Hide diff' : 'Inspect',
                onclick: () => { toggleRowExpanded(`mob-need:${item.id}`); renderApp(); },
              })
            : null,
          pending.length > 1
            ? h('button', {
                class: 'u-btn sm',
                type: 'button',
                text: 'Next ›',
                onclick: () => {
                  appState.mobileNeedIdx = (idx + 1) % pending.length;
                  stage.directTo(0.25, 0.28, 'inspect');
                  renderApp();
                },
              })
            : null,
        ),
      );
    } else if (live?.home) {
      spotlight = live.home.buildNowClear(getBetaCtx());
    } else {
      spotlight = h('section', { class: 'mob-spot-card' },
        h('div', { class: 'mob-spot-kicker' },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px' } },
            h('span', { class: 'u-dot run' }),
            h('span', { text: 'All clear' }),
          ),
          h('span', { class: 'u-pill run', text: 'Calm' }),
        ),
        h('h2', { class: 'mob-spot-title', text: 'Nothing waiting on your approval' }),
        h('p', { class: 'mob-spot-sub', text: 'Voice v4 Turbo and GenOffice shipped this week. Unified UI Preview is currently active.' }),
        h('div', { class: 'mob-spot-actions' },
          h('button', {
            class: 'u-btn pri',
            type: 'button',
            text: 'Open Projects',
            onclick: () => setPage('projects'),
          }),
          h('button', {
            class: 'u-btn',
            type: 'button',
            text: 'Reset demo items',
            onclick: () => {
              appState.needs.forEach((n) => { n.done = false; });
              appState.mobileNeedIdx = 0;
              appState.neonState = 'needs-you';
              stage.setState('needs-you');
              stage.directTo(0, 0.25, 'alert');
              renderApp();
            },
          }),
        ),
      );
    }
  } else if (appState.mobileHomeTab === 'today') {
    const items = [
      { id: 'mt1', t: '1:30 PM', title: 'Review Neon UI schemes', sub: 'Desktop · Tablet · Mobile preview', detail: 'Ambient Presence runs on a continuous world layer around the cards.' },
      { id: 'mt2', t: '3:00 PM', title: 'Home Assistant + Eufy check', sub: '182 entities online · HomeBase 3 armed', detail: 'All cameras online and HomeBase 3 armed home with zero alerts.' },
      { id: 'mt3', t: '5:30 PM', title: 'Evening lab check', sub: 'GPU node disk and local job queue', detail: 'GPU VRAM 54%, Strata MI50 on standby, local broker idle.' },
    ];
    spotlight = h('section', { class: 'mob-spot-card' },
      h('div', { class: 'mob-spot-kicker' },
        h('span', { text: 'Today’s slate' }),
        h('span', { class: 'u-pill plan', text: '3 items' }),
      ),
      h('div', { class: 'mob-list-clean' },
        items.map((it) => {
          const open = Boolean(appState.expandedRows[it.id]);
          return h('div', { class: `u-row-wrap ${open ? 'open' : ''}` },
            h('div', {
              class: 'mob-clean-row',
              onclick: () => {
                toggleRowExpanded(it.id);
                stage.directTo(0, 0.28, 'inspect');
                setPersonaLine(`${it.t}: ${it.title} — ${it.detail}`);
                renderApp();
              },
            },
              h('span', { class: 'u-pill', text: it.t }),
              h('div', { class: 'mob-clean-row-main' },
                h('div', { class: 'mob-clean-row-title', text: it.title }),
                h('div', { class: 'mob-clean-row-sub', text: it.sub }),
              ),
              h('span', { class: 'u-row-chev', text: open ? '▴' : '▾' }),
            ),
            open ? h('div', { class: 'u-row-expand' }, h('p', { text: it.detail })) : null,
          );
        }),
      ),
    );
  } else if (appState.mobileHomeTab === 'inflight') {
    const mobSttOpen = Boolean(appState.expandedRows['mob:stt']);
    spotlight = h('section', { class: 'mob-spot-card' },
      h('div', { class: 'mob-spot-kicker' },
        h('span', { text: 'In flight' }),
        h('span', { class: 'u-pill run', text: 'Active' }),
      ),
      h('div', { class: 'mob-list-clean' },
        h('div', {
          class: 'mob-clean-row',
          onclick: () => {
            appState.activeProject = 'neon';
            setPage('projects');
          },
        },
          h('div', { class: 'mob-clean-row-main' },
            h('div', { class: 'mob-clean-row-title', text: 'Neon · Unified UI Preview' }),
            h('div', { class: 'mob-clean-row-sub', text: 'Step 3 of 5 · Tap to open guided plan' }),
          ),
          h('span', { class: 'u-pill run', text: 'Building' }),
        ),
        h('div', { class: `u-row-wrap ${mobSttOpen ? 'open' : ''}` },
          h('div', {
            class: 'mob-clean-row',
            onclick: () => {
              toggleRowExpanded('mob:stt');
              stage.directTo(0, 0.28, 'inspect');
              setPersonaLine('Kyutai STT 1B streaming on GPU node at 257 ms.');
              renderApp();
            },
          },
            h('div', { class: 'mob-clean-row-main' },
              h('div', { class: 'mob-clean-row-title', text: 'Kyutai STT 1B · GPU node' }),
              h('div', { class: 'mob-clean-row-sub', text: appState.sttCheckNote || 'Streaming live · 257 ms end-of-speech' }),
            ),
            h('span', { class: 'u-pill accent', text: 'Healthy' }),
          ),
          mobSttOpen
            ? h('div', { class: 'u-row-expand' },
                h('p', { text: 'Streaming WebSocket healthy on GPU node (RTX CUDA).' }),
                h('button', {
                  class: 'u-btn sm pri',
                  type: 'button',
                  text: 'Ping STT',
                  onclick: () => {
                    const ms = 244 + Math.floor(Math.random() * 24);
                    appState.sttCheckNote = `Pinged just now · ${ms} ms end-of-speech`;
                    stage.directTo(0, 0.25, 'approve');
                    setPersonaLine(`Kyutai STT responded in ${ms} ms.`);
                    renderApp();
                  },
                }),
              )
            : null,
        ),
      ),
    );
  } else if (appState.mobileHomeTab === 'goals' || appState.mobileHomeTab === 'money' || appState.mobileHomeTab === 'done') {
    spotlight = Beta.buildMobileExtraHomeTab(getBetaCtx(), appState.mobileHomeTab);
  } else {
    const meters = [
      { name: 'Host CPU', val: '24%', pct: 24 },
      { name: 'GPU VRAM', val: '54%', pct: 54 },
      { name: 'Strata MI50', val: 'Standby', pct: 18 },
      { name: 'ElevenLabs', val: '62% left', pct: 62 },
    ];
    spotlight = h('section', { class: 'mob-spot-card' },
      h('div', { class: 'mob-spot-kicker' },
        h('span', { text: 'Home Lab' }),
        h('span', { class: 'u-pill run', text: 'All calm' }),
      ),
      h('div', { class: 'lab-meters' },
        meters.map((m) =>
          h('div', {
            class: 'meter-box',
            onclick: () => {
              stage.directTo(0, 0.3, 'inspect');
              setPersonaLine(`${m.name} is at ${m.val}. Plenty of headroom.`);
            },
          },
            h('div', { class: 'meter-top' }, h('span', { style: { color: 'var(--muted)' }, text: m.name }), h('b', { text: m.val })),
            h('div', { class: 'meter-track' }, h('i', { style: { width: `${m.pct}%` } })),
          ),
        ),
      ),
    );
  }

  return h('div', { class: 'mob-content' }, compactTabs ? null : segRow, custPanel, Beta.buildFirstRunOnboarding(getBetaCtx(), { mobile: true }), buildVoiceCatchupBar(), spotlight, compactTabs ? segRow : null);
}

// Spacious full-bleed Mobile Chat
function buildMobileChatBody({ onFocusInput = null } = {}) {
  const quickMoves = [
    { label: 'Sounds good', reply: 'Got it — keeping this direction.', reaction: 'approve', state: 'speaking' },
    { label: 'Check GPU node', reply: 'GPU node is at 54% VRAM with Kyutai STT running smoothly.', reaction: 'inspect', state: 'working' },
    { label: 'Walk me through Projects', reply: 'Pulling up Neon’s guided plan now.', reaction: 'work', action: () => setPage('projects') },
    { label: 'Try Mixamo65 rig', reply: 'Switching my 3D rig to Mixamo65 Actions right in place.', reaction: 'poke', action: () => setModel('mixamo65') },
  ];

  const feed = h('div', { class: 'mob-chat-feed' });
  Phone.fillPhoneChatFeed(getBetaCtx(), feed);

  const quickStrip = h('div', { class: 'mob-quick-strip' },
    quickMoves.map((qr) =>
      h('button', {
        class: 'u-chip',
        type: 'button',
        text: qr.label,
        onclick: () => {
          appState.messages.push({ id: nextMsgId(), role: 'me', text: qr.label });
          appState.messages.push({ id: nextMsgId(), role: 'neon', engine: 'Auto · Neon', meta: 'Guided move', text: qr.reply });
          if (qr.state) {
            appState.neonState = qr.state;
            syncRunTimerForState(qr.state, qr.label);
            stage.setState(qr.state);
          }
          stage.directTo(0, 0.25, qr.reaction);
          if (qr.action) qr.action();
          else renderApp();
        },
      }),
    ),
  );

  const isOffscreen = isNeonOffscreen();
  const composer = h('div', {
    class: `mob-composer unified pk ${isOffscreen ? 'is-offscreen' : ''}`.trim(),
    'data-world-surface': 'mob-input',
    'data-world-radius': '26',
  },
    buildComposerField({ placeholder: 'Message Neon…', compact: true, showScope: false, onFocusInput, phone: true }),
  );

  const wrap = h('div', { class: 'mob-chat-shell' },
    feed,
    quickStrip,
    composer,
  );
  Phone.enhancePhoneChatFeed(getBetaCtx(), feed, appState.activeThread, { index: true });
  return { el: wrap, scrollEl: feed };
}

// Spacious single-project Mobile Projects (full Plan / Chat / Checklist / Branch Job / Settings tabs)
function buildMobileProjectsBody() {
  const page = Beta.buildMobileFullProjectsBody(getBetaCtx());
  // The project's Chat tab is a chat window too: give it the jump-to-latest overlay.
  const chat = page.el?.querySelector('[data-project-chat]');
  const feed = chat?.querySelector('.proj-chat-feed');
  if (feed) Phone.enhancePhoneChatFeed(getBetaCtx(), feed, `proj:${chat.dataset.projectChat}`);
  return page;
}

// Spacious Mobile Workbench (unified tabs + host switcher + terminal modifier & copy/capture sheet)
function buildMobileWorkbenchBody() {
  return Beta.buildMobileUnifiedWorkbenchBody(getBetaCtx());
}

// Spacious Mobile Settings (all 7 real Settings tabs)
function buildMobileSettingsBody() {
  return Beta.buildMobileFullSettingsBody(getBetaCtx());
}

function buildMobileActivePage({ onFocusInput = null } = {}) {
  if (appState.page === 'home') {
    const el = buildMobileHomeBody();
    return { el, scrollEl: el };
  }
  if (appState.page === 'chat') return buildMobileChatBody({ onFocusInput });
  if (appState.page === 'projects') return buildMobileProjectsBody();
  if (appState.page === 'settings') return buildMobileSettingsBody();
  return buildMobileWorkbenchBody();
}

// --- AMBIENT PRESENCE MOBILE (Full-Height Cards + Neon Standing by Bottom Input + Portal Entrance/Exit) ---
function createMobileAmbientWorldProvider(rootEl) {
  return (hostRect) => {
    const W = hostRect.width;
    const H = hostRect.height;
    if (W < 4 || H < 4) return null;

    const deckEl = rootEl.querySelector('.mob-ambient-deck');
    const inputEl = rootEl.querySelector('[data-world-surface="mob-input"]');
    const navEl = rootEl.querySelector('.nd-floor');
    const surfaces = [];
    let deckTop = H * 0.72;
    if (deckEl) {
      const dr = deckEl.getBoundingClientRect();
      if (dr.width > 8 && dr.height > 8) {
        deckTop = dr.top - hostRect.top;
        surfaces.push({
          id: 'deck',
          rect: dr,
          radius: 22,
          topOnly: true,
          z: 0,
        });
      }
    }

    const snap = appState.mobileDeckSnap;
    const openH = Math.max(52, deckTop);

    // Pull-down hangout mode: large full-figure Neon in the open space above the slim ticker
    if (snap === 'peek') {
      return {
        surfaces,
        anchor: {
          key: 'mob:peek-stand',
          pose: 'stand',
          xPx: W * 0.50,
          yPx: Math.max(220, deckTop + 6),
          heightPx: Math.max(205, Math.min(315, (openH - 52) * 0.86)),
          z: 0.16,
          yawOffset: 0,
        },
      };
    }

    // Default Full-Height (and Half) mode: Neon sits on the top edge of the message box, left corner,
    // with her feet just over the edge. The box itself stays full width.
    const ir = inputEl?.getBoundingClientRect();
    if (ir && ir.width > 8 && ir.height > 8) {
      return {
        surfaces,
        anchor: {
          key: 'mob:input-sit',
          pose: 'sit',
          kind: 'ledge',
          bench: true,
          xPx: (ir.left - hostRect.left) + 30,
          yPx: Math.max(160, (ir.top - hostRect.top) - 26),
          heightPx: 112,
          z: 0.18,
          yawOffset: 0.28,
        },
      };
    }

    // No message box on screen: she stands on the dome's floor instead.
    const nr = navEl?.getBoundingClientRect();
    const footY = nr && nr.height > 8 ? (nr.top - hostRect.top) - 4 : H - 64;
    return {
      surfaces,
      anchor: {
        key: 'mob:floor-stand',
        pose: 'stand',
        xPx: 64,
        yPx: Math.max(160, Math.min(H - 42, footY)),
        heightPx: Math.max(96, Math.min(112, H * 0.14)),
        z: 0.18,
        yawOffset: 0.42,
      },
    };
  };
}

function renderAmbientMobile() {
  const cue = getMobileDirectorCue();
  const pendingCount = appState.needs.filter((n) => !n.done).length;
  const portal = makeStageHost({ framing: 'directorAmbient' });

  const worldLayer = h('div', { class: 'mob-ambient-canvas mob-world-layer', 'data-neon-habitat': 'true' }, portal.host);

  const openChats = () => {
    appState.phoneSheet = null;
    appState.radialOpen = false;
    appState.mobileThreadSheetOpen = true;
    renderApp();
  };
  const activeThread = appState.threads.find((t) => t.id === appState.activeThread);
  const onChatPage = appState.page === 'chat';
  const topBrief = Phone.buildPhoneTop(getBetaCtx(), {
    title: onChatPage
      ? (activeThread?.title || 'Chats')
      : (appState.page === 'home' ? getGreeting() : PAGES.find((p) => p.id === appState.page)?.label || 'Neon'),
    onTitle: onChatPage ? openChats : null,
  });

  const setSnap = (next) => {
    if (appState.mobileDeckSnap === next) return;
    appState.mobileDeckSnap = next;
    stage.directTo(0, next === 'peek' ? 0.1 : 0.22, 'present');
    renderApp();
  };

  const nextSnap = () => {
    setSnap(appState.mobileDeckSnap === 'full' ? 'peek' : 'full');
  };

  // Dedicated handle-only vertical swipe detection (zero conflict with internal scrolling!)
  let handleDragStartY = null;
  const deckHandle = h('div', {
    class: 'mob-deck-handle-bar',
    onpointerdown: (e) => {
      if (e.target.closest('button')) return;
      handleDragStartY = e.clientY;
    },
    onpointerup: (e) => {
      if (handleDragStartY === null) return;
      const dy = e.clientY - handleDragStartY;
      handleDragStartY = null;
      if (dy < -24) setSnap('full');
      else if (dy > 24) setSnap('peek');
      else nextSnap();
    },
    onpointercancel: () => { handleDragStartY = null; },
  },
    h('span', { class: 'mob-deck-pill' }),
  );

  const isOffscreen = isNeonOffscreen();
  let deckBody;
  if (appState.mobileDeckSnap === 'peek') {
    deckBody = h('div', { class: 'mob-deck-peek-ticker' },
      h('div', { class: 'pk-peek-line', text: cue.text }),
      h('div', { class: 'mob-spot-actions', style: { marginTop: 0, alignItems: 'center' } },
        isOffscreen ? buildNeonToggle() : null,
        cue.actionLabel
          ? h('button', {
              class: 'u-btn need sm',
              type: 'button',
              text: cue.actionLabel,
              onclick: () => cue.onAction(),
            })
          : null,
        h('button', {
          class: 'u-btn sm',
          type: 'button',
          text: 'Full cards',
          onclick: () => setSnap('full'),
        }),
      ),
    );
  } else {
    const pageView = buildMobileActivePage({
      onFocusInput: () => {
        if (appState.mobileDeckSnap !== 'full') {
          appState.mobileDeckSnap = 'full';
          renderApp();
        }
      },
    });
    deckBody = Beta.wrapMobileScrollDeck(getBetaCtx(), pageView, `${appState.page}:${appState.mobileHomeTab || ''}`);
  }

  // Persistent unified composer bar on non-Chat tabs so Neon always stands right by a consistent input!
  let mobAskBar = null;
  if (appState.mobileDeckSnap !== 'peek' && appState.page !== 'chat') {
    mobAskBar = h('div', {
      class: `mob-ambient-input-bar unified pk ${isOffscreen ? 'is-offscreen' : ''}`.trim(),
      'data-world-surface': 'mob-input',
      'data-world-radius': '26',
    },
      buildComposerField({ placeholder: 'Ask Neon…', compact: true, showScope: false, phone: true }),
    );
  }

  const dome = Phone.buildPhoneDome(getBetaCtx(), {
    pages: PAGES,
    badgeFor: (p) => {
      if (p.id === 'home') return pendingCount > 0 ? { text: String(pendingCount), need: true } : null;
      if (p.id === 'chat') {
        const unreadTotal = Beta.getUnreadThreadTotal(appState);
        return unreadTotal > 0 ? { text: String(unreadTotal), need: false } : null;
      }
      return p.badge ? { text: p.badge, need: false } : null;
    },
  });

  const deck = h('section', {
    class: 'mob-ambient-deck',
    'data-snap': appState.mobileDeckSnap,
    'data-world-surface': 'deck',
    'data-world-radius': '22',
    'data-world-top-only': 'true',
  },
    deckHandle,
    buildVoiceControlBar({ mobile: true }),
    Beta.buildLiveRunBar(getBetaCtx(), { mobile: true }),
    buildDegradedNoticeBar(),
    deckBody,
    mobAskBar,
    Phone.buildPhoneDomeFloor(getBetaCtx()),
  );

  const edgeAura = buildPortalEdgeAura({ mobile: true, active: isOffscreen });
  const corners = Phone.buildPhoneCorners(getBetaCtx(), {
    unread: Beta.getUnreadThreadTotal(appState),
    contextHigh: appState.contextPct >= 75,
    onChats: openChats,
  });
  const plusSheet = Phone.buildPhonePlusSheet(getBetaCtx(), {
    addFiles: (files) => (live ? live.uploadFiles(files) : Array.from(files || []).slice(0, 4).forEach((file) => {
      const isImg = (file.type || '').startsWith('image/');
      Beta.queueAttachmentWithProgress(getBetaCtx(), {
        name: file.name || 'picture.jpg',
        kind: isImg ? 'image' : 'doc',
        size: `${Math.max(1, Math.round(file.size / 1024))} KB`,
        previewUrl: isImg ? URL.createObjectURL(file) : null,
        simulateError: file.size > 25 * 1024 * 1024,
      });
    })),
    addClip: (secs) => Beta.queueAttachmentWithProgress(getBetaCtx(), {
      name: `audio-clip-${secs}s.m4a`,
      kind: 'doc',
      size: `${secs * 16} KB`,
    }),
  });
  const tray = Phone.buildPhoneTray(getBetaCtx(), {
    buildAccount: () => Beta.buildAccountIdentityChip(getBetaCtx(), { mobile: false }),
    buildControlsBar: () => Beta.buildChatControlsBar(getBetaCtx(), { mobile: false }),
    buildNeonToggle,
    openCommandPalette: () => openCommandPalette(),
    togglePrivateMode: () => togglePrivateMode(),
    toggleLiveTalk: () => toggleLiveTalk(),
    polishDraft: () => polishDraft(document.querySelector('[data-world-surface="mob-input"]')),
    setSnap,
  });
  // She speaks in a short bubble when there is something new; the header no longer carries it.
  const showBubble = mobAskBar || (onChatPage && appState.mobileDeckSnap !== 'peek');
  const bubble = showBubble && !isOffscreen && !appState.runStartedAt
    ? Phone.buildPhoneBubble(getBetaCtx(), appState.page === 'home'
      ? `${pendingCount === 0 ? 'All clear' : `${pendingCount} items need you`} · 1 project building · Lab calm`
      : cue.text)
    : null;

  const root = h('div', {
    class: `mob-ambient-root world-active ${isOffscreen ? 'is-offscreen' : ''} ${appState.mobileKeyboardOpen ? 'keyboard-open' : ''}`.trim(),
    'data-snap': appState.mobileDeckSnap,
    'data-portal-status': appState.portalStatus,
    'data-offscreen': isOffscreen ? 'true' : 'false',
    'data-keyboard-open': appState.mobileKeyboardOpen ? 'true' : 'false',
  }, topBrief, deck, worldLayer, edgeAura, bubble, dome, corners, plusSheet, tray);
  if (bubble) Phone.placePhoneBubble(root);
  return {
    root,
    mountInfo: {
      box: worldLayer,
      host: portal.host,
      framing: 'directorAmbient',
      worldMode: true,
      worldProvider: createMobileAmbientWorldProvider(root),
    },
    extras: [],
  };
}

// ============================================================================
// MAIN RENDER & CONTROL SYNC
// ============================================================================

function renderApp() {
  const frame = document.getElementById('device-frame');
  const shell = document.getElementById('app-shell');
  if (!frame || !shell) return;

  frame.dataset.device = appState.device;
  shell.dataset.scheme = 'ambient';
  shell.dataset.neonState = appState.neonState;

  // Read the page as the person left it before anything new is built. Reply cards are cached nodes that move into
  // the new feed while it is built, which empties the old feed and clamps its scroll position upward; reading it
  // afterwards made the view creep further up the conversation with every message that arrived.
  const keptView = live ? captureLiveView() : null;
  const rendered = appState.device === 'mobile' ? renderAmbientMobile() : renderAmbientDesktop();

  const extras = [...(rendered.extras || [])];
  const toastStack = buildToastStack();
  if (toastStack) extras.push(toastStack);
  const palette = buildCommandPalette();
  if (palette) extras.push(palette);
  const shortcutSheet = buildShortcutSheet();
  if (shortcutSheet) extras.push(shortcutSheet);
  const activityDrawer = Beta.buildActivityDrawer(getBetaCtx());
  if (activityDrawer) extras.push(activityDrawer);
  const reauthModal = Beta.buildReauthModal(getBetaCtx());
  if (reauthModal) extras.push(reauthModal);
  const newProjModal = Beta.buildNewProjectModal(getBetaCtx());
  if (newProjModal) extras.push(newProjModal);
  const lightbox = Beta.buildImageLightbox(getBetaCtx());
  if (lightbox) extras.push(lightbox);
  const replyDrawer = Beta.buildWhisperReplyDrawer(getBetaCtx());
  if (replyDrawer) extras.push(replyDrawer);
  const mobThreadSheet = Beta.buildMobileThreadSheet(getBetaCtx());
  if (mobThreadSheet) extras.push(mobThreadSheet);
  const mobTermCapture = Beta.buildMobileTerminalCaptureSheet(getBetaCtx());
  if (mobTermCapture) extras.push(mobTermCapture);
  const keptLoops = live ? captureLoopingAnimations(shell) : null;
  // Chrome fires "change" on a focused field that is removed from the page, as if the person had clicked away. Flag the
  // swap so a field that saves on change can tell a redraw from leaving the field.
  appState.redrawing = true;
  try { shell.replaceChildren(rendered.root, ...extras); } finally { appState.redrawing = false; }
  if (keptLoops?.size) restoreLoopingAnimations(shell, keptLoops);
  // The box is rebuilt at one line on every render, so a multi-line draft would show as a single
  // clipped line (pasting a screenshot, a reply arriving) until the next keystroke. Grow it back
  // before the feed is pinned: a taller box shrinks the feed, and pinning first left the newest
  // message partly hidden under it.
  document.querySelectorAll('.composer-input').forEach((el) => { if (el.value) autoResizeTextarea(el); });
  if (keptView) restoreLiveView(keptView);

  // Mount the single shared 3D WebGL canvas into the active Ambient world layer
  if (rendered.mountInfo) {
    activeHabitatEl = rendered.mountInfo.box;
    stage.mount(rendered.mountInfo.host, rendered.mountInfo.framing, {
      worldMode: Boolean(rendered.mountInfo.worldMode),
      worldProvider: rendered.mountInfo.worldProvider || null,
    });
  }
  syncHabitatOverlays();
  syncStudioControls();
  renderNotes();
  live?.onRender();
  // Last, so nothing above that looks things up in the page (the feed, the compose box) can find the fading copy.
  if (live && appState.device !== 'mobile') applyPageTransition(rendered.root);
}

// Live mode re-renders while a reply streams in, so the parts of the page the person is using must survive it:
// the cursor in the compose box and the place in the conversation.
let liveFeedThread = null;
let liveProjFeedKey = null;

// Whether each feed is "on the present" is decided by what the reader did, not by measuring the gap after a redraw:
// a redraw (a taller message box, a card opening, a late image) can change the gap without the reader moving, and
// judging by the gap let one such change leave the feed behind for every message after it.
const feedPin = { chat: true, proj: true };
// A page tab under the mouse pointer or with keyboard focus: start loading what that page shows, so it opens complete in
// one draw. Touch skips it (the tap and the click arrive together), and nothing here draws anything.
function pageIntent(e) {
  if (!live || e.pointerType && e.pointerType !== 'mouse') return;
  const tab = e.target?.closest?.('[data-set-page], [data-nav-page]');
  const page = tab && (tab.dataset.setPage || tab.dataset.navPage);
  if (page) live.prefetchPage?.(page);
}
document.addEventListener('pointerover', pageIntent, true);
document.addEventListener('focusin', pageIntent, true);

const feedLastTop = new WeakMap();
const PINNED_WITHIN_PX = 48;
function feedPinKey(el) {
  if (el.matches?.('.chat-feed, .mob-chat-feed')) return 'chat';
  if (el.matches?.('.proj-chat-feed')) return 'proj';
  return null;
}
document.addEventListener('scroll', (e) => {
  const el = e.target;
  if (!(el instanceof Element) || !el.isConnected) return;
  // The copy of the page being left (see applyPageTransition) must not change what counts as the reader's position.
  if (el.closest('.page-ghost')) return;
  const key = feedPinKey(el);
  if (!key) return;
  const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
  const prev = feedLastTop.get(el);
  feedLastTop.set(el, el.scrollTop);
  if (gap <= PINNED_WITHIN_PX) feedPin[key] = true;
  else if (prev !== undefined && el.scrollTop < prev) feedPin[key] = false;
}, true);

// Every redraw builds new elements, and a new element starts its looping animations from zero: the pulsing run dot and
// the glowing portal seams jumped back to their first frame several times a second while a reply streamed in, which
// read as flicker. Each running loop is found by what it animates (name, and where the element sits in the page) so
// the rebuilt element can pick up at the same point in the cycle.
function loopKey(anim, root) {
  const target = anim.effect?.target;
  if (!target || !root.contains(target)) return null;
  const path = [];
  for (let n = target; n && n !== root; n = n.parentElement) {
    const parent = n.parentElement;
    if (!parent) return null;
    path.push(Array.prototype.indexOf.call(parent.children, n));
  }
  return `${path.join('.')}|${anim.animationName}|${anim.effect.pseudoElement || ''}`;
}

function captureLoopingAnimations(root) {
  const kept = new Map();
  for (const anim of document.getAnimations()) {
    if (!anim.animationName || anim.playState !== 'running') continue;
    if (anim.effect.getComputedTiming().iterations !== Infinity) continue;
    const key = loopKey(anim, root);
    if (key && typeof anim.currentTime === 'number') kept.set(key, anim.currentTime);
  }
  return kept;
}

function restoreLoopingAnimations(root, kept) {
  for (const anim of document.getAnimations()) {
    if (!anim.animationName || anim.effect.getComputedTiming().iterations !== Infinity) continue;
    const key = loopKey(anim, root);
    if (key && kept.has(key)) anim.currentTime = kept.get(key);
  }
}

function captureLiveView() {
  const view = { thread: appState.activeThread, project: appState.activeProject };
  const ae = document.activeElement;
  if (ae && ae.classList?.contains('composer-input')) view.composer = { start: ae.selectionStart, end: ae.selectionEnd };
  else if (ae && ae.hasAttribute?.('data-proj-chat-input')) view.projInput = { pid: ae.dataset.projChatInput, start: ae.selectionStart, end: ae.selectionEnd };
  else if (ae && ae.hasAttribute?.('data-keep')) {
    // Selects and number fields refuse selection ranges, so read them defensively.
    let start = null;
    let end = null;
    try { start = ae.selectionStart; end = ae.selectionEnd; } catch { /* not a text field */ }
    view.keep = { key: ae.dataset.keep, start, end };
  }
  const feed = document.querySelector('.chat-feed, .mob-chat-feed');
  if (feed) view.feed = { top: feed.scrollTop };
  const projFeed = document.querySelector('.proj-chat-feed');
  if (projFeed) view.projFeed = { top: projFeed.scrollTop };
  return view;
}

function restoreLiveView(view) {
  if (view.composer) {
    const ta = document.querySelector('.composer-input');
    if (ta && document.activeElement !== ta) {
      ta.focus({ preventScroll: true });
      try { ta.setSelectionRange(view.composer.start, view.composer.end); } catch { /* not a text field */ }
    }
  } else if (view.projInput) {
    const inp = document.querySelector('[data-proj-chat-input]');
    if (inp && inp.dataset.projChatInput === view.projInput.pid && document.activeElement !== inp) {
      inp.focus({ preventScroll: true });
      try { inp.setSelectionRange(view.projInput.start, view.projInput.end); } catch { /* not a text field */ }
    }
  } else if (view.keep) {
    // Settings fields carry data-keep="<key>"; the drafts themselves live in the adapter, only focus is restored here.
    const el = Array.from(document.querySelectorAll('[data-keep]')).find((n) => n.dataset.keep === view.keep.key);
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true });
      if (view.keep.start != null) {
        try { el.setSelectionRange(view.keep.start, view.keep.end); } catch { /* not a text field */ }
      }
    }
  }
  const feed = document.querySelector('.chat-feed, .mob-chat-feed');
  if (feed) {
    const fresh = !view.feed || liveFeedThread !== appState.activeThread;
    if (fresh) feedPin.chat = true;
    feed.scrollTop = feedPin.chat ? feed.scrollHeight : view.feed.top;
    liveFeedThread = appState.activeThread;
  }
  const projFeed = document.querySelector('.proj-chat-feed');
  if (projFeed) {
    const key = appState.device === 'mobile' ? `${appState.activeProject}:${appState.projectTab}` : `${appState.activeProject}`;
    const fresh = !view.projFeed || liveProjFeedKey !== key;
    if (fresh) feedPin.proj = true;
    projFeed.scrollTop = feedPin.proj ? projFeed.scrollHeight : view.projFeed.top;
    liveProjFeedKey = key;
  }
}

function syncStudioControls() {
  document.querySelectorAll('[data-set-device]').forEach((b) => {
    b.classList.toggle('on', b.dataset.setDevice === appState.device);
  });
  const activeNavPage = appState.pendingPage || appState.page;
  document.querySelectorAll('[data-set-page]').forEach((b) => {
    b.classList.toggle('on', b.dataset.setPage === activeNavPage);
  });
  document.querySelectorAll('[data-nav-page]').forEach((b) => {
    b.classList.toggle('on', b.dataset.navPage === activeNavPage);
  });
  const enterBtn = document.getElementById('portal-enter-btn');
  const exitBtn = document.getElementById('portal-exit-btn');
  if (enterBtn) enterBtn.classList.toggle('on', appState.portalStatus === 'entering' || appState.portalStatus === 'present');
  if (exitBtn) exitBtn.classList.toggle('on', appState.portalStatus === 'exiting' || appState.portalStatus === 'gone');

  const mobPortalBtn = document.getElementById('mobile-portal-toggle');
  if (mobPortalBtn) {
    mobPortalBtn.textContent = appState.portalStatus === 'gone' ? 'Enter ✦' : 'Exit ✦';
  }

  const offscreen = isNeonOffscreen();
  document.querySelectorAll('.layout-ambient, .mob-ambient-root').forEach((rootEl) => {
    rootEl.dataset.portalStatus = appState.portalStatus;
    rootEl.dataset.offscreen = offscreen ? 'true' : 'false';
    rootEl.classList.toggle('is-offscreen', offscreen);
  });
  document.querySelectorAll('[data-offscreen-aura]').forEach((auraEl) => {
    auraEl.dataset.portalStatus = appState.portalStatus;
    auraEl.classList.toggle('active', offscreen);
    auraEl.setAttribute('aria-hidden', offscreen ? 'false' : 'true');
  });

  const stateSel = document.getElementById('neon-state-select');
  if (stateSel && stateSel.value !== appState.neonState) stateSel.value = appState.neonState;
  const modelSel = document.getElementById('neon-model-select');
  if (modelSel && modelSel.value !== appState.model) modelSel.value = appState.model;

  const mobLbl = document.getElementById('mobile-preview-label');
  if (mobLbl) mobLbl.textContent = AMBIENT_INFO.short;
  const bar = document.getElementById('studio-bar');
  const backdrop = document.getElementById('studio-sheet-backdrop');
  const toggleBtn = document.getElementById('mobile-preview-toggle');
  if (bar) bar.classList.toggle('sheet-open', appState.mobileStudioSheetOpen);
  if (backdrop) backdrop.classList.toggle('open', appState.mobileStudioSheetOpen);
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', appState.mobileStudioSheetOpen ? 'true' : 'false');
}

function renderNotes() {
  const drawer = document.getElementById('notes-drawer');
  const body = document.getElementById('notes-body');
  if (!drawer || !body) return;
  drawer.classList.toggle('open', appState.notesOpen);

  body.replaceChildren(
    h('div', { class: 'notes-card' },
      h('h4', { text: `${AMBIENT_INFO.name} — Design Thesis` }),
      h('p', { text: AMBIENT_INFO.tagline }),
    ),
    h('div', { class: 'notes-card' },
      h('h4', { text: 'Standing by the Text Input' }),
      h('p', { text: AMBIENT_INFO.neonSpace }),
    ),
    h('div', { class: 'notes-card' },
      h('h4', { text: 'Real Blender Portal Animations' }),
      h('p', { text: 'Uses your approved v39 Digital Portal Entrance (Neon drops out of the binary-world portal and stands cleanly into v47 attentive idle) and v44 Straight Digital Exit (turns and walks straight into the portal). Tap Enter or Exit up top — or click the Neon badge on the input bar — anytime to preview them.' }),
    ),
    h('div', { class: 'notes-card' },
      h('h4', { text: 'Desktop · Tablet · Mobile' }),
      h('p', { text: AMBIENT_INFO.mobileNote }),
    ),
  );
}

function setDevice(device) {
  appState.device = device;
  appState.mobileStudioSheetOpen = false;
  appState.expandedCard = null;
  appState.worldFocusCard = null;
  appState.presenceOverride = null;
  resetPerchState();
  stage.worldSnapNext = true;
  const nextMode = getPresenceMode();
  setPersonaLine(nextMode === 'avatar'
    ? `Viewport switched to ${device}. Open ambient room active.`
    : `Viewport switched to ${device}. Neon hidden for the full-width workspace.`);
  renderApp();
  transitionPresenceTo(nextMode);
}

// ----------------------------------------------------------------------------
// Page switch transition (live mode, desktop). The page being left fades out as a still copy while the new one fades
// in with a small rise. Both use opacity and transform only, so the compositor keeps them moving while the main thread
// builds the page. When the avatar leaves for a full-width page her layer fades with the old page and her walk into
// the portal finishes unseen.
// ----------------------------------------------------------------------------
const PAGE_ENTER_MS = 180;
const PAGE_LEAVE_MS = 120;
const PAGE_GHOST_MAX_NODES = 4000;
const PAGE_WORLD_CLASSES = ['ambient-chat-world', 'ambient-home-world', 'ambient-sub-world'];

function pageMotionAllowed() {
  if (!live || appState.device === 'mobile') return false;
  if (document.documentElement.classList.contains('reduced-motion')) return false;
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function findPageWorld(root) {
  if (!root) return null;
  for (const child of root.children) {
    if (child.classList.contains('page-ghost')) continue;
    if (PAGE_WORLD_CLASSES.some((c) => child.classList.contains(c))) return child;
  }
  return null;
}

// Runs before anything is rebuilt: the reply cards are cached nodes that move into the new page while it is built,
// which would empty the old one, so the copy has to be taken first.
function beginPageTransition({ fadeAvatar = false, fadeRoom = false } = {}) {
  appState.pageSwitch = null;
  if (!pageMotionAllowed()) { appState.veilAvatar = false; return; }
  if (fadeAvatar && !appState.veilAvatar) {
    appState.veilAvatar = true;
    appState.veilSince = performance.now();
  }
  const root = document.querySelector('#app-shell > .layout-ambient');
  // Heading back before the portal exit finishes leaves the veil on the world layer being replaced. Drop it here so
  // the layer goes out in its natural state rather than still holding the fade; the swap below runs in this same task,
  // so nothing paints in between.
  const veiled = root?.querySelector('.ambient-world-layer');
  if (veiled) {
    veiled.classList.remove('page-veil');
    veiled.style.animationDelay = '';
  }
  const sw = { at: performance.now(), ghost: null, scrolls: [], timer: 0, fadeRoom };
  const old = findPageWorld(root);
  if (old) {
    const all = old.querySelectorAll('*');
    if (all.length <= PAGE_GHOST_MAX_NODES) {
      const ghost = old.cloneNode(true);
      const rootRect = root.getBoundingClientRect();
      const rect = old.getBoundingClientRect();
      // The page being left may still carry the classes of the fade that brought it in.
      ghost.classList.remove('page-enter', 'page-veil');
      ghost.style.animationDelay = '';
      ghost.classList.add('page-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('inert', '');
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      Object.assign(ghost.style, {
        left: `${rect.left - rootRect.left}px`,
        top: `${rect.top - rootRect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      const copies = ghost.querySelectorAll('*');
      all.forEach((el, i) => {
        // The copy starts scrolled to the top, and a typed draft is not part of the markup.
        if (el.scrollTop > 0) sw.scrolls.push([i, el.scrollTop]);
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') copies[i].value = el.value;
      });
      sw.ghost = ghost;
    }
  }
  appState.pageSwitch = sw;
}

// Runs at the end of renderApp. A rebuild that lands while the switch is still playing (a chat reply arriving, say)
// carries on from where the fade is instead of replaying it or jumping to full.
function applyPageTransition(root) {
  const sw = appState.pageSwitch;
  const now = performance.now();
  // The avatar layer fades out with the page on the way to a full-width page; the portal exit then finishes behind
  // the new page, unseen. The exit-done and switch-start handlers drop the class again once it has done its job —
  // a canvas layer left holding the finished fade is what makes software GL stall at the next teardown.
  const veil = Boolean(appState.veilAvatar) && getPresenceMode() === 'voice' && appState.portalStatus !== 'gone';
  if (!veil) appState.veilAvatar = false;
  if (veil) {
    const layer = Array.from(root.children).find((c) => c.classList.contains('ambient-world-layer'));
    if (layer) {
      layer.classList.add('page-veil');
      layer.style.animationDelay = `${-Math.min(now - (appState.veilSince || now), PAGE_LEAVE_MS)}ms`;
    }
  }
  if (!sw) return;
  const elapsed = now - sw.at;
  if (sw.fadeRoom && elapsed < PAGE_ENTER_MS && getPresenceMode() === 'avatar') {
    // Arriving in the room from a full-width page: the room fades in with the page instead of appearing as a hard-edged
    // panel over the copy of the old page that is still fading out.
    const layer = Array.from(root.children).find((c) => c.classList.contains('ambient-world-layer'));
    if (layer) {
      layer.classList.add('page-room-in');
      layer.style.animationDelay = `${-elapsed}ms`;
    }
  }
  if (elapsed < PAGE_ENTER_MS) {
    const page = findPageWorld(root);
    if (page) {
      page.classList.add('page-enter');
      page.style.animationDelay = `${-elapsed}ms`;
    }
  }
  if (sw.ghost && elapsed < PAGE_LEAVE_MS) {
    sw.ghost.style.animationDelay = `${-elapsed}ms`;
    root.appendChild(sw.ghost);
    // Scroll positions only stick once the copy is in the page.
    const copies = sw.ghost.querySelectorAll('*');
    for (const [i, top] of sw.scrolls) if (copies[i]) copies[i].scrollTop = top;
  } else if (sw.ghost) {
    sw.ghost.remove();
  }
  if (!sw.timer) {
    sw.timer = setTimeout(() => {
      sw.ghost?.remove();
      if (appState.pageSwitch === sw) appState.pageSwitch = null;
    }, PAGE_ENTER_MS + 60);
  }
}

function commitPageSwitch(page, { preservePerch = false, whisper = '' } = {}) {
  appState.page = page;
  appState.pendingPage = null;
  appState.mobileProjectPickerOpen = false;
  appState.expandedCard = null;
  appState.worldFocusCard = null;
  appState.worldHoverCard = null;
  appState.ambientWhisperReply = whisper;
  appState.mobileDeckSnap = 'full';
  if (!preservePerch) {
    resetPerchState();
    stage.worldSnapNext = true;
  }
  const pageLines = {
    home: 'Home — single-column cards on the left, framed Tech Sanctuary on the right.',
    chat: 'Chat — conversation on the left while I stay centered in the Tech Sanctuary.',
    projects: 'Projects — full-width workspace with live voice presence below.',
    workbench: 'Workbench — Previews, Mockups, Dev Environments, GenOffice (Writing & Grading), and Host Terminals at full width.',
    settings: 'Settings — full-width controls with voice presence active.',
  };
  setPersonaLine(pageLines[page] || STATE_INFO[appState.neonState].line);
  renderApp();
}

function setPage(page) {
  const prevMode = getPresenceMode();
  // Clicking the active tab resets any expanded focus or mobile snap without replaying a portal trip
  if (page === appState.page && !appState.pendingPage) {
    if (appState.expandedCard || appState.mobileDeckSnap !== 'full') {
      appState.expandedCard = null;
      appState.presenceOverride = null;
      appState.mobileDeckSnap = 'full';
      const nextMode = getPresenceMode();
      renderApp();
      transitionPresenceTo(nextMode);
    }
    return;
  }

  // Non-blocking bimodal switch: workspace updates immediately, portals run smoothly in parallel
  appState.phoneSheet = null;
  appState.presenceOverride = null;
  const nextMode = defaultPresenceFor(page, null, appState.device);
  const stayInRoom = prevMode === 'avatar' && nextMode === 'avatar'
    && (appState.portalStatus === 'present' || appState.portalStatus === 'entering');
  const exitingFromRoom = prevMode === 'avatar' && nextMode === 'voice'
    && (appState.portalStatus === 'present' || appState.portalStatus === 'entering');

  const pageLabel = PAGES.find((p) => p.id === page)?.label || page;
  const reason = nextMode === 'voice'
    ? `Switched to ${pageLabel} — Neon hidden so you have full width.`
    : `Back in ${pageLabel} — stepping into the room.`;

  beginPageTransition({ fadeAvatar: exitingFromRoom, fadeRoom: prevMode === 'voice' && nextMode === 'avatar' });
  // Live: the note under the page is there from the first draw. It used to be added by a rebuild a second or two
  // later, which pushed the page up by the height of the note.
  commitPageSwitch(page, { preservePerch: stayInRoom || exitingFromRoom, whisper: live && !stayInRoom ? reason : '' });

  if (stayInRoom) {
    // Switching Home <-> Chat keeps Neon smoothly in her right-side room and glances left at the new view
    stage.setGaze(-0.45, -0.05);
    syncStudioControls();
    return;
  }

  transitionPresenceTo(nextMode, { reason });
}

function setNeonState(next) {
  if (!STATE_INFO[next]) return;
  appState.neonState = next;
  syncRunTimerForState(next);
  setPersonaLine(STATE_INFO[next].line);
  stage.setState(next);
  renderApp();
}

function setModel(next, manual = false) {
  if (manual) appState.userPickedModel = true;
  appState.model = next;
  if (next === '2d') {
    stage.setMode('2d');
  } else {
    stage.setMode('3d');
    stage.loadModel(next);
  }
  renderApp();
}

// Wire top studio bar controls + collapsed mobile preview sheet
function init() {
  document.querySelectorAll('[data-set-device]').forEach((b) => {
    b.addEventListener('click', () => {
      appState.mobileStudioSheetOpen = false;
      setDevice(b.dataset.setDevice);
    });
  });
  document.querySelectorAll('[data-set-page]').forEach((b) => {
    b.addEventListener('click', () => {
      appState.mobileStudioSheetOpen = false;
      setPage(b.dataset.setPage);
    });
  });
  document.getElementById('portal-enter-btn')?.addEventListener('click', () => {
    appState.mobileStudioSheetOpen = false;
    triggerPortalEntrance();
  });
  document.getElementById('portal-exit-btn')?.addEventListener('click', () => {
    appState.mobileStudioSheetOpen = false;
    triggerPortalExit();
  });
  document.getElementById('mobile-portal-toggle')?.addEventListener('click', () => {
    togglePortalPresence();
  });
  document.getElementById('neon-state-select')?.addEventListener('change', (e) => setNeonState(e.target.value));
  document.getElementById('neon-model-select')?.addEventListener('change', (e) => setModel(e.target.value, true));

  // Global keyboard shortcuts: Ctrl+K/⌘K palette, V voice control, M mute/route, ? shortcuts, Esc stop/close
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (appState.cmdPaletteOpen) closeCommandPalette();
      else openCommandPalette();
      return;
    }
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === '/') {
        e.preventDefault();
        openCommandPalette();
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        if (appState.shortcutSheetOpen) closeShortcutSheet();
        else openShortcutSheet();
        return;
      }
      if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        toggleLiveTalk();
        return;
      }
      if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        cycleVoiceRoute();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (appState.phoneSheet) {
        Phone.closePhoneSheet(getBetaCtx());
      } else if (appState.lightboxAttachment) {
        appState.lightboxAttachment = null;
        renderApp();
      } else if (appState.replyDrawerOpen) {
        appState.replyDrawerOpen = false;
        renderApp();
      } else if (appState.newProjectOpen) {
        appState.newProjectOpen = false;
        renderApp();
      } else if (appState.accountMenuOpen) {
        appState.accountMenuOpen = false;
        renderApp();
      } else if (appState.activityDrawerOpen) {
        appState.activityDrawerOpen = false;
        renderApp();
      } else if (appState.shortcutSheetOpen) {
        closeShortcutSheet();
      } else if (appState.composerMenuOpen) {
        appState.composerMenuOpen = false;
        renderApp();
      } else if (appState.slashMenuOpen) {
        appState.slashMenuOpen = false;
        renderApp();
      } else if (appState.cmdPaletteOpen) {
        closeCommandPalette();
      } else if (appState.pendingConfirm) {
        cancelPendingVoiceAction();
      } else if (appState.liveTalk || appState.dictating || appState.speakingMsgId) {
        bargeInStop();
      } else if (appState.expandedCard) {
        appState.expandedCard = null;
        appState.worldFocusCard = null;
        appState.presenceOverride = null;
        const nextMode = getPresenceMode();
        renderApp();
        transitionPresenceTo(nextMode, { reason: 'Returned to Home — stepping back into the room.' });
      }
    }
  });
  document.getElementById('notes-toggle')?.addEventListener('click', () => {
    appState.mobileStudioSheetOpen = false;
    appState.notesOpen = !appState.notesOpen;
    syncStudioControls();
    renderNotes();
  });
  document.getElementById('notes-close')?.addEventListener('click', () => {
    appState.notesOpen = false;
    renderNotes();
  });

  // Collapsed mobile preview controls pill
  document.getElementById('mobile-preview-toggle')?.addEventListener('click', () => {
    appState.mobileStudioSheetOpen = !appState.mobileStudioSheetOpen;
    syncStudioControls();
  });
  document.getElementById('studio-sheet-close')?.addEventListener('click', () => {
    appState.mobileStudioSheetOpen = false;
    syncStudioControls();
  });
  document.getElementById('studio-sheet-backdrop')?.addEventListener('click', () => {
    appState.mobileStudioSheetOpen = false;
    syncStudioControls();
  });

  // Calm focus stillness while typing in any input (and soft-keyboard stage collapse on Mobile)
  const setMobileKeyboardOpen = (open) => {
    const next = Boolean(open) && appState.device === 'mobile';
    if (appState.mobileKeyboardOpen === next) return;
    appState.mobileKeyboardOpen = next;
    document.querySelectorAll('.mob-ambient-root').forEach((el) => {
      el.classList.toggle('keyboard-open', next);
      el.dataset.keyboardOpen = next ? 'true' : 'false';
    });
    stage.setPaused?.(next);
    // Her seat on the phone's message box comes and goes with the keyboard, which changes the text width.
    requestAnimationFrame(() => document.querySelectorAll('.pk .composer-input').forEach(autoResizeTextarea));
  };
  if (window.visualViewport) {
    let baseH = window.visualViewport.height;
    window.visualViewport.addEventListener('resize', () => {
      const curH = window.visualViewport.height;
      if (curH > baseH) baseH = curH;
      const shrunk = baseH - curH > 130;
      if (appState.device === 'mobile') setMobileKeyboardOpen(shrunk);
    });
  }
  // A checkbox, radio or button takes focus without raising the soft keyboard, so it must not collapse the stage:
  // the layout shift between press and release would swallow the tap.
  const isTextEntry = (el) => {
    const tag = (el?.tagName || '').toLowerCase();
    if (tag === 'textarea') return true;
    return tag === 'input' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(el.type || '');
  };
  document.addEventListener('focusin', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      stage.setCalmFocus(true);
      if (appState.device === 'mobile' && isTextEntry(e.target)) setMobileKeyboardOpen(true);
      if (stage.sanctuaryMode && (perchState.key === 'room:bench' || perchState.key === 'room:window')) {
        goToSanctuarySpot('room:center', { silent: true });
      }
    }
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') stage.setCalmFocus(false);
      if (!isTextEntry(document.activeElement)) setMobileKeyboardOpen(false);
    }, 60);
  });

  // Respect OS prefers-reduced-motion live: calm mode + automatic 2D fallback unless user picked 3D
  const rmMq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const applyReducedMotion = (reduced) => {
    document.documentElement.classList.toggle('reduced-motion', Boolean(reduced));
    stage.setReducedMotion?.(Boolean(reduced));
    if (reduced && !appState.userPickedModel && appState.model !== '2d') {
      setModel('2d', false);
    }
  };
  if (rmMq) {
    if (rmMq.matches) applyReducedMotion(true);
    rmMq.addEventListener?.('change', (ev) => {
      if (appState.reducedMotionOverride === null) applyReducedMotion(ev.matches);
    });
  }

  // Gentle ambient pointer tracking across the simulated device
  document.getElementById('device-frame')?.addEventListener('pointermove', (e) => {
    if (!activeHabitatEl) return;
    const r = activeHabitatEl.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const hx = r.left + r.width / 2;
    const hy = r.top + r.height / 2;
    // Live cursor for the foreground perch scorer (calm cursor avoidance) + ambient gaze
    pointerState.cx = e.clientX;
    pointerState.cy = e.clientY;
    pointerState.movedAt = performance.now();
    stage.setGaze((e.clientX - hx) / 520, (e.clientY - hy) / 420);
  });

  // Auto-select Mobile viewport if opened directly on a phone screen
  if (window.innerWidth <= 640) {
    appState.device = 'mobile';
  } else if (window.innerWidth <= 1080) {
    appState.device = 'tablet';
  }

  if (liveMod) {
    // Nothing on the real page may claim work that does not exist: no made-up approvals, no fixed page badges.
    appState.needs = [];
    appState.voiceCatchup = null; // the phone voice catch-up has no live source yet
    PAGES.forEach((p) => { delete p.badge; });
    live = liveMod.attach({ appState, Beta, renderApp, pushToast, setNeonState, setPersonaLine, syncRunTimerForState, nextMsgId, stage, setPage, paintDictation });
    // On the real page the window decides the layout; there is no studio bar to pick a device.
    window.addEventListener('resize', () => {
      const want = window.innerWidth <= 640 ? 'mobile' : window.innerWidth <= 1080 ? 'tablet' : 'desktop';
      if (want !== appState.device) setDevice(want);
    });
    // A screenshot pasted with the page focused but no text box (after clicking a card, say) is attached to the
    // chat the message box is talking to. Text boxes keep their own paste, and the message box handles its own files.
    document.addEventListener('paste', (e) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('input:not([type="file"]), textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
      if (!document.querySelector('.composer-input')) return;
      const files = clipboardFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      live.uploadFiles(files);
    });
  }

  renderApp();
  stage.setState(appState.neonState);
  if (live && getPresenceMode() === 'voice') {
    // A refresh on a page without the avatar (Projects, Workbench, Settings): Neon never walks in, so she does not
    // walk back out either. The model is not loaded here either; it loads when a page that shows Neon first opens.
    transitionPresenceTo('voice', { reason: 'Neon hidden — tap Show Neon to bring me back.' });
  } else {
    // Queue Portal Entrance right as the model finishes loading so Neon arrives through her portal!
    const initSeq = ++appState.tabTransitionSeq;
    stage.playPortalEntrance({
      onDone: () => {
        if (initSeq !== appState.tabTransitionSeq) return;
        appState.portalStatus = 'present';
        syncStudioControls();
      },
    });
    stage.loadModel(appState.model);
  }

  // Clean diagnostic hook for live verification and studio automation
  window.__neonAmbientDebug = {
    stage,
    appState,
    perchState,
    pointerState,
    PERCH,
    getPresenceMode,
    defaultPresenceFor,
    setDevice,
    setPage,
    setNeonState,
    goToSanctuarySpot,
    SANCTUARY_ZONES,
    toggleCardExpand,
    triggerPortalEntrance,
    triggerPortalExit,
    togglePortalPresence,
    relocateViaPortal,
    triggerClimbAndSit,
    triggerSitInPlace,
    triggerHopVaultDodge,
    triggerIdleActivity,
    toggleLiveTalk,
    toggleDictation,
    polishDraft,
    handleSpokenCommand,
    confirmPendingVoiceAction,
    bargeInStop,
    setDegradedNotice,
    openShortcutSheet,
    approveNeedItem,
    submitComposerPrompt,
    triggerSimulatedStall: () => Beta.triggerSimulatedStall(getBetaCtx()),
    applyDesktopSplitPreset: (p) => Beta.applyDesktopSplitPreset(getBetaCtx(), p),
    runCompactContext: () => Beta.runCompactContext(getBetaCtx()),
    setMobileKeyboardOpen,
  };
}

init();
