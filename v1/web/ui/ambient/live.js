import { buildAskCard } from './ask-card.js';
import { startThinking, finishThinking, thinkingCard } from './live-thinking.js';
import { recordTool, finishTools, toolCard } from './live-tools.js';
// Live adapter for the Ambient page (/ambient/index.html).
//
// The Ambient UI is built from sample data. This file is the one place that swaps that sample data for the real
// backend, so the same screens run on either: ui-schemes-app.js loads this only when the page sets
// window.NEON_AMBIENT_LIVE, and calls attach() once with the handles it needs.
//
// Phase 1 wires Chat: conversations, history, SSE stream, send/steer/stop, engine/mode/private, uploads, and voice.
// Phase 2 wires Projects (live-projects.js): /api/projects, plans, checklists, branch jobs, ops approvals, and per-project chats.
// Remaining pages keep their sample data and say so (see markSample).

import { createProjectsAdapter } from './live-projects.js';
import { createSettingsAdapter, engineQuotaLine } from './live-settings.js';
import { createHomeAdapter } from './live-home.js';
import { createWorkbenchAdapter } from './live-workbench.js';
import { createQuietRender } from './live-quiet.js';
import { classicHashTarget } from './live-links.js';
import { routeLineText } from './live-route.js';
import { readResume, writeResume, resolveResume, RESUME_TOOLS } from './live-resume.js';

const SESSION_EVENTS = [
  'message', 'message.delta', 'tool.call', 'tool.result', 'voice.aside', 'plan.set', 'thought.delta', 'thought.summary',
  'run.started', 'run.finished', 'run.error', 'session.segment', 'read.cursor', 'ask.question', 'ask.answer',
  'workspace.open', 'diagram.set',
];
const QUIET_WHEN_OFFSCREEN = new Set(['message.delta', 'tool.call', 'tool.result', 'thought.delta', 'thought.summary', 'read.cursor', 'plan.set', 'diagram.set', 'workspace.open']);
const DETAIL_MARKER = '<<<DETAIL>>>';
const SEEN_KEEP = 4000;
const OFFSCREEN_MESSAGES = 300; // a conversation that is not on screen keeps its stream but not an unbounded log
const RENDER_EVERY_MS = 120; // streaming redraws are batched to this
const MAX_STEPS = 5;
const MAX_ATTACHMENTS = 6;
// The server refuses images over 5 MiB. A screenshot above this is shrunk in the browser first.
const IMAGE_SHRINK_ABOVE = Math.floor(4.6 * 1024 * 1024);
// Scale and JPEG quality tried in turn until the picture fits.
const IMAGE_SHRINK_STEPS = [[1, 0.92], [1, 0.8], [0.75, 0.8], [0.5, 0.8], [0.35, 0.75]];
const VOICE_MODE_TO_UI = { off: 'Muted', headphones: 'Headphones', always: 'Speakers' };
const VOICE_UI_TO_MODE = { Muted: 'off', Headphones: 'headphones', Speakers: 'always' };
const VOICE_WORD_COUNT = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
const VOICE_NAV_MAP = {
  home: 'home', chat: 'chat', projects: 'projects', workbench: 'workbench', settings: 'settings',
  coding: 'workbench', writing: 'workbench', office: 'workbench', money: 'workbench', plans: 'projects',
};

const clock = (at) => {
  const d = at ? new Date(at) : new Date();
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

class ApiError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  return data;
}

/** A trailing piece of the detail marker is not text yet; hide it while the reply is still arriving. */
function hidePartialMarker(raw) {
  const i = raw.lastIndexOf('<');
  if (i < 0) return raw;
  const tail = raw.slice(i);
  return DETAIL_MARKER.startsWith(tail) && tail !== DETAIL_MARKER ? raw.slice(0, i) : raw;
}

function splitReply(raw, streaming) {
  const text = streaming ? hidePartialMarker(raw) : raw;
  if (window.NeonPacer?.splitReply) {
    const { head, detail, hasDetail } = window.NeonPacer.splitReply(text);
    return { head: String(head ?? '').trim(), detail: hasDetail ? String(detail ?? '').trim() : '' };
  }
  const at = text.indexOf(DETAIL_MARKER);
  if (at < 0) return { head: text.trim(), detail: '' };
  return { head: text.slice(0, at).trim(), detail: text.slice(at + DETAIL_MARKER.length).trim() };
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through to the old way */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

// Touching window.localStorage can throw when storage is blocked (private mode, enterprise policy); then the
// refresh resume simply has no memory and the page behaves exactly as it did before the resume existed.
function resumeStorage() {
  try { return window.localStorage; } catch { return null; }
}

export function attach(ctx) {
  const { appState, Beta, renderApp, pushToast, setNeonState, setPersonaLine, syncRunTimerForState, nextMsgId, setPage, paintDictation } = ctx;

  // Refresh resume: read the saved spot once, synchronously, before anything can render. Nothing is written
  // until resumeArmed is true, so the default state of a fresh load can never overwrite the saved spot.
  const storage = resumeStorage();
  const savedResume = readResume(storage);
  let resumeArmed = false;
  // Where this load starts: the saved spot, unless a classic link names the page. Pages that need data stay valid
  // because the project is trusted here and checked once the project list arrives.
  function startSpot() {
    if (classicHashTarget(location.hash) !== null) return { page: 'chat', project: '', tool: '' };
    return resolveResume(savedResume, { projectIds: savedResume?.project ? [savedResume.project] : [], tools: RESUME_TOOLS });
  }

  // Per conversation: the thread the UI draws, plus what the stream needs to stay in step.
  const convs = new Map();
  const S = {
    active: null, // conversation id on screen
    runners: [], // from /chat/state
    modeServer: 'plan_first',
    synced: { thread: null, engine: null, mode: null, private: null }, // what the server last heard, so a redraw never re-sends
    renderTimer: null,
    signedOut: false,
    ready: false,
    uiToRunner: new Map(), // 'local' | runner id | 'auto' -> server runner id
    engineInfo: { tiers: new Map(), router: new Map() }, // /api/engines: tier and Auto-routing quota reading per engine
    engineInfoAt: 0,
    fileInput: null,
    stt: null,
    rec: null,
    micMode: null, // 'dictate' | 'live' | null
    replayAudio: null,
    replayUrl: null,
    eventsEs: null,
  };

  // ---------------------------------------------------------------- speaker & voice prefs
  const voicePrefs = window.NeonSpeaker?.createVoicePrefs({ neonVoice: window.NeonVoice }) ?? null;
  const moodTracker = window.NeonSpeaker?.createMoodTracker?.() ?? null;

  function syncVoiceMode() {
    if (!voicePrefs) return;
    const cur = voicePrefs.get();
    appState.voiceMode = VOICE_MODE_TO_UI[cur.mode] || 'Muted';
  }

  const speaker = voicePrefs && window.NeonSpeaker?.createSpeaker
    ? window.NeonSpeaker.createSpeaker({
        prefs: voicePrefs,
        neonVoice: window.NeonVoice,
        mood: () => moodTracker?.mood(false) ?? '',
        onReveal: () => {},
        onNotice: (reason) => { if (reason) pushToast({ text: reason, kind: 'info', durationMs: 4500 }); },
        onState: (st) => {
          if (st === 'speaking') {
            appState.neonState = 'speaking';
            ctx.stage.setState('speaking');
            syncRunTimerForState('speaking');
            scheduleRender();
          } else if (st === 'idle' && appState.neonState === 'speaking' && !appState.speakingMsgId && !activeConv()?.running) {
            appState.neonState = 'idle';
            ctx.stage.setState('idle');
            syncRunTimerForState('idle');
            scheduleRender();
          }
        },
      })
    : null;

  if (voicePrefs) {
    window.neonVoicePrefs = voicePrefs;
    window.neonVoiceOutputRoute = (r) => voicePrefs.setOutputRoute(r);
    syncVoiceMode();
    voicePrefs.subscribe(() => {
      syncVoiceMode();
      if (!voicePrefs.shouldSpeak()) speaker?.stop({ flush: true });
      scheduleRender();
    });
  }

  // ---------------------------------------------------------------- sample data
  // Chat, Projects, Settings and Home are live. Pages that still show sample data say so, so a made-up number is never mistaken for a real one.
  function markSample() {
    const livePages = new Set(['chat', 'projects', 'settings', 'home', 'workbench']);
    document.body.dataset.liveSample = livePages.has(appState.page) ? 'no' : 'yes';
  }

  // ---------------------------------------------------------------- threads
  function newConv(id, title, extra = {}) {
    const { projectId = null, ...threadExtra } = extra;
    const thread = {
      id, title: title || 'Chat', scopeLabel: projectId ? `Project · ${title || projectId}` : 'Main chat', preview: '', time: '', badge: '', kind: 'run', unread: 0, messages: [],
      ...threadExtra,
    };
    const c = {
      id, projectId, thread, es: null, booted: false, opening: false, lastSeq: 0, seen: new Set(), running: false,
      liveMsg: null, toolCalls: new Map(), streamedTurn: false, streamedAnyText: false,
      spokenHeadLen: 0, spokenHeadClosed: false,
      runnerId: '', retryAt: 0,
    };
    convs.set(id, c);
    return c;
  }

  function threadList() {
    return [...convs.values()].filter((c) => !c.projectId).map((c) => c.thread);
  }

  function ensureProjectConv(pid, name) {
    const id = `proj-${pid}`;
    const existing = convs.get(id);
    if (existing) {
      if (name) {
        existing.thread.title = name;
        existing.thread.scopeLabel = `Project · ${name}`;
      }
      return existing;
    }
    return newConv(id, name || pid, { projectId: pid });
  }

  function labelOf(runnerId) {
    return S.runners.find((r) => r.id === runnerId)?.label || (runnerId && runnerId !== 'neon' ? runnerId : 'Neon');
  }
  const isLocalRunner = (runnerId) => S.runners.find((r) => r.id === runnerId)?.klass === 'local';

  function setPreview(c, text) {
    c.thread.preview = String(text || '').replace(/\s+/g, ' ').slice(0, 90);
    c.thread.time = clock();
  }

  // ---------------------------------------------------------------- rendering
  function scheduleRender() {
    if (S.renderTimer) return;
    S.renderTimer = setTimeout(() => { S.renderTimer = null; renderApp(); }, RENDER_EVERY_MS);
  }

  // ---------------------------------------------------------------- reply parts (cards under a reply)
  // The same parser the classic chat uses: "<<<DETAIL>>>" splits a short spoken head from the detail below it,
  // and the detail turns into plan / draft / checked cards. They are built once per reply and reused on every redraw.
  function parts(m) {
    if (m.role === 'thinking') return thinkingCard(m);
    if (m.role === 'tool') return toolCard(m, copyText);
    if (m.ask) return m.ask.el;
    const info = m.live;
    if (!info || !info.detail) return null;
    if (info.node && info.nodeFor === info.detail) return info.node;
    const wrap = document.createElement('div');
    wrap.className = 'live-parts';
    const RP = window.NeonReplyParts;
    if (!RP?.mount) {
      const pre = document.createElement('div');
      pre.className = 'neon-text';
      pre.textContent = info.detail;
      wrap.append(pre);
    } else {
      const word = window.NeonDocx
        ? async (name, pages) => {
          const blob = new Blob([window.NeonDocx.build(pages)], { type: window.NeonDocx.DOCX_TYPE });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = `${name}.docx`;
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }
        : undefined;
      const mounted = RP.mount(info.detail, m.text, { copy: copyText, word });
      if (mounted.cards?.length) {
        const cards = document.createElement('div');
        cards.className = 'neon-cards';
        cards.append(...mounted.cards);
        wrap.append(cards);
      }
      if (mounted.rest) {
        const details = document.createElement('details');
        details.className = 'neon-detail';
        const summary = document.createElement('summary');
        summary.textContent = 'Read the rest';
        details.append(summary, mounted.rest);
        wrap.append(details);
      }
      if (mounted.ask) wrap.append(mounted.ask);
      if (!wrap.childNodes.length) {
        const pre = document.createElement('div');
        pre.className = 'neon-text';
        pre.textContent = info.detail;
        wrap.append(pre);
      }
    }
    info.node = wrap;
    info.nodeFor = info.detail;
    return wrap;
  }

  // ---------------------------------------------------------------- event -> message
  function push(c, msg) {
    c.thread.messages.push(msg);
    return msg;
  }

  function feedSpokenHead(c, head, done) {
    if (!speaker || !voicePrefs?.shouldSpeak() || !isActive(c)) return;
    if (c.spokenHeadClosed) return;
    if (head.length > c.spokenHeadLen) {
      if (c.spokenHeadLen === 0) speaker.startReply();
      speaker.push(head.slice(c.spokenHeadLen));
      c.spokenHeadLen = head.length;
    }
    if (done) {
      c.spokenHeadClosed = true;
      speaker.finishHead();
    }
  }

  function sealLive(c, { speak = false } = {}) {
    if (c.liveMsg) {
      const { head, detail } = splitReply(c.liveMsg.live.raw, false);
      c.liveMsg.text = head || c.liveMsg.text;
      c.liveMsg.live.detail = detail;
      c.liveMsg.live.streaming = false;
      if (speak) feedSpokenHead(c, c.liveMsg.text, true);
      c.liveMsg = null;
    }
    c.spokenHeadLen = 0;
    c.spokenHeadClosed = false;
  }

  function newReply(c, ev) {
    const runner = ev.actor?.id || c.runnerId;
    return push(c, {
      id: nextMsgId(), role: 'neon', text: '', at: Date.parse(ev.at) || Date.now(),
      engine: labelOf(runner), privateOnly: isLocalRunner(runner),
      meta: '', live: { raw: '', detail: '', streaming: true },
    });
  }

  function addFinishedReply(c, ev, text, blocks) {
    const list = Array.isArray(blocks) && blocks.length ? blocks : [{ type: 'text', text }];
    for (const b of list) {
      if (b.type === 'tool') {
        noteAction(c, ev, { ...b, runId: b.runId || ev.data?.runId, tool: b.name, status: b.status || (b.ok === null ? 'incomplete' : b.ok === false ? 'failed' : 'completed') });
        continue;
      }
      if (b.type === 'thinking') {
        finishThinking(c);
        startThinking(c, nextMsgId(), Date.parse(ev.at) || Date.now()).text = String(b.text || '');
        finishThinking(c);
        continue;
      }
      const raw = String(b.text || '').trim();
      if (!raw) continue;
      const m = newReply(c, ev);
      const { head, detail } = splitReply(raw, false);
      m.text = head || raw;
      m.live = { raw, detail, streaming: false };
    }
    setPreview(c, splitReply(String(text || ''), false).head);
  }

  function noteAction(c, ev, data) {
    return recordTool(c, data, nextMsgId, Date.parse(ev.at) || Date.now());
  }

  function trimOffscreen(c) {
    const list = c.thread.messages;
    if (list.length > OFFSCREEN_MESSAGES) list.splice(0, list.length - OFFSCREEN_MESSAGES);
    const kept = new Set(list);
    for (const [key, m] of c.toolCalls) {
      if (!kept.has(m) && m.tool.status !== 'running') c.toolCalls.delete(key);
    }
    if (c.seen.size > SEEN_KEEP) {
      const keep = [...c.seen].slice(-Math.floor(SEEN_KEEP / 2));
      c.seen = new Set(keep);
    }
  }

  const isActive = (c) => {
    if (!c) return false;
    if (c.projectId) return appState.page === 'projects' && appState.activeProject === c.projectId;
    return c.id === S.active && appState.page !== 'projects';
  };

  function setBusy(c, busy) {
    c.running = busy;
    if (isActive(c) && !busy) {
      appState.runSteps = [];
    }
  }

  function applyEvent(c, ev, { replay = false } = {}) {
    if (c.seen.has(ev.seq)) return;
    c.seen.add(ev.seq);
    c.lastSeq = Math.max(c.lastSeq, Number(ev.seq) || 0);
    const d = ev.data ?? {};
    const face = isActive(c) && !replay;
    const at = Date.parse(ev.at) || Date.now();
    if (face) moodTracker?.see(ev);

    switch (ev.type) {
      case 'message': {
        if (d.role !== 'user' || c.thinkMsg?.text) finishThinking(c);
        if (d.role === 'user') {
          if (face) { speaker?.stop({ flush: true }); stopReplay(); }
          sealLive(c);
          if (!(d.steered && c.running)) { c.streamedTurn = false; c.streamedAnyText = false; }
          if (/^\[Answer to your question "/.test(d.text || '')) break;
          // The message this tab sent shows at once, so the server's copy of it adopts that bubble instead of doubling it.
          const mine = c.thread.messages.find((m) => m.pending && m.text === d.text);
          if (mine) { mine.pending = false; mine.at = at; mine.steered = Boolean(d.steered); }
          else {
            push(c, {
              id: nextMsgId(), role: 'me', text: d.text || '', at, steered: Boolean(d.steered),
              attachments: (d.attachments || []).map((a) => a.name || String(a)),
            });
          }
          setPreview(c, d.text);
        } else if (c.streamedTurn) {
          // Repair dropped tool events and settle the original card even when the result arrived after reply text.
          for (const b of d.blocks || []) {
            if (b.type === 'tool') noteAction(c, ev, { ...b, runId: b.runId || d.runId, tool: b.name, status: b.status || (b.ok === null ? 'incomplete' : b.ok === false ? 'failed' : 'completed') });
          }
          if (c.liveMsg) {
            c.liveMsg.live.raw = c.liveMsg.live.raw || String(d.text || '');
            sealLive(c, { speak: face });
          } else if (!c.streamedAnyText && d.text) {
            addFinishedReply(c, ev, d.text, null);
            if (face) {
              const spoken = splitReply(String(d.text || ''), false).head;
              if (spoken) { c.spokenHeadLen = 0; c.spokenHeadClosed = false; feedSpokenHead(c, spoken, true); }
            }
          }
          c.streamedTurn = false; c.streamedAnyText = false;
          const last = [...c.thread.messages].reverse().find((m) => m.role === 'neon');
          if (last) setPreview(c, last.text);
          if (face) rememberSpoken(last?.text);
        } else {
          // A reply opened from history has no run start before it, so its route is told here instead.
          if (!c.routeLined) pushRouteLine(c, routeLineText({ routeNotice: d.route?.notice }), at);
          addFinishedReply(c, ev, d.text, d.blocks);
          const last = c.thread.messages.filter((m) => m.role === 'neon').at(-1);
          if (face) {
            rememberSpoken(last?.text);
            if (last?.text) { c.spokenHeadLen = 0; c.spokenHeadClosed = false; feedSpokenHead(c, last.text, true); }
          }
        }
        if (d.role !== 'user') c.routeLined = false;
        if (!isActive(c)) c.thread.unread = (c.thread.unread || 0) + 1;
        break;
      }
      case 'message.delta': {
        finishThinking(c);
        c.streamedTurn = true;
        const chunk = String(d.text || '');
        if (!c.liveMsg) {
          if (!chunk.trim()) break; // leading blank lines are not a reply
          c.liveMsg = newReply(c, ev);
          c.spokenHeadLen = 0;
          c.spokenHeadClosed = false;
        }
        c.streamedAnyText = true;
        c.liveMsg.live.raw += chunk;
        const { head, detail } = splitReply(c.liveMsg.live.raw, true);
        c.liveMsg.text = head;
        c.liveMsg.live.detail = detail;
        if (face) {
          const hitDetail = c.liveMsg.live.raw.includes(DETAIL_MARKER);
          feedSpokenHead(c, head, hitDetail);
          setBusyState(c, speaker?.isSpeaking?.() ? 'speaking' : 'working', 'Writing the reply');
        }
        break;
      }
      case 'tool.call': {
        finishThinking(c);
        sealLive(c, { speak: face });
        c.streamedTurn = true;
        noteAction(c, ev, { ...d, status: 'running' });
        if (face) { stepAdd(d.tool || 'tool'); setBusyState(c, 'working', `Using ${d.tool || 'a tool'}`); }
        break;
      }
      case 'tool.result': {
        noteAction(c, ev, d);
        break;
      }
      case 'thought.delta': {
        c.streamedTurn = true;
        sealLive(c, { speak: face });
        if (d.start && c.thinkMsg?.text) finishThinking(c);
        startThinking(c, nextMsgId(), at).text += String(d.text || '');
        if (face) setBusyState(c, 'thinking', 'Thinking');
        break;
      }
      case 'thought.summary': {
        startThinking(c, nextMsgId(), at).text = String(d.summary || '');
        finishThinking(c);
        break;
      }
      case 'plan.set': {
        finishThinking(c);
        const steps = (d.steps || []).map((s) => (typeof s === 'string'
          ? { text: s, done: false }
          : { text: s.text ?? '', done: s.status === 'done' || s.done === true }));
        sealLive(c);
        push(c, { id: nextMsgId(), role: 'neon', text: 'Here is the plan.', at, engine: labelOf(ev.actor?.id), meta: '', cards: { plan: { title: 'Plan', steps } } });
        break;
      }
      case 'ask.question': {
        finishThinking(c);
        sealLive(c);
        const ask = buildAskCard(d, (body) => api('/chat/answer', { method: 'POST', body: {
          askId: d.askId, ...body, ...(c.projectId ? { project: c.projectId } : { conversation: c.id }),
        } }));
        push(c, { id: nextMsgId(), role: 'neon', text: '', at, engine: labelOf(ev.actor?.id), meta: '', asked: d.askId, ask, live: {} });
        if (face) { appState.neonState = 'needs-you'; ctx.stage.setState('needs-you'); }
        break;
      }
      case 'ask.answer': {
        c.thread.messages.find((m) => m.asked === d.askId)?.ask?.settle(d);
        break;
      }
      case 'run.started': {
        sealLive(c);
        if (c.thinkMsg?.text) finishThinking(c);
        startThinking(c, nextMsgId(), at);
        c.streamedTurn = false; c.streamedAnyText = false;
        c.stopping = false; c.failed = false;
        c.runnerId = d.runner || c.runnerId;
        setBusy(c, true);
        if (face) {
          appState.runSteps = [];
          appState.runStartedAt = appState.runStartedAt || Date.now();
          setBusyState(c, 'thinking', `Starting ${labelOf(d.runner)}`);
        }
        // Why this engine, kept in the chat (a toast alone is gone in seconds). Raw reason codes are never shown.
        {
          const line = routeLineText(d);
          pushRouteLine(c, line, at);
          if (face && line) pushToast({ text: line, kind: 'info', durationMs: 6000 });
        }
        c.routeLined = true;
        break;
      }
      case 'run.finished': {
        finishTools(c);
        finishThinking(c);
        sealLive(c);
        c.streamedTurn = false; c.streamedAnyText = false;
        setBusy(c, false);
        if (face) finishRun(c.stopping || c.failed);
        refreshEngineInfo();
        break;
      }
      case 'run.error': {
        finishTools(c);
        finishThinking(c);
        sealLive(c);
        c.streamedTurn = false; c.streamedAnyText = false;
        setBusy(c, false);
        c.failed = true;
        // The server also records the failure as a reply; a second line saying the same thing is noise.
        if (!c.thread.messages.at(-1)?.text?.includes(d.message || '\u0000')) {
          push(c, { id: nextMsgId(), role: 'system-compact', text: `Something went wrong: ${d.message || 'the run failed'}`, at });
        }
        if (face) {
          finishRun(true);
          pushToast({ text: d.message || 'The run failed.', detail: d.diagnostic?.explanation || '', kind: 'need', durationMs: 7000 });
        }
        break;
      }
      case 'session.segment': {
        const note = d.action === 'student'
          ? (d.student ? 'This part of the chat is private: only the private model answers it.' : 'Private mark removed.')
          : (d.action === 'start' ? 'Fresh segment: earlier messages stay visible, but Neon starts from a short brief.' : '');
        if (note) push(c, { id: nextMsgId(), role: 'system-compact', text: note, at });
        break;
      }
      case 'voice.aside': {
        if (face && d.text) speaker?.speakAside(d.text);
        break;
      }
      case 'workspace.open': case 'diagram.set': case 'read.cursor':
      default:
        break;
    }
    if (!isActive(c)) trimOffscreen(c);
    // A conversation that is not on screen keeps its data current, but its streaming (text pieces, tool calls,
    // thinking) changes nothing the person can see. Redrawing the whole page for each piece made the page flicker
    // while a build ran in another chat or project; only the events that move a badge or a status are drawn.
    if (!replay && (face || !QUIET_WHEN_OFFSCREEN.has(ev.type))) scheduleRender();
  }

  // ---------------------------------------------------------------- Neon's face and the run bar
  function rememberSpoken(head) {
    if (!head) return;
    appState.ambientWhisperReply = head;
  }

  function setBusyState(c, state, activity) {
    if (!isActive(c)) return;
    if (appState.neonState !== state) {
      appState.neonState = state;
      ctx.stage.setState(state);
    }
    syncRunTimerForState(state, activity);
    if (activity) appState.runActivity = activity;
    appState.runHeartbeatAt = Date.now();
  }

  function stepAdd(tool) {
    const steps = appState.runSteps || (appState.runSteps = []);
    steps.push({ id: `rs-${Date.now()}-${steps.length}`, label: tool, status: 'running' });
    while (steps.length > MAX_STEPS) steps.shift();
    appState.runStepIdx = steps.length - 1;
  }

  function finishRun(wasStopped) {
    const last = activeConv()?.thread.messages.filter((m) => m.role === 'neon').at(-1);
    const speakingAloud = !wasStopped && Boolean(speaker?.isSpeaking?.() || speaker?.pending?.());
    appState.neonState = wasStopped ? 'idle' : ((speakingAloud || last?.text) ? 'speaking' : 'idle');
    ctx.stage.setState(appState.neonState);
    syncRunTimerForState(appState.neonState === 'speaking' ? 'speaking' : 'idle');
    if (last?.text) setPersonaLine(last.text);
    // When muted (pose only, no audio), settle back to idle after a short beat; when speaking aloud, speaker.onState('idle') settles it.
    if (appState.neonState === 'speaking' && !speakingAloud) {
      setTimeout(() => {
        if (appState.neonState === 'speaking' && !appState.speakingMsgId && !speaker?.isSpeaking?.()) {
          appState.neonState = 'idle';
          ctx.stage.setState('idle');
          scheduleRender();
        }
      }, 2500);
    }
  }

  // ---------------------------------------------------------------- opening a conversation
  async function openConv(c) {
    if (c.opening) return;
    if (c.booted) return;
    if (c.retryAt && Date.now() < c.retryAt) return;
    c.opening = true;
    try {
      const q = c.projectId
        ? `project=${encodeURIComponent(c.projectId)}`
        : `conversation=${encodeURIComponent(c.id)}`;
      const state = await api(`/chat/state?${q}`);
      if ((!c.projectId && isActive(c)) || !S.runners.length) applyServerState(state, c);
      const { events } = await api(`/sessions/${encodeURIComponent(c.id)}/tail?n=500`);
      c.thread.messages.length = 0;
      c.thinkMsg = null;
      c.toolCalls = new Map();
      c.seen = new Set(); c.lastSeq = 0;
      for (const ev of events) applyEvent(c, ev, { replay: true });
      c.running = Boolean(state.running);
      if (!c.running) finishThinking(c);
      c.runnerId = state.current?.model || state.runner || c.runnerId;
      c.booted = true;
      const last = [...c.thread.messages].reverse().find((m) => m.role === 'neon');
      if (last) { setPreview(c, last.text); if (isActive(c)) rememberSpoken(last.text); }
    } catch (err) {
      c.retryAt = Date.now() + 5000;
      c.opening = false;
      handleError(err, 'Could not open this chat');
      return;
    }
    c.opening = false;
    openStream(c);
    if (isActive(c)) {
      if (c.lastSeq) api(`/sessions/${encodeURIComponent(c.id)}/read`, { method: 'POST', body: { upTo: c.lastSeq } }).catch(() => {});
      if (c.running) setBusyState(c, 'thinking', 'Working');
      else if (appState.neonState === 'thinking' || appState.neonState === 'working') { appState.neonState = 'idle'; ctx.stage.setState('idle'); syncRunTimerForState('idle'); }
      renderApp();
    } else {
      redrawAfterOpening();
    }
  }

  // Chats opened in the background (twenty or more at start) share one redraw once they stop arriving. A redraw each
  // rebuilt the whole page about once a second and froze it.
  let openedTimer = null;
  function redrawAfterOpening() {
    clearTimeout(openedTimer);
    openedTimer = setTimeout(quietRender, 400);
  }

  function openStream(c) {
    if (c.es) return;
    const es = new EventSource(`/sessions/${encodeURIComponent(c.id)}/stream?since=${c.lastSeq}`);
    c.es = es;
    for (const t of SESSION_EVENTS) {
      es.addEventListener(t, (m) => {
        let ev;
        try { ev = JSON.parse(m.data); } catch { return; }
        applyEvent(c, ev);
      });
    }
    // EventSource reconnects by itself; it asks again from the same ?since, and the seen-set drops anything it already has.
  }

  function applyServerState(state, c) {
    S.runners = state.runners || S.runners;
    S.modeServer = state.mode || S.modeServer;
    rebuildEngines();
    if (!isActive(c)) return;
    // Take the server's choice for this conversation unless the person has just changed it in this tab.
    const pick = state.pick?.runner;
    appState.selectedEngine = uiIdFor(pick) || 'auto';
    appState.privateMode = Boolean(state.localOnly) || appState.selectedEngine === 'local';
    if (appState.privateMode) appState.selectedEngine = S.uiToRunner.has('local') ? 'local' : appState.selectedEngine;
    appState.chatMode = state.mode === 'direct_action' ? 'build' : 'plan';
    S.synced = { thread: c.id, engine: appState.selectedEngine, mode: appState.chatMode, private: appState.privateMode };
  }

  // One quiet line in the transcript, skipped when it repeats the line just above it.
  function pushRouteLine(c, text, at) {
    if (!text || c.lastRouteText === text) return;
    c.lastRouteText = text;
    push(c, { id: nextMsgId(), role: 'system-compact', text, at });
  }

  // "Cloud engine", plus what Auto routing currently knows about its plan when the server has told us.
  function cloudSub(runnerId) {
    const line = engineQuotaLine({ tier: S.engineInfo.tiers.get(runnerId) || 'frontier' }, S.engineInfo.router.get(runnerId));
    return line?.short ? `Cloud engine · ${line.short}` : 'Cloud engine';
  }

  // The picker's quota hints come from /api/engines. Asked at start, every few minutes, and after a run ends.
  async function refreshEngineInfo({ force = false } = {}) {
    if (!force && Date.now() - S.engineInfoAt < 5000) return;
    S.engineInfoAt = Date.now();
    try {
      const data = await api('/api/engines');
      S.engineInfo = {
        tiers: new Map((data.engines || []).map((e) => [e.id, e.tier])),
        router: new Map((data.router || []).map((r) => [r.id, r])),
      };
      if (S.runners.length) { rebuildEngines(); quietRender(); }
    } catch { /* the picker keeps its plain "Cloud engine" text */ }
  }

  // The engine menu is the real list of engines the server can run, with the first local one standing in for "Private".
  function rebuildEngines() {
    S.uiToRunner = new Map([['auto', 'auto']]);
    const options = [{ id: 'auto', label: 'Auto · Neon', short: 'Auto', sub: 'Neon picks the engine for each message', kind: 'run' }];
    let localTaken = false;
    for (const r of S.runners) {
      let id = r.id;
      if (r.klass === 'local' && !localTaken) { id = 'local'; localTaken = true; }
      S.uiToRunner.set(id, r.id);
      options.push({
        id, label: r.label || r.id, short: (r.label || r.id).split(/\s+/)[0],
        sub: r.ok === false ? (r.reason || 'unavailable') : (r.klass === 'local' ? 'Runs on this lab — private' : cloudSub(r.id)),
        kind: r.klass === 'local' ? 'need' : 'accent', disabled: r.ok === false,
      });
    }
    Beta.ENGINE_OPTIONS.splice(0, Beta.ENGINE_OPTIONS.length, ...options);
  }

  function uiIdFor(runnerId) {
    if (!runnerId || runnerId === 'auto') return 'auto';
    for (const [ui, real] of S.uiToRunner) if (real === runnerId) return ui;
    return 'auto';
  }

  // ---------------------------------------------------------------- errors
  function handleError(err, what) {
    if (err?.status === 401) {
      if (!S.signedOut) {
        S.signedOut = true;
        pushToast({ text: 'Signed out. Reload the page to sign in again.', kind: 'need', durationMs: 9000 });
      }
      return;
    }
    pushToast({ text: `${what}: ${err?.message || err}`, kind: 'need', durationMs: 6000 });
  }

  // ---------------------------------------------------------------- attachments (/chat/upload)
  function revokePreview(att) {
    if (att?.previewUrl && String(att.previewUrl).startsWith('blob:')) {
      try { URL.revokeObjectURL(att.previewUrl); } catch { /* already gone */ }
      att.previewUrl = null;
    }
  }

  function pickDesktopFiles() {
    if (!S.fileInput) {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.multiple = true;
      inp.hidden = true;
      inp.setAttribute('data-live-file-input', 'true');
      inp.addEventListener('change', () => {
        if (inp.files?.length) uploadFiles(inp.files);
        inp.value = '';
      });
      document.body.append(inp);
      S.fileInput = inp;
    }
    S.fileInput.click();
  }

  // The project whose chat the message box is talking to right now, or null when it is the main chat.
  function projectChatTarget() {
    if (appState.page === 'projects' && appState.scopeOverride !== 'main' && appState.activeProject) return appState.activeProject;
    return null;
  }

  // PNG and JPEG screenshots over the server's limit are redrawn as a JPEG that fits. Anything else is returned as it is.
  async function shrinkImage(file) {
    if (!file || !/^image\/(png|jpeg|webp)$/i.test(file.type || '') || file.size <= IMAGE_SHRINK_ABOVE) return file;
    if (typeof createImageBitmap !== 'function') return file;
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(file);
      for (const [scale, quality] of IMAGE_SHRINK_STEPS) {
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const g = canvas.getContext('2d');
        g.fillStyle = '#ffffff'; // JPEG has no transparency
        g.fillRect(0, 0, w, h);
        g.drawImage(bitmap, 0, 0, w, h);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= IMAGE_SHRINK_ABOVE) {
          const base = String(file.name || 'image').replace(/\.[^./\\]+$/, '') || 'image';
          return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
        }
      }
    } catch { /* the picture could not be decoded; the server then gives its own clear error */ } finally {
      try { bitmap?.close?.(); } catch { /* already closed */ }
    }
    return file;
  }

  async function uploadOne(item) {
    const convId = item.conversationId || S.active || 'main';
    const target = item.projectId ? `project=${encodeURIComponent(item.projectId)}` : `conversation=${encodeURIComponent(convId)}`;
    try {
      const smaller = await shrinkImage(item.file);
      if (smaller !== item.file) {
        item.file = smaller;
        item.name = smaller.name;
        if (item.previewUrl) { revokePreview(item); item.previewUrl = URL.createObjectURL(smaller); }
        renderApp();
      }
      const res = await fetch(
        `/chat/upload?name=${encodeURIComponent(item.name)}&${target}`,
        {
          method: 'POST',
          headers: { 'content-type': item.file.type || 'application/octet-stream' },
          body: item.file,
          cache: 'no-store',
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(data.error || `Upload failed (${res.status})`, res.status, data);
      item.serverId = data.id;
      item.kind = data.kind === 'image' ? 'image' : 'doc';
      item.size = `${Math.max(1, Math.round((data.size || item.file.size || 0) / 1024))} KB`;
      item.status = 'ready';
      item.progress = 100;
      item.error = '';
      item.file = null;
    } catch (err) {
      item.status = 'error';
      item.progress = 0;
      item.error = err?.message || 'Upload failed';
      handleError(err, `Could not attach ${item.name}`);
    }
    renderApp();
  }

  function uploadFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => f && f.size !== undefined);
    if (!files.length) return;
    for (const f of files) {
      if ((appState.attachments || []).length >= MAX_ATTACHMENTS) {
        pushToast({ text: `At most ${MAX_ATTACHMENTS} files per message.`, kind: 'need', durationMs: 3600 });
        break;
      }
      const isImg = (f.type || '').startsWith('image/');
      const name = f.name || (isImg ? 'pasted-image.png' : 'file');
      const item = {
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        kind: isImg ? 'image' : 'doc',
        size: `${Math.max(1, Math.round((f.size || 0) / 1024))} KB`,
        status: 'uploading',
        progress: 25,
        error: '',
        previewUrl: isImg ? URL.createObjectURL(f) : null,
        file: f,
        serverId: null,
        conversationId: S.active || 'main',
        projectId: projectChatTarget(),
      };
      appState.attachments.push(item);
      uploadOne(item);
    }
    renderApp();
  }

  function retryAttachment(att) {
    if (!att || !att.file) {
      pushToast({ text: 'Pick the file again to retry upload.', kind: 'info', durationMs: 3000 });
      return;
    }
    att.status = 'uploading';
    att.progress = 25;
    att.error = '';
    renderApp();
    uploadOne(att);
  }

  function removeAttachment(id) {
    const idx = (appState.attachments || []).findIndex((a) => a.id === id);
    if (idx >= 0) {
      revokePreview(appState.attachments[idx]);
      appState.attachments.splice(idx, 1);
      renderApp();
    }
  }

  // ---------------------------------------------------------------- voice replay, STT & voice commands
  function releaseReplayAudio() {
    if (S.replayUrl) {
      try { URL.revokeObjectURL(S.replayUrl); } catch { /* already gone */ }
      S.replayUrl = null;
    }
    S.replayAudio = null;
  }

  function stopReplay() {
    if (S.replayAudio) {
      try { S.replayAudio.pause(); } catch { /* already stopped */ }
    }
    releaseReplayAudio();
    try { window.speechSynthesis?.cancel?.(); } catch { /* ignore */ }
    if (appState.speakingMsgId) {
      appState.speakingMsgId = null;
    }
  }

  async function speakOneShot(text, { msgId = null } = {}) {
    const clean = (window.NeonSpeaker?.cleanForSpeech ? window.NeonSpeaker.cleanForSpeech(text) : String(text || '')).trim();
    if (!clean) return false;
    speaker?.stop({ flush: true });
    stopReplay();
    if (msgId) appState.speakingMsgId = msgId;
    appState.neonState = 'speaking';
    ctx.stage.setState('speaking');
    syncRunTimerForState('speaking');
    renderApp();

    const finish = () => {
      if (msgId && appState.speakingMsgId === msgId) appState.speakingMsgId = null;
      if (!appState.speakingMsgId && appState.neonState === 'speaking' && !speaker?.isSpeaking?.()) {
        appState.neonState = activeConv()?.running ? 'working' : 'idle';
        ctx.stage.setState(appState.neonState);
        syncRunTimerForState(appState.neonState);
      }
      renderApp();
    };

    try {
      const r = await fetch('/api/voice/speak', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: clean.slice(0, 4000) }),
      });
      if (r.ok && /^audio\//.test(r.headers.get('content-type') || '')) {
        const url = URL.createObjectURL(await r.blob());
        const clip = new Audio(url);
        S.replayAudio = clip;
        S.replayUrl = url;
        const cleanup = () => {
          if (S.replayAudio === clip) releaseReplayAudio();
          else { try { URL.revokeObjectURL(url); } catch { /* gone */ } }
          finish();
        };
        clip.addEventListener('ended', cleanup, { once: true });
        clip.addEventListener('error', cleanup, { once: true });
        try {
          await clip.play();
          return true;
        } catch {
          if (S.replayAudio === clip) releaseReplayAudio();
          else { try { URL.revokeObjectURL(url); } catch { /* gone */ } }
        }
      }
    } catch { /* fall through to browser speech */ }

    if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
      try {
        window.speechSynthesis.cancel();
        const u = new window.SpeechSynthesisUtterance(clean);
        u.onend = finish;
        u.onerror = finish;
        window.speechSynthesis.speak(u);
        return true;
      } catch { /* fall through */ }
    }
    finish();
    return false;
  }

  function replayMessage(msg) {
    if (!msg?.text) return;
    if (appState.speakingMsgId === msg.id) {
      stopReplay();
      appState.neonState = activeConv()?.running ? 'working' : 'idle';
      ctx.stage.setState(appState.neonState);
      syncRunTimerForState(appState.neonState);
      renderApp();
      return;
    }
    speakOneShot(msg.text, { msgId: msg.id });
  }

  function cycleVoiceRoute() {
    if (!voicePrefs) return;
    const modes = voicePrefs.availableModes();
    const cur = voicePrefs.get().mode;
    const next = modes[(modes.indexOf(cur) + 1) % modes.length];
    voicePrefs.setMode(next);
    const uiMode = VOICE_MODE_TO_UI[next] || 'Muted';
    const line = uiMode === 'Muted'
      ? 'Voice replies muted — text-only until you switch it back.'
      : `Voice replies routed to ${uiMode}.`;
    pushToast({ text: line, kind: 'info', durationMs: 2600 });
    setPersonaLine(line);
    renderApp();
  }

  function stopMic() {
    if (S.stt) { try { S.stt.stop(); } catch { /* ignore */ } S.stt = null; }
    if (S.rec) { try { S.rec.stop(); } catch { /* ignore */ } S.rec = null; }
    S.micMode = null;
    appState.dictating = false;
    appState.liveTalk = false;
    appState.liveTalkHeard = '';
  }

  function stopVoice() {
    speaker?.stop({ flush: true });
    stopReplay();
    stopMic();
  }

  function lastNeonMessage() {
    const list = activeConv()?.thread?.messages || [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].role === 'neon') return list[i];
    }
    return null;
  }

  async function runVoiceUiCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return false;
    switch (cmd.action) {
      case 'nav': {
        const target = VOICE_NAV_MAP[String(cmd.view || '').toLowerCase()];
        if (!target) return false;
        setPage(target);
        return true;
      }
      case 'project': {
        if (!cmd.id) return false;
        appState.activeProject = cmd.id;
        setPage('projects');
        projects.loadProject(cmd.id);
        return true;
      }
      case 'pick': {
        const ui = uiIdFor(cmd.runner);
        if (!ui) return false;
        appState.selectedEngine = ui;
        appState.privateMode = ui === 'local';
        renderApp();
        return true;
      }
      case 'send': {
        const ta = document.querySelector('.composer-input');
        const txt = (ta ? ta.value : appState.dictationDraft || '').trim();
        if (!txt) return false;
        if (ta) ta.value = '';
        appState.dictationDraft = '';
        await send(txt, { fromVoiceControl: true });
        return true;
      }
      case 'clear': {
        appState.dictationDraft = '';
        paintDictation?.();
        renderApp();
        return true;
      }
      case 'cancel': {
        if (!activeConv()?.running) return false;
        await cancel();
        return true;
      }
      case 'new_chat': {
        await send('/new', { fromVoiceControl: true });
        return true;
      }
      case 'polish':
        return polishDraft();
      case 'scroll': {
        const el = document.querySelector('.chat-feed, .mob-chat-feed, .ambient-compact-cards');
        if (!el) return false;
        const page = Math.max(120, Math.round((el.clientHeight || 600) * 0.8));
        if (cmd.dir === 'top') el.scrollTo({ top: 0, behavior: 'smooth' });
        else if (cmd.dir === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        else el.scrollBy({ top: cmd.dir === 'up' ? -page : page, behavior: 'smooth' });
        return true;
      }
      case 'read_last': {
        const last = lastNeonMessage();
        return last?.text ? speakOneShot(last.text, { msgId: last.id }) : false;
      }
      case 'read_rest': {
        const last = lastNeonMessage();
        const detail = last?.live?.detail || '';
        return detail ? speakOneShot(detail, { msgId: last.id }) : false;
      }
      default:
        return false;
    }
  }

  async function finishDictation({ base = '', heard = '', liveTalk = false } = {}) {
    const said = String(heard || '').trim();
    if (!said) return;
    const stillHeard = () => !liveTalk && appState.dictationDraft === base + said;
    let hint = '';
    try {
      const out = await api('/api/voice/command', { method: 'POST', body: { text: said, ...(S.active ? { scopeId: S.active } : {}) } });
      if (out?.handled) {
        if (stillHeard()) { appState.dictationDraft = base; paintDictation?.(); }
        let acted = true;
        if (out.ui) acted = await runVoiceUiCommand(out.ui);
        if (out.ask || (acted === false && out.ui && /^read_/.test(out.ui.action))) {
          await speakOneShot(out.ask ? out.reply : 'There is nothing to read yet.');
        } else if (out.reply && !out.quiet) {
          pushToast({ text: out.reply, kind: 'info', durationMs: 3200 });
          setPersonaLine(out.reply);
        }
        renderApp();
        return;
      }
      hint = out?.hint ? String(out.hint) : '';
      if (hint) {
        appState.voiceHint = hint;
        pushToast({ text: hint, kind: 'info', durationMs: 4200 });
      }
    } catch { /* server unavailable: keep words */ }

    let cleaned = said;
    try {
      const out = await api('/api/voice/clean', { method: 'POST', body: { text: said } });
      if (out?.text) cleaned = out.text;
    } catch { /* keep raw words */ }

    if (liveTalk) {
      await send(cleaned, { fromVoiceControl: true });
      return;
    }

    if (stillHeard()) {
      appState.dictationDraft = base + cleaned;
      appState.dictationCleaned = true;
      paintDictation?.();
      renderApp();
    }

    let wantPolish = false;
    try { wantPolish = localStorage.getItem('neon.dictation.polish') === 'on'; } catch { /* ignore */ }
    if (wantPolish && VOICE_WORD_COUNT(said) >= 12) {
      const rulesValue = base + cleaned;
      try {
        const p = await api('/api/voice/clean', { method: 'POST', body: { text: said, polish: true } });
        if (p?.polished && p.text && appState.dictationDraft === rulesValue) {
          appState.dictationDraft = base + p.text;
          paintDictation?.();
          pushToast({ text: 'Grammar checked on your local GPU.', kind: 'run', durationMs: 2600 });
          renderApp();
        }
      } catch { /* ignore */ }
    }
  }

  async function polishDraft() {
    const inp = document.querySelector('.composer-input');
    const before = (inp ? inp.value : appState.dictationDraft || '').trim();
    if (!before) return false;
    try {
      const out = await api('/api/voice/clean', { method: 'POST', body: { text: before, polish: true } });
      const cur = (document.querySelector('.composer-input')?.value ?? appState.dictationDraft ?? '').trim();
      if (out?.text && cur === before) {
        appState.dictationDraft = out.text;
        appState.dictationCleaned = true;
        paintDictation?.();
        pushToast({ text: out.polished ? 'Draft polished on local GPU.' : 'Draft cleaned.', kind: 'run', durationMs: 2600 });
        renderApp();
        return Boolean(out.polished);
      }
    } catch (err) {
      handleError(err, 'Could not polish draft');
    }
    return false;
  }

  async function toggleMic({ liveTalk = false } = {}) {
    if (S.stt || S.rec) {
      stopMic();
      appState.neonState = activeConv()?.running ? 'working' : 'idle';
      ctx.stage.setState(appState.neonState);
      syncRunTimerForState(appState.neonState);
      renderApp();
      return;
    }

    speaker?.stop({ flush: true });
    stopReplay();

    const inp = document.querySelector('.composer-input');
    const curVal = inp ? inp.value : (appState.dictationDraft || '');
    const base = !liveTalk && curVal ? curVal.replace(/\s*$/, ' ') : '';
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;

    const enterListening = () => {
      S.micMode = liveTalk ? 'live' : 'dictate';
      appState.dictating = !liveTalk;
      appState.liveTalk = liveTalk;
      appState.liveTalkHeard = '';
      appState.voiceHint = '';
      appState.neonState = 'listening';
      ctx.stage.setState('listening');
      syncRunTimerForState('listening');
      setPersonaLine(liveTalk ? 'Listening — say a command or ask Neon.' : 'Listening — speak into the box.');
      renderApp();
    };

    const leaveListening = () => {
      S.stt = null;
      S.rec = null;
      S.micMode = null;
      appState.dictating = false;
      appState.liveTalk = false;
      appState.liveTalkHeard = '';
      appState.neonState = activeConv()?.running ? 'working' : 'idle';
      ctx.stage.setState(appState.neonState);
      syncRunTimerForState(appState.neonState);
      renderApp();
    };

    const onPartial = (t) => {
      if (liveTalk) {
        appState.liveTalkHeard = t;
        const el = document.querySelector('.vc-heard');
        if (el) el.textContent = t || 'Listening…';
      } else {
        appState.dictationDraft = base + t;
        paintDictation?.();
      }
    };

    const startBrowserRec = () => {
      if (!Rec) {
        leaveListening();
        pushToast({ text: 'No speech recognition available in this browser.', kind: 'need', durationMs: 4200 });
        return;
      }
      enterListening();
      const rec = new Rec();
      rec.interimResults = true;
      rec.continuous = false;
      rec.lang = navigator.language || 'en-US';
      let heard = '';
      rec.onresult = (ev) => {
        heard = [...ev.results].map((r) => r[0].transcript).join(' ').trim();
        onPartial(heard);
      };
      rec.onerror = (ev) => {
        const msg = ev.error === 'not-allowed' || ev.error === 'service-not-allowed'
          ? 'Microphone blocked for this page. Allow it in site settings and try again.'
          : ev.error === 'no-speech'
            ? 'Did not hear anything. Tap the mic and speak.'
            : `Voice input failed (${ev.error}).`;
        pushToast({ text: msg, kind: 'need', durationMs: 4200 });
      };
      rec.onend = () => {
        leaveListening();
        if (heard) finishDictation({ base, heard, liveTalk });
      };
      S.rec = rec;
      try {
        rec.start();
      } catch (e) {
        leaveListening();
        pushToast({ text: `Voice input failed: ${e.message}`, kind: 'need', durationMs: 4200 });
      }
    };

    const hasServerStt = window.NeonVoiceStt && await window.NeonVoiceStt.available();
    if (hasServerStt) {
      enterListening();
      let autoStop = true;
      try { autoStop = localStorage.getItem('neon.mic.autostop') !== 'off'; } catch { /* ignore */ }
      S.stt = window.NeonVoiceStt.start({
        autoStop,
        onText: onPartial,
        onEnd: (t) => {
          leaveListening();
          if (t) finishDictation({ base, heard: t, liveTalk });
        },
        onError: ({ code, message }) => {
          leaveListening();
          if (code === 'blocked') {
            pushToast({ text: 'Microphone blocked for this page. Allow it in site settings and try again.', kind: 'need', durationMs: 4200 });
            return;
          }
          if (Rec) {
            pushToast({ text: "Neon's speech service is unreachable; using browser mic.", kind: 'info', durationMs: 3200 });
            startBrowserRec();
            return;
          }
          pushToast({ text: message || 'Voice input failed.', kind: 'need', durationMs: 4200 });
        },
      });
      return;
    }

    if (Rec) {
      startBrowserRec();
      return;
    }
    pushToast({ text: "No speech recognition in this browser and Neon's speech service is unavailable.", kind: 'need', durationMs: 4500 });
  }

  function listenServerEvents() {
    if (S.eventsEs || typeof EventSource !== 'function') return;
    let listenVoiceEverywhere = false;
    try { listenVoiceEverywhere = localStorage.getItem('neon.voice.listen') === 'all'; } catch { /* default */ }
    const es = new EventSource('/api/events');
    S.eventsEs = es;
    es.addEventListener('plan', (ev) => {
      try { projects.onPlanEvent(JSON.parse(ev.data)); } catch { /* ignore malformed */ }
    });
    es.addEventListener('job', (ev) => {
      try { projects.onJobEvent(JSON.parse(ev.data)); } catch { /* ignore malformed */ }
      home.onJobEvent();
    });
    es.addEventListener('job_delta', (ev) => {
      try { projects.onJobDelta(JSON.parse(ev.data)); } catch { /* ignore malformed */ }
    });
    es.addEventListener('ops_approval', (ev) => {
      try { projects.onOpsApprovalEvent(JSON.parse(ev.data)); } catch { /* ignore malformed */ }
      home.refresh();
    });
    es.addEventListener('ui.command', (ev) => {
      if (!window.NeonApp && !listenVoiceEverywhere) return;
      let cmd = null;
      try { cmd = JSON.parse(ev.data); } catch { return; }
      runVoiceUiCommand(cmd).catch(() => {});
    });
  }

  // ---------------------------------------------------------------- what the UI asks for
  function activeConv() {
    const pid = projectChatTarget();
    if (pid) {
      const pc = convs.get(`proj-${pid}`);
      if (pc) return pc;
    }
    return convs.get(S.active);
  }

  async function sendToConv(c, text, { attachments = [], names = [], localOnly = false, engine = null } = {}) {
    if (!c) return;
    const cleanText = String(text || '').trim();
    if (!cleanText && !attachments.length) return;
    const busy = c.running;
    const pending = {
      id: nextMsgId(), role: 'me', text: cleanText, at: Date.now(), pending: true, attachments: names,
      privateOnly: Boolean(localOnly || appState.privateMode),
    };
    push(c, pending);
    setPreview(c, cleanText || names.join(', '));
    const runner = engine ? (S.uiToRunner.get(engine) || engine) : localOnly ? (S.uiToRunner.get('local') || 'auto') : (S.uiToRunner.get(appState.selectedEngine) || 'auto');
    const body = {
      text: cleanText,
      runner,
      mode: appState.chatMode === 'build' ? 'direct_action' : 'plan_first',
      ...(c.projectId ? { project: c.projectId } : { conversation: c.id }),
      ...(attachments.length ? { attachments } : {}),
      ...(busy ? { delivery: appState.deliveryMode === 'queue' ? 'queue' : 'steer' } : {}),
    };
    if (!busy) {
      c.running = true;
      startThinking(c, nextMsgId());
      setBusyState(c, 'thinking', 'Starting');
    }
    renderApp();
    try {
      const res = await api('/chat/send', { method: 'POST', body });
      if (res.steered) pushToast({ text: res.delivery === 'queue' ? 'Queued for after this turn.' : 'Sent into the running turn.', kind: 'info', durationMs: 2400 });
    } catch (err) {
      pending.pending = false;
      pending.failed = true;
      pending.failReason = err.message || 'Failed to send';
      if (!busy) {
        c.running = false;
        finishThinking(c);
        finishRun(true);
      }
      handleError(err, 'Could not send');
      renderApp();
    }
  }

  // Hands over the ready attachments that belong to this chat and leaves the rest in the tray.
  // Returns null when a file is still uploading, so the caller waits.
  function takeAttachments(belongs) {
    const pendingAtts = appState.attachments || [];
    if (pendingAtts.some((a) => a.status === 'uploading' && belongs(a))) {
      pushToast({ text: 'Wait for the upload to finish before sending.', kind: 'info', durationMs: 2600 });
      return null;
    }
    const mine = pendingAtts.filter(belongs);
    const ready = mine.filter((a) => a.status !== 'error' && a.serverId);
    const elsewhere = pendingAtts.filter((a) => !belongs(a) && a.status !== 'error' && a.serverId);
    for (const a of mine) revokePreview(a);
    appState.attachments = pendingAtts.filter((a) => !belongs(a));
    if (elsewhere.length) {
      pushToast({ text: `${elsewhere.length} attached file${elsewhere.length === 1 ? ' belongs' : 's belong'} to another chat and stay in the tray.`, kind: 'info', durationMs: 4200 });
    }
    return { attachments: ready.map((a) => a.serverId), names: ready.map((a) => a.name) };
  }

  async function send(text, { fromVoiceControl = false } = {}) {
    const pid = projectChatTarget();
    if (pid) {
      // The phone shows the project chat as a tab; a desktop or tablet has it in a card of its own.
      if (appState.device === 'mobile' && appState.projectTab !== 'chat') appState.projectTab = 'chat';
      const taken = takeAttachments((a) => a.projectId === pid);
      if (!taken) return;
      const cleanProjectText = String(text || '').trim();
      if (!cleanProjectText && !taken.attachments.length) return;
      await projects.sendChat(pid, cleanProjectText, taken);
      return;
    }
    const c = convs.get(S.active);
    if (!c) return;
    const taken = takeAttachments((a) => !a.projectId);
    if (!taken) return;
    const cleanText = String(text || '').trim();
    if (!cleanText && !taken.attachments.length) return;
    await sendToConv(c, cleanText, taken);
  }

  async function cancelConv(c) {
    if (!c) return;
    c.stopping = true;
    const q = c.projectId
      ? `project=${encodeURIComponent(c.projectId)}`
      : `conversation=${encodeURIComponent(c.id)}`;
    try { await api(`/chat/cancel?${q}`, { method: 'POST' }); } catch (err) { handleError(err, 'Could not stop'); }
  }

  async function cancel() {
    await cancelConv(activeConv());
  }

  // Background refreshes redraw through this, so they wait for a pause in typing instead of rebuilding the page mid-sentence.
  const { quietRender } = createQuietRender(scheduleRender);

  const projects = createProjectsAdapter({
    appState,
    api,
    handleError,
    pushToast,
    renderApp,
    scheduleRender,
    quietRender,
    setPersonaLine,
    ensureProjectConv,
    openProjectConv: async (pid) => {
      const proj = (appState.projects || []).find((p) => p.id === pid);
      const c = ensureProjectConv(pid, proj?.name || pid);
      await openConv(c);
      return c;
    },
    sendProjectConv: async (pid, text, files = {}) => {
      const proj = (appState.projects || []).find((p) => p.id === pid);
      const c = ensureProjectConv(pid, proj?.name || pid);
      await sendToConv(c, text, { localOnly: Boolean(proj?.localOnly), attachments: files.attachments || [], names: files.names || [], engine: files.engine || null });
    },
    cancelProjectConv: async (pid) => {
      const c = convs.get(`proj-${pid}`);
      await cancelConv(c);
    },
    isProjectConvRunning: (pid) => Boolean(convs.get(`proj-${pid}`)?.running),
  });

  // A fresh chat that is private (local model only) from its first message. The Settings rotate walkthrough uses it.
  async function startLocalChat(title, text) {
    try {
      const made = await api('/chat/conversations', { method: 'POST', body: {} });
      const conv = made.conversation;
      if (!conv?.id) throw new Error('The server did not return a chat id.');
      await api(`/api/sessions/${encodeURIComponent(conv.id)}/prefs`, { method: 'POST', body: { localOnly: true } });
      let c = convs.get(conv.id);
      if (!c) {
        c = newConv(conv.id, title || conv.title || 'Local chat', { scopeLabel: 'Chat' });
        appState.threads.unshift(c.thread);
      }
      c.thread.title = title || c.thread.title;
      await openConv(c);
      select(c.id);
      setPage('chat');
      await sendToConv(c, text, { localOnly: true });
    } catch (err) { handleError(err, 'Could not start the local chat'); }
  }

  const settings = createSettingsAdapter({
    appState,
    api,
    handleError,
    pushToast,
    renderApp,
    scheduleRender,
    quietRender,
    startLocalChat,
  });

  const workbench = createWorkbenchAdapter({
    appState,
    api,
    handleError,
    pushToast,
    renderApp,
    scheduleRender,
    setPage,
    savePreviewUrl: (pid, url, direct) => projects.savePreviewUrl(pid, url, direct),
  });

  const home = createHomeAdapter({
    appState,
    api,
    handleError,
    pushToast,
    renderApp,
    scheduleRender,
    quietRender,
    setPage,
    setPersonaLine,
    onOpsChanged: () => projects.refreshOps(),
    uiConfig: () => workbench.ui(),
  });

  async function newChat() {
    try {
      const made = await api('/chat/conversations', { method: 'POST', body: {} });
      const conv = made.conversation;
      if (!conv?.id) throw new Error('The server did not return a chat id.');
      let c = convs.get(conv.id);
      if (!c) {
        c = newConv(conv.id, conv.title || 'New chat', { scopeLabel: 'Chat' });
        appState.threads.unshift(c.thread);
      }
      select(c.id);
      renderApp();
    } catch (err) { handleError(err, 'Could not start a chat'); }
  }

  function select(id) {
    const c = convs.get(id);
    if (!c) return;
    if (S.active && S.active !== id) {
      speaker?.stop({ flush: true });
      stopReplay();
    }
    S.active = id;
    c.thread.unread = 0;
    appState.activeThread = id;
    appState.messages = c.thread.messages;
    S.synced.thread = id;
    if (!c.booted) openConv(c);
    else {
      api(`/chat/state?conversation=${encodeURIComponent(id)}`).then((st) => { applyServerState(st, c); renderApp(); }).catch(() => {});
    }
    if (c.lastSeq) api(`/sessions/${encodeURIComponent(id)}/read`, { method: 'POST', body: { upTo: c.lastSeq } }).catch(() => {});
  }

  // The pointer or keyboard focus has reached a page's tab: start loading what that page shows, so it opens complete in
  // one draw instead of opening empty and filling in a second later. Each page skips the redraw of the page still on screen.
  const prefetchedAt = new Map();
  function prefetchPage(page) {
    if (!page || page === appState.page) return;
    const now = Date.now();
    if (now - (prefetchedAt.get(page) || 0) < 3000) return;
    prefetchedAt.set(page, now);
    // Projects needs nothing: every project's chat and the open project's details are loaded at start.
    if (page === 'settings') settings.prefetch();
    else if (page === 'home') home.prefetch();
  }

  // The UI changed something (thread, engine, plan/build, private, project) without telling us: notice, and tell the server once.
  function onRender() {
    markSample();
    projects.onRender();
    settings.onRender();
    home.onRender();
    workbench.onRender();
    // Save the current spot so a refresh can bring it back; writeResume skips unchanged repeats. Gated on
    // resumeArmed so nothing is saved until the boot restore decision has been made.
    if (resumeArmed) writeResume(storage, { page: appState.page, project: appState.activeProject, tool: appState.activeWorkbench });
    if (!S.ready) return;
    const c = convs.get(S.active);
    if (appState.activeThread !== S.active && convs.has(appState.activeThread)) {
      select(appState.activeThread);
      return;
    }
    if (!c) return;
    const want = { engine: appState.selectedEngine, mode: appState.chatMode, private: appState.privateMode };
    if (S.synced.thread !== c.id) return;
    if (want.engine !== S.synced.engine) {
      S.synced.engine = want.engine;
      const runner = S.uiToRunner.get(want.engine) || 'auto';
      api(`/chat/pick?conversation=${encodeURIComponent(c.id)}`, { method: 'PUT', body: { runner, explicit: runner !== 'auto', conversation: c.id } }).catch((e) => handleError(e, 'Could not change the engine'));
    }
    if (want.mode !== S.synced.mode) {
      S.synced.mode = want.mode;
      api(`/api/sessions/${encodeURIComponent(c.id)}/prefs`, { method: 'POST', body: { mode: want.mode === 'build' ? 'direct_action' : 'plan_first' } }).catch((e) => handleError(e, 'Could not change the mode'));
    }
    if (want.private !== S.synced.private) {
      S.synced.private = want.private;
      api(`/api/sessions/${encodeURIComponent(c.id)}/prefs`, { method: 'POST', body: { localOnly: want.private } }).catch((e) => handleError(e, 'Could not change private mode'));
    }
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    // A refresh starts on the page the person was on (see live-resume.js), so Chat is not drawn first and then swapped
    // out a second later. The project is only a guess until the list loads: syncAppStateProjects drops an unknown one.
    const start = startSpot();
    appState.page = start.page;
    if (start.page === 'projects' && start.project) appState.activeProject = start.project;
    else if (start.page === 'workbench') appState.activeWorkbench = start.tool;
    const placeholder = { id: 'live-loading', title: 'Loading…', scopeLabel: 'Main chat', preview: '', time: '', badge: '', kind: 'run', unread: 0, messages: [{ id: nextMsgId(), role: 'system-compact', text: 'Loading your chats…' }] };
    appState.threads = [placeholder];
    appState.activeThread = placeholder.id;
    appState.messages = placeholder.messages;
    markSample();
    try {
      const topics = await api('/chat/topics');
      const list = topics.conversations || [];
      for (const t of list) newConv(t.id, t.title, { scopeLabel: t.legacy ? 'Main chat' : 'Chat' });
      if (!convs.has('main')) newConv('main', 'Main chat');
      appState.threads = threadList();
      S.ready = true;
      select(convs.has('main') ? 'main' : list[0].id);
      renderApp();
      // The other conversations keep their stream open, so replies and unread counts still arrive while you are elsewhere.
      for (const c of convs.values()) if (c.id !== S.active) openConv(c);
      pollUnread();
    } catch (err) {
      placeholder.messages = [{ id: nextMsgId(), role: 'system-compact', text: err?.status === 401 ? 'Signed out. Reload the page to sign in.' : `Could not reach Neon: ${err?.message || err}` }];
      appState.messages = placeholder.messages;
      handleError(err, 'Could not load chats');
      renderApp();
    }
  }

  async function pollUnread() {
    setInterval(async () => {
      if (!S.ready || document.hidden) return;
      try {
        const topics = await api('/chat/topics');
        let added = false;
        for (const t of topics.conversations || []) {
          const known = convs.get(t.id);
          if (known) { if (t.title && known.thread.title !== t.title) { known.thread.title = t.title; added = true; } continue; }
          const c = newConv(t.id, t.title, { scopeLabel: 'Chat' });
          appState.threads.push(c.thread);
          openConv(c);
          added = true;
        }
        if (added) quietRender(); // a real change, but a background one: not while a key is being pressed
      } catch { /* the next tick tries again */ }
    }, 30_000);
  }

  // Who is signed in. Without this the account chip would show the sample identity.
  async function loadIdentity() {
    appState.userIdentity = { name: 'You', email: '', initials: 'Y', provider: location.host, sessionAge: '' };
    try {
      const me = await api('/auth/me');
      const name = String(me?.name || me?.user || '').trim();
      if (!name) return;
      appState.userIdentity = {
        name,
        email: String(me?.user || ''),
        initials: name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || name[0].toUpperCase(),
        provider: location.host,
        sessionAge: '',
      };
      renderApp();
    } catch { /* the neutral "You" stays */ }
  }

  // Links from the classic shell (#/chat, #/projects?p=<id>, #/write ...) land on the matching Ambient page once, then the hash is cleared.
  function applyClassicHash() {
    const target = classicHashTarget(location.hash);
    if (!target) return;
    if (target.tool) appState.activeWorkbench = target.tool;
    if (target.project && appState.projects?.some((p) => p.id === target.project)) {
      appState.activeProject = target.project;
      projects.loadProject(target.project, { silent: true });
    }
    setPage(target.page);
    try { history.replaceState(null, '', `${location.pathname}${location.search}`); } catch { /* keep the hash */ }
  }

  // Hand the first view an empty-but-valid thread right away: the Chat page needs one thread to exist.
  listenServerEvents();
  settings.boot();
  home.boot();
  workbench.boot();
  loadIdentity();
  setInterval(() => { if (!document.hidden && S.ready) refreshEngineInfo({ force: true }); }, 3 * 60_000);
  Promise.allSettled([projects.boot(), boot()]).then(() => {
    refreshEngineInfo({ force: true });
    // Armed even when nothing was restored, and even when boot() or projects.boot() rejected: allSettled
    // always reaches here, and from this point on every render keeps the saved spot up to date.
    resumeArmed = true;
    renderApp();
    applyClassicHash();
    window.addEventListener('hashchange', applyClassicHash);
  });

  return {
    send,
    cancel,
    newChat,
    onRender,
    prefetchPage,
    parts,
    running: () => Boolean(activeConv()?.running),
    pickDesktopFiles,
    uploadFiles,
    retryAttachment,
    removeAttachment,
    replayMessage,
    toggleMic,
    polishDraft,
    cycleVoiceRoute,
    stopVoice,
    projects,
    settings,
    home,
    workbench,
  };
}
