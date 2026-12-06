import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DocxEditor } from '@docx-editor.dev/react';
import * as api from './api.js';
import Rail from './Rail.jsx';
import Picker from './Picker.jsx';
import { PaperList, OverlayBar, Importer } from './GradeUI.jsx';
import Margin from './Margin.jsx';

const hash = () => Object.fromEntries(new URLSearchParams(location.hash.slice(1)));

// everything that works on the paper shows a cursor and counts as "the assistant": the chat assistant, the grader and the three experts
const isAgent = (a) => /^(Assistant|Grader|Goals critique|Grammar expert|APA expert|Clear-writing expert|Analysis expert|Expert review)/.test(a || '');
const whoOf = (a) => /^Assistant/.test(a || '') ? ((a.match(/\((.*)\)/) || [])[1] || 'Assistant') : String(a || '').replace(/\s*\(local model\)/, '');
export default function App() {
  const [token, setToken] = useState(api.tok());
  const [path, setPath] = useState(() => hash().doc || localStorage.getItem('wb.doc') || '');
  const pathRef = useRef(path); pathRef.current = path;   // answers that arrive after I have moved to another paper must be ignored
  const [picking, setPicking] = useState(false);
  const [chrome, setChrome] = useState(false); const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 720px)').matches; // phone: the paper is the focus; the rest sits behind the menu button
  const [pane, setPane] = useState('doc'); const [more, setMore] = useState(false); // desktop pane state; phone tabs do not unmount the editor
  const [phoneMode, setPhoneMode] = useState('focus'); // retained for desktop-safe class names and outline navigation
  const [phoneTab, setPhoneTab] = useState('doc');
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [phoneNote, setPhoneNote] = useState(null);
  const [phoneReply, setPhoneReply] = useState('');
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [selectedText, setSelectedText] = useState('');
  const [formatOpen, setFormatOpen] = useState(false);
  const [phoneChromeHidden, setPhoneChromeHidden] = useState(false);
  const neonDock = useRef(null);
  const [phoneOutline, setPhoneOutline] = useState([]);
  const [doc, setDoc] = useState(null); // { bytes, etag }
  const [dirty, setDirty] = useState(false);
  const [ver, setVer] = useState(0);
  const [status, setStatus] = useState('');
  const [conflict, setConflict] = useState(false);
  const [notes, setNotes] = useState([]);
  const [revs, setRevs] = useState([]);
  const [events, setEvents] = useState([]);
  const [live, setLive] = useState('connecting');
  const [workspace, setWorkspace] = useState(() => (hash().ws === 'grade' || hash().ws === 'write') ? hash().ws : (localStorage.getItem('wb.ws') || 'write'));
  const pickedWs = useRef(false);
  const chooseWs = (w) => { pickedWs.current = true; setWorkspace(w); localStorage.setItem('wb.ws', w); };
  const [gradeInfo, setGradeInfo] = useState(null);
  // The Grading module is a separate switch in Neon; without it this is a writing workbench only.
  const [grading, setGrading] = useState(false); const owner = useRef('owner');
  useEffect(() => { api.features().then((f) => { setGrading(!!f.grading); if (f.owner) owner.current = f.owner; if (!f.grading) setWorkspace('write'); }).catch(() => setWorkspace('write')); }, []);
  const [overlays, setOverlays] = useState({ rubric: true, apa: true, integrity: true, refs: true, bubbles: false })
  const [marginOn, setMarginOn] = useState(() => { const v = localStorage.getItem('wb.margin'); return v === null ? !window.matchMedia('(max-width: 720px)').matches : v !== '0'; });
  const toggleMargin = (v) => { setMarginOn(v); localStorage.setItem('wb.margin', v ? '1' : '0'); };;
  const [ovCounts, setOvCounts] = useState({});
  const [papers, setPapers] = useState(null);
  const [importing, setImporting] = useState(false);
  const [intNotes, setIntNotes] = useState([]);
  const [mode, setMode] = useState('critique');
  const [passList, setPassList] = useState([]);
  const [themeTick, setThemeTick] = useState(0);
  // the editor has its own dark mode (class "dark" on its root); keep it in step with the theme, also after it re-renders
  useEffect(() => { const sync = () => document.querySelectorAll('.docx-editor').forEach((el) => el.classList.toggle('dark', document.documentElement.dataset.theme === 'dark')); sync(); const t = setInterval(sync, 600); return () => clearInterval(t); }, [themeTick, ver]);
  const [steer, setSteer] = useState({ paused: false, pending: 0 });
  const [follow, setFollow] = useState(() => localStorage.getItem('wb.follow') !== '0');
  const followRef = useRef(follow); followRef.current = follow;
  const seenKey = `wb.seen.${path}`;
  const [seen, setSeen] = useState(() => localStorage.getItem(`wb.seen.${path}`) || '1970-01-01T00:00:00Z');
  const lastShown = useRef(0);
  const sessionStart = useRef(new Date().toISOString());
  const ref = useRef(null);
  const quietUntil = useRef(0); // the editor reports layout 'changes' right after load; ignore those
  const dirtyRef = useRef(false); dirtyRef.current = dirty;
  const etagRef = useRef(null); etagRef.current = doc?.etag;

  const refreshReview = useCallback(async () => {
    if (!path) return;
    const p = path;
    try { const [c, r] = await Promise.all([api.comments(p), api.revisions(p)]); if (pathRef.current !== p) return; setNotes(c); setRevs(r); } catch (e) { setStatus(`could not read notes (${e.status || e.message})`); }
  }, [path]);

  const load = useCallback(async () => {
    if (!path) return;
    setStatus('loading'); setConflict(false);
    const p = path;
    try { const d = await api.loadDoc(p); if (pathRef.current !== p) return; setDoc(d); setVer((v) => v + 1); setDirty(false); setStatus(''); await refreshReview(); }
    catch (e) { if (pathRef.current !== p) return; setStatus(e.status === 401 ? 'token rejected' : `could not open (${e.status || e.message})`); }
  }, [path, refreshReview]);

  useEffect(() => { if (token && path) { localStorage.setItem('wb.doc', path); load(); } }, [token, path]);
  // keep this page's own link on the paper and workspace I am in, so a reload (or the shell refreshing the frame) comes back here, not to the paper the link first named
  useEffect(() => { if (path) { try { history.replaceState(null, '', `#doc=${encodeURIComponent(path)}&ws=${workspace === 'grade' ? 'grade' : 'write'}`); } catch { /* some embeds block it */ } } }, [path, workspace]);

  // Live events: refresh the review rail when the assistant writes; pull its changes into the page only if I have nothing unsaved.
  useEffect(() => {
    if (!token || !path) return;
    let dead = false; const p = path; let syncT = null;
    // a finished run announces dozens of new notes in one burst: refresh the comments and the page once for the burst, not once per note
    const syncSoon = () => { if (syncT) return; syncT = setTimeout(() => { syncT = null; if (dead || pathRef.current !== p) return; refreshReview(); if (!dirtyRef.current) api.loadDoc(p).then((d) => { if (!dead && pathRef.current === p && d.etag !== etagRef.current) { setDoc(d); setVer((v) => v + 1); } }).catch(() => {}); }, 600); };
    const close = api.stream(path, (ev) => {
      if (dead || pathRef.current !== p) return;
      setEvents((e) => [...e.slice(-399), ev]);
      if (['paused', 'resumed', 'human_message', 'human_message_delivered'].includes(ev.type)) refreshSteer();
      if (['note_created', 'suggestion_created', 'pass_done', 'pass_undone', 'human_saved'].includes(ev.type)) refreshPasses();
      if (ev.type === 'mode_changed') setMode(ev.mode);
      if (Date.now() - new Date(ev.at) < 8000 && isAgent(ev.author)) {
        const who = whoOf(ev.author);
        lastEventAt.current = Date.now();
        if (ev.type === 'expert_issue' && ev.expert === 'goals' && ev.anchor) moveCursor(ev.anchor, ev.paragraph, who, 'Commenting');
        else if (ev.type === 'reading' && ev.snippet) moveCursor(ev.snippet, ev.snippet_paragraph, who, 'Reading');
        else if ((ev.type === 'note_created' || ev.type === 'suggestion_created') && ev.anchor) moveCursor(ev.anchor, ev.paragraph, who, ev.type === 'suggestion_created' ? 'Suggesting' : 'Noting');
        else if (ev.type === 'thought_summary' && cur.current) { setLabel(who, 'Thinking'); paintCursor(false); }
        else if (ev.type === 'pass_done' && cur.current) { setLabel(who, 'Finished'); paintCursor(false); setTimeout(clearCursor, 5000); }
      }
      if (ev.type === 'paused' && cur.current) { setLabel(whoRef.current, 'Paused'); paintCursor(false); }
      if (ev.type === 'note_created' || ev.type === 'suggestion_created' || ev.type === 'human_action' || ev.type === 'pass_done' || ev.type === 'critique_done') {
        if (!dirtyRef.current && ev.type !== 'human_saved') syncSoon();
        else { refreshReview(); if (ev.type === 'note_created' || ev.type === 'suggestion_created') setConflict(true); }
      }
    }, setLive);
    return () => { dead = true; clearTimeout(syncT); if (typeof close === 'function') close(); };
  }, [token, path, refreshReview]);

  const refreshPasses = useCallback(() => { if (path) { const p = path; api.passes(p).then((x) => { if (pathRef.current === p) setPassList(x); }).catch(() => {}); } }, [path]);
  useEffect(() => { if (path && token) { api.settings(path).then((s) => setMode(s.mode)).catch(() => {}); refreshPasses(); } }, [path, token]);
  const changeMode = async (m) => { try { const s = await api.settings(path, { mode: m }); setMode(s.mode); } catch (e) { setStatus(`could not change mode (${e.status || e.message})`); } };
  const undoPass = async (id) => {
    if (dirty && !confirm('You have unsaved edits in the page; undoing reloads the document and discards them. Continue?')) return;
    if (!confirm('Undo this whole pass? The document goes back to how it was before the assistant started it.')) return;
    try { await api.undoPass(path, id); await load(); refreshPasses(); } catch (e) { alert(e.body?.error || `Could not undo (${e.status})`); }
  };
  /** Leave no document open: back to the file picker, and a reload does not reopen the last one. */
  function closeDocs() {
    if (dirtyRef.current && !confirm('You have unsaved edits. Close without saving?')) return;
    setDoc(null); setNotes([]); setRevs([]); setEvents([]); setConflict(false); setPapers(null); setGradeInfo(null); setPane('doc');
    localStorage.removeItem('wb.doc'); try { history.replaceState(null, '', location.pathname + location.search); } catch { /* some embeds block it */ }
    setPath('');
  }
  function openDoc(p) { setDoc(null); setNotes([]); setRevs([]); setEvents([]); setConflict(false); setPath(p); }
  // ---- Grade workspace: grade data, paper list, overlays on the paper, keyboard ----
  const loadGrade = useCallback(() => { if (path) { const p = path; api.gradeInfo(p).then((i) => { if (pathRef.current !== p) return; setGradeInfo(i); if ((i.student || i.grading_area) && !pickedWs.current) setWorkspace('grade'); }).catch(() => {}); } }, [path]);
  const loadPapers = useCallback(() => { if (path) api.gradeFolder(path).then(setPapers).catch(() => setPapers(null)); }, [path]);
  useEffect(() => { pickedWs.current = false; setGradeInfo(null); setPapers(null); loadGrade(); }, [path]);
  useEffect(() => { if (workspace === 'grade') { loadPapers(); const t = setInterval(loadPapers, 6000); return () => clearInterval(t); } }, [workspace, path]);
  const gradeSig = events.filter((e) => ['grade_done', 'grade_overruled', 'batch_item_done', 'refcheck_done', 'experts_done', 'critique_done'].includes(e.type)).length;
  useEffect(() => { if (gradeSig) { loadGrade(); loadPapers(); } }, [gradeSig]);

  const paintOverlays = useCallback(() => {
    const ed = ref.current?.getEditor?.(); if (!ed) return false;
    const names = ['ov-apa', 'ov-gram', 'ov-coh', 'ov-ana', 'ov-int-peer_match', 'ov-int-source_match', 'ov-int-paste_format', 'ov-int-vague_claim', 'ov-int-wording', 'ov-ref', 'ov-ref2', ...Array.from({ length: 12 }, (_, i) => `ov-rub-${i}`), 'ov-ev-full', 'ov-ev-part', 'ov-ev-low'];
    try { names.forEach((n) => ed.clearHighlights(n)); } catch (e) { /* none set yet */ }
    const rec = gradeInfo?.record;
    if (workspace !== 'grade' || (!rec && !gradeInfo?.refs && !gradeInfo?.experts && !intNotes.length)) { setOvCounts({}); return true; }
    const find = (t) => { const q = String(t || '').replace(/\s+/g, ' ').trim(); if (q.length < 6) return null; try { return ed.findMatches([q.slice(0, 160)]).flat()[0] || null; } catch (e) { return null; } };
    const counts = {}; let missed = 0;   // anything not found yet (the page may still be laying out): ask to be run again
    if (overlays.rubric && rec) {
      let n = 0;
      rec.criteria.slice(0, 12).forEach((c, i) => {
        const r = find(c.anchor || c.quote); if (!r) { missed++; return; }
        const pts = c.override ? c.override.points : c.points; const ratio = c.max ? pts / c.max : 1;
        const lvl = ratio >= 0.9 ? 'full' : ratio >= 0.6 ? 'part' : 'low';
        ed.setHighlights(`ov-rub-${i}`, [r], { className: `wb-ov-rub wb-ov-${lvl} wb-ov-c${i}`, color: { full: 'rgba(22,163,74,.10)', part: 'rgba(217,119,6,.13)', low: 'rgba(220,38,38,.13)' }[lvl], priority: 5 }); n++;
      });
      const evBy = { full: [], part: [], low: [] };   // evidence passages: highlighted only (notes are in the Score sheet and the hover bubble); three sets, since the editor allows 32 in all
      rec.criteria.slice(0, 12).forEach((c) => {
        const pts = c.override ? c.override.points : c.points; const ratio = c.max ? pts / c.max : 1; const lvl = ratio >= 0.9 ? 'full' : ratio >= 0.6 ? 'part' : 'low';
        (c.evidence || []).forEach((e) => { const r = find(e.quote); if (r) evBy[lvl].push(r); else missed++; });
      });
      for (const lvl of ['full', 'part', 'low']) if (evBy[lvl].length) { try { ed.setHighlights(`ov-ev-${lvl}`, evBy[lvl], { className: `wb-ov-ev wb-ov-evl-${lvl}`, color: { full: 'rgba(22,163,74,.08)', part: 'rgba(217,119,6,.10)', low: 'rgba(220,38,38,.10)' }[lvl], priority: 4 }); } catch { missed++; } }
      counts.rubric = `${n}/${rec.criteria.length}`;
    }
    if (overlays.apa && (rec || gradeInfo?.experts)) {
      const ex = gradeInfo?.experts?.issues; const m = ex?.length ? { apa: ex.filter((x) => x.expert === 'apa'), grammar: ex.filter((x) => x.expert === 'grammar'), coherence: ex.filter((x) => x.expert === 'clarity'), analysis: ex.filter((x) => x.expert === 'analysis') } : (rec?.marks || {}); let found = 0, total = 0;
      for (const [key, set, color, cls] of [['apa', 'ov-apa', 'rgba(37,99,235,.06)', 'wb-ov-apa'], ['grammar', 'ov-gram', 'rgba(234,88,12,.06)', 'wb-ov-gram'], ['coherence', 'ov-coh', 'rgba(147,51,234,.06)', 'wb-ov-coh'], ['analysis', 'ov-ana', 'rgba(13,148,136,.07)', 'wb-ov-ana']]) {
        const rs = (m[key] || []).map((x) => { total++; return find(x.quote); }).filter(Boolean); found += rs.length;
        if (rs.length) ed.setHighlights(set, rs, { className: cls, color, priority: 3 });
      }
      counts.apa = `${found}/${total}`;
    }
    if (overlays.integrity && intNotes.length) {
      const COL = { peer_match: 'rgba(220,38,38,.18)', source_match: 'rgba(147,51,234,.16)', paste_format: 'rgba(217,119,6,.20)', vague_claim: 'rgba(37,99,235,.14)', wording: 'rgba(100,116,139,.16)' };
      let n = 0;
      for (const cat of ['peer_match', 'source_match', 'paste_format', 'vague_claim', 'wording']) {
        const rs = [];
        for (const note of intNotes.filter((x) => x.category === cat)) {
          if (cat === 'wording') (note.anchors || []).forEach((ph) => { try { ed.findMatches([ph], { wholeWord: true }).flat().forEach((h) => rs.push(h)); } catch (e) { /* skip */ } });
          else { for (const c of (note.chunks?.length ? note.chunks : [note.anchor])) { const h = find(c); if (h) rs.push(h); } }
        }
        if (rs.length) { ed.setHighlights(`ov-int-${cat}`, rs, { className: `wb-ov-int wb-ov-int-${cat}`, color: COL[cat], priority: 2 }); n += rs.length; }
      }
      counts.integrity = `${n}`;
    }
    const refs = gradeInfo?.refs;
    if (overlays.refs && refs?.found) {
      const red = [], amber = [];
      refs.references.forEach((x) => { if (!['not_found', 'check'].includes(x.status)) return; const h = find(x.text); if (h) (x.status === 'not_found' ? red : amber).push(h); });
      refs.intext.filter((c) => !c.in_references).forEach((c) => { const h = find(c.needle || c.cite); if (h) red.push(h); });
      if (red.length) ed.setHighlights('ov-ref', red, { className: 'wb-ov-ref', color: 'rgba(220,38,38,.14)', priority: 8 });
      if (amber.length) ed.setHighlights('ov-ref2', amber, { className: 'wb-ov-ref2', color: 'rgba(217,119,6,.14)', priority: 8 });
      counts.refs = `${red.length + amber.length}`;
    }
    setOvCounts(counts); return missed === 0;
  }, [gradeInfo, overlays, workspace, intNotes]);
  useEffect(() => { let tries = 0; let t; const go = () => { if (!paintOverlays() && tries++ < 40) t = setTimeout(go, 500); }; t = setTimeout(go, 500); return () => clearTimeout(t); }, [paintOverlays, ver]);
  // score badges on the rubric highlights ("Content 9/10"), re-attached when the editor redraws
  useEffect(() => {
    const t = setInterval(() => {
      const rec = gradeInfo?.record; if (workspace !== 'grade' || !rec || !overlays.rubric) return;
      rec.criteria.slice(0, 12).forEach((c, i) => { const el = document.querySelector(`.wb-ov-c${i}`); if (!el || el.querySelector('.wb-badge')) return; const b = document.createElement('span'); b.className = 'wb-badge'; const pts = c.override ? c.override.points : c.points; b.textContent = `${i + 1} · ${pts}/${c.max}`; b.title = c.criterion; el.appendChild(b); });
    }, 500);
    return () => clearInterval(t);
  }, [gradeInfo, workspace, overlays.rubric]);
  // comment bubbles: hover or click a highlight on the paper to read its comment beside it (click pins it, Esc or a click elsewhere closes)
  const [bubble, setBubble] = useState(null);
  useEffect(() => {
    if (workspace !== 'grade' || !overlays.bubbles) { setBubble(null); return undefined; }
    const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const resolve = (el) => {
      const rec = gradeInfo?.record;
      const rub = el.closest('.wb-ov-rub'); if (rub && rec) { const m = /wb-ov-c(\d+)/.exec(rub.className); const c = m && rec.criteria[Number(m[1])]; if (c) { const pts = c.override ? c.override.points : c.points; return { kind: 'rubric', title: `${Number(m[1]) + 1}. ${c.criterion}`, sub: `${pts} / ${c.max}`, text: c.override?.reason || c.comment, next: c.next_step, notes: (c.evidence || []).map((e) => e.note), rect: rub.getBoundingClientRect() }; } }
      const evEl = el.closest('.wb-ov-ev'); if (evEl && rec) { const tx = norm(evEl.textContent); let c = null, e = null;
        for (const cc of rec.criteria) { const ee = (cc.evidence || []).find((x) => tx.length > 8 && (norm(x.quote).includes(tx.slice(0, 40)) || tx.includes(norm(x.quote).slice(0, 40)))); if (ee) { c = cc; e = ee; break; } } if (e) return { kind: 'rubric', title: `Evidence · ${c.criterion}`, sub: `${c.override ? c.override.points : c.points} / ${c.max}`, text: e.note, rect: evEl.getBoundingClientRect() }; }
      const ex = el.closest('.wb-ov-apa, .wb-ov-gram, .wb-ov-coh, .wb-ov-ana'); if (ex) {
        const kind = ex.classList.contains('wb-ov-apa') ? 'apa' : ex.classList.contains('wb-ov-gram') ? 'grammar' : ex.classList.contains('wb-ov-ana') ? 'analysis' : 'clarity'; const tx = norm(ex.textContent).replace(/^[\d\s·/]+(?=\D)/, '');
        const hit = (gradeInfo?.experts?.issues || []).find((x) => x.expert === kind && tx.length > 8 && (norm(x.quote).includes(tx.slice(0, 40)) || tx.includes(norm(x.quote).slice(0, 40))));
        if (hit) return { kind, title: hit.label, sub: hit.severity === 'major' ? 'needs attention' : 'suggestion', text: hit.comment, rect: ex.getBoundingClientRect() };
      }
      return null;
    };
    let pinned = false; let hideT;
    const over = (e) => { if (pinned || !(e.target instanceof Element)) return; const r = resolve(e.target); clearTimeout(hideT); if (r) setBubble(r); else hideT = setTimeout(() => setBubble((b) => (pinned ? b : null)), 350); };
    const click = (e) => { if (e.target instanceof Element && e.target.closest('.wb-bubble')) return; const r = e.target instanceof Element ? resolve(e.target) : null; if (r) { pinned = true; setBubble({ ...r, pinned: true }); } else { pinned = false; setBubble(null); } };
    const key = (e) => { if (e.key === 'Escape') { pinned = false; setBubble(null); } };
    const root = document.querySelector('.editor-fill'); if (!root) return undefined;
    root.addEventListener('mouseover', over); document.addEventListener('click', click); document.addEventListener('keydown', key);
    return () => { root.removeEventListener('mouseover', over); document.removeEventListener('click', click); document.removeEventListener('keydown', key); clearTimeout(hideT); };
  }, [gradeInfo, workspace, overlays.bubbles, ver]);
  // expert findings announced while a run is in progress (shown as dashed cards until the finished comments replace them)
  const liveFound = useMemo(() => {
    let out = [];
    for (const e of events) {
      if (e.type === 'grade_started') out = [];
      else if (e.type === 'expert_issue' && e.anchor) out.push(e);
      else if (['grade_done', 'experts_done', 'critique_done', 'error'].includes(e.type)) out = [];
    }
    return out;
  }, [events]);
  const idx = papers ? papers.papers.findIndex((p) => p.path === path) : -1;
  const goPaper = useCallback((d) => { if (!papers) return; const n = papers.papers[idx + d]; if (!n) return; if (dirtyRef.current && !confirm('You have unsaved edits. Leave without saving?')) return; openDoc(n.path); }, [papers, idx]);
  useEffect(() => {
    const onKey = (e) => { if (workspace !== 'grade') return; const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"], .docx-editor__scroll-container'); if (typing && !e.altKey) return; if (e.key === ']' || (e.altKey && e.code === 'BracketRight')) { e.preventDefault(); goPaper(1); } else if (e.key === '[' || (e.altKey && e.code === 'BracketLeft')) { e.preventDefault(); goPaper(-1); } };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [workspace, goPaper]);

  const refreshSteer = useCallback(() => { if (path) api.steerState(path).then(setSteer).catch(() => {}); }, [path]);
  useEffect(() => { refreshSteer(); setSeen(localStorage.getItem(`wb.seen.${path}`) || '1970-01-01T00:00:00Z'); }, [path]);
  useEffect(() => {
    const context = () => doc && path ? ({path, dirty: dirtyRef.current, etag: etagRef.current}) : null;
    window.neonDocumentContext = context;
    window.neonActiveDocument = context;
    return () => { delete window.neonDocumentContext; delete window.neonActiveDocument; };
  }, [doc, path]);
  useEffect(() => {
    if (!narrow) return undefined;
    const update = () => document.documentElement.style.setProperty('--phone-vv-height', `${window.visualViewport?.height || window.innerHeight}px`);
    const vv = window.visualViewport; update(); vv?.addEventListener('resize', update); vv?.addEventListener('scroll', update);
    const selection = () => setSelectedText(window.getSelection?.()?.toString().replace(/\s+/g, ' ').trim().slice(0, 2000) || '');
    document.addEventListener('selectionchange', selection);
    return () => { vv?.removeEventListener('resize', update); vv?.removeEventListener('scroll', update); document.removeEventListener('selectionchange', selection); };
  }, [narrow]);
  useEffect(() => {
    if (!narrow) return undefined;
    let last = 0;
    const root = document.querySelector('.editor-fill');
    const sc = root?.querySelector('.docx-editor__scroll-container, .docx-editor-scroll');
    if (!sc) return undefined;
    const onScroll = () => { const y = sc.scrollTop; if (y > last + 10 && y > 40) setPhoneChromeHidden(true); else if (y < last - 10) setPhoneChromeHidden(false); last = y; };
    sc.addEventListener('scroll', onScroll, { passive: true });
    return () => sc.removeEventListener('scroll', onScroll);
  }, [narrow, doc, ver]);
  useEffect(() => {
    if (!narrow || phoneTab !== 'neon' || !neonDock.current || !window.neon?.dock) return undefined;
    window.neon.dock(neonDock.current);
    return () => window.neon?.undock?.();
  }, [narrow, phoneTab]);
  const doSteer = async (action, text) => { try {
    if (action === 'message') { if (!doc) throw new Error('Open a document first.'); await api.sendWritingMessage({path,dirty:dirtyRef.current,etag:etagRef.current},text); }
    else setSteer(await api.steerState(path,{action,text}));
    setStatus('');return {ok:true};
  } catch (e) { const error=e.body?.error || e.message || 'Could not send'; setStatus(error);return {ok:false,error}; } };
  const markSeen = () => { const now = new Date().toISOString(); localStorage.setItem(seenKey, now); setSeen(now); };

  // Presence cursor (like a collaborator's cursor in Google Docs): a coloured caret with a name flag at the
  // text the assistant is reading, writing or thinking about. Follow mode only decides whether the page scrolls to it.
  const cur = useRef(null); // { snippet, paragraph }
  const lastEventAt = useRef(0);
  const label = useRef({ full: '', short: '' });
  const whoRef = useRef('Assistant');
  // Flag text: "Claude-Code Reading"; in the left margin it shrinks to the initials, "CC".
  const nice = (w) => w.split(/[-_ ]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join('-');
  const initials = (w) => w.split(/[-_ ]+/).filter(Boolean).map((p) => p[0].toUpperCase()).join('').slice(0, 3);
  const setLabel = (who, state) => { whoRef.current = who; label.current = { full: `${nice(who)} ${state}`, short: initials(who) }; document.querySelectorAll('.wb-flag').forEach((n) => n.remove()); };
  // The flag is a real element on the cursor mark. It sits above the line; if that spot would cover text it moves to the left margin, shortened.
  const ensureFlags = () => {
    document.querySelectorAll('.wb-cursor').forEach((el) => {
      if (el.querySelector('.wb-flag')) return;
      const f = document.createElement('span'); f.className = 'wb-flag';
      const r = el.getBoundingClientRect();
      const probe = document.elementFromPoint(r.left + 24, r.top - 9);
      const covers = probe && probe !== el && !el.contains(probe) && probe.children.length === 0 && (probe.textContent || '').trim().length > 0 && !!probe.closest('.docx-editor__scroll-container');
      f.textContent = covers ? label.current.short : label.current.full;
      if (covers) f.classList.add('left');
      el.appendChild(f);
    });
  };
  const clearCursor = useCallback(() => { const ed = ref.current?.getEditor?.(); try { ed?.clearHighlights('assistant-presence'); ed?.clearHighlights('assistant-cursor'); } catch (e) { /* ignore */ } cur.current = null; }, []);
  const paintCursor = useCallback((scroll, dim) => {
    const ed = ref.current?.getEditor?.(); const c = cur.current; if (!ed || !c) return;
    try {
      const hits = ed.findMatches([c.snippet]).flat();
      const hit = hits.find((h) => h.paragraphIndex === c.paragraph - 1) || hits[0];
      if (!hit) return;
      ed.setHighlights('assistant-presence', [hit], { color: 'rgba(37,99,235,.14)', priority: -5 });
      ed.setHighlights('assistant-cursor', [{ ...hit, length: 1 }], { className: dim ? 'wb-cursor wb-dim' : 'wb-cursor', color: dim ? 'rgba(100,116,139,.25)' : 'rgba(37,99,235,.35)', priority: 50 });
      if (scroll && followRef.current) ed.scrollToBlock(hit.blockId, { block: 'center' });
    } catch (e) { /* presence is best-effort */ }
  }, []);
  const moveCursor = useCallback((snippet, paragraph, who, state, scroll = true) => { cur.current = { snippet, paragraph }; setLabel(who, state); paintCursor(scroll, false); }, [paintCursor]);
  const showAt = moveCursor; // kept for the call sites below
  useEffect(() => { if (cur.current) { const t = setTimeout(() => paintCursor(false, cur.current?.dim), 1800); return () => clearTimeout(t); } }, [ver]);
  useEffect(() => { const t = setInterval(ensureFlags, 400); return () => clearInterval(t); }, []);
  useEffect(() => { const t = setInterval(() => { if (cur.current && !cur.current.dim && Date.now() - lastEventAt.current > 60000) clearCursor(); }, 5000); return () => clearInterval(t); }, []);
  // Opening an idle document: show a dimmed cursor where the assistant was last working, so there is always something to find.
  useEffect(() => {
    if (!doc || cur.current) return;
    let tries = 0, t;
    const attempt = () => {
      if (cur.current) return;
      const ev = [...events].reverse().find((e) => isAgent(e.author) && ((e.type === 'reading' && e.snippet) || ((e.type === 'note_created' || e.type === 'suggestion_created') && e.anchor)));
      if (!ev) return;
      if (!ref.current?.getEditor?.() && tries++ < 12) { t = setTimeout(attempt, 700); return; }
      const who = whoOf(ev.author);
      const mins = Math.max(1, Math.round((Date.now() - new Date(ev.at)) / 60000));
      cur.current = { snippet: ev.snippet || ev.anchor, paragraph: ev.snippet ? ev.snippet_paragraph : ev.paragraph, dim: true };
      setLabel(who, `was here ${mins < 90 ? mins + ' min' : Math.round(mins / 60) + ' h'} ago`);
      paintCursor(false, true);
    };
    t = setTimeout(attempt, 2500);
    return () => clearTimeout(t);
  }, [events.length, ver, !!doc]);

  const save = async () => {
    const buf = await ref.current?.save(); if (!buf) return;
    setStatus('saving');
    try { const r = await api.saveDoc(path, new Uint8Array(buf), doc.etag); setDoc({ bytes: new Uint8Array(buf), etag: r.etag }); setDirty(false); setConflict(false); setStatus('saved'); refreshReview(); }
    catch (e) { if (e.status === 409) { setConflict(true); setStatus('the file changed while you were editing; nothing was overwritten'); } else setStatus(`save failed (${e.status || e.message})`); }
  };

  // The DOCX engine owns selection and formatting. Keeping these commands behind the
  // live ref means tapping a phone control never replaces the editor or loses the range.
  const phoneCommand = useCallback((command) => {
    try { ref.current?.exec(command); } catch { /* a disabled command is a safe no-op */ }
  }, []);
  const refreshPhoneOutline = useCallback(() => {
    const ed = ref.current?.getEditor?.();
    if (!ed) return false;
    try {
      const next = ed.getOutline?.() || [];
      setPhoneOutline((previous) => {
        const same = previous.length === next.length && previous.every((heading, i) => {
          const fresh = next[i];
          return fresh && heading.blockId === fresh.blockId && heading.text === fresh.text && heading.level === fresh.level;
        });
        return same ? previous : next;
      });
      return true;
    } catch { return false; }
  }, []);
  useEffect(() => {
    if (!narrow || !doc) return undefined;
    let tries = 0, timer;
    const read = () => { if (!refreshPhoneOutline() && tries++ < 30) timer = setTimeout(read, 250); };
    read();
    const interval = setInterval(refreshPhoneOutline, 1200);
    return () => { clearTimeout(timer); clearInterval(interval); };
  }, [narrow, doc, ver, refreshPhoneOutline]);
  const choosePhoneMode = (next) => { setPhoneMode(next); setPane('doc'); };
  const askNeon = useCallback(() => {
    const selected = window.getSelection?.()?.toString().replace(/\s+/g, ' ').trim().slice(0, 2000) || '';
    const context = selected ? `About this selected passage:\n“${selected}”\n\n` : '';
    try {
      const shell = window.parent !== window ? window.parent : window;
      setSelectedText(selected);
      closePhoneSheet();
      setPhoneTab('neon');
      if (shell.neon?.openDocumentChat) shell.neon.openDocumentChat(context);
      else if (shell.neon?.popout) shell.neon.popout();
      else setPane('rail');
    } catch { setPane('rail'); }
  }, []);

  const closePhoneSheet = () => { setPhoneNote(null); setPhoneReply(''); };
  const phoneAction = async (body) => {
    if (!phoneNote || phoneBusy) return;
    setPhoneBusy(true);
    try { await api.act(path, body); await refreshReview(); closePhoneSheet(); }
    catch (e) { alert(`Could not do that (${e.status || e.message}): ${e.body?.error || ''}`); }
    finally { setPhoneBusy(false); }
  };
  const phoneRev = (n) => {
    if (!n?.text?.startsWith('Suggestion:')) return null;
    const groups = groupRevs(revs);
    return groups.find((g) => g.paragraph === n.paragraph && [g.del, g.ins].filter(Boolean).some((x) => n.anchor?.includes(x)));
  };

  // Jump to a suggested change: try the struck text, the new text, then the start of its paragraph.
  const focusRev = useCallback((g) => {
    const ed = ref.current?.getEditor?.(); if (!ed) return;
    try {
      for (const q of [g.del, g.ins, g.ptext].filter((x) => x && x.trim().length > 1)) {
        const hits = ed.findMatches([q]).flat();
        const hit = hits.find((h) => h.paragraphIndex === g.paragraph - 1) || (q === g.ptext ? hits[0] : null);
        if (hit) { ed.setHighlights('note-focus', [hit], { color: 'rgba(14,147,132,.30)', activeIndex: 0, activeColor: 'rgba(14,147,132,.45)' }); ed.scrollToBlock(hit.blockId, { block: 'center' }); revealMark(); return; }
      }
    } catch (e) { /* best-effort */ }
  }, []);

  const revealMark = () => { const go = () => document.querySelector('.docx-text-highlight--active')?.scrollIntoView({ block: 'center' }); requestAnimationFrame(go); setTimeout(go, 250); };

  // Jump to an exact piece of text: the paragraph picks the right place, nth picks the right repeat inside it.
  const jumpTo = useCallback((paragraph, text, nth = 0) => {
    const ed = ref.current?.getEditor?.(); if (!ed || !text) return;
    try {
      const hits = ed.findMatches([text]).flat();
      const inPara = hits.filter((h) => h.paragraphIndex === paragraph - 1);
      const hit = inPara[nth] || inPara[0] || hits[0];
      if (hit) { ed.setHighlights('note-focus', [hit], { color: 'rgba(14,147,132,.35)', activeIndex: 0, activeColor: 'rgba(14,147,132,.5)' }); ed.scrollToBlock(hit.blockId, { block: 'center' }); revealMark(); }
    } catch (e) { /* best-effort */ }
  }, []);

  const focusNote = useCallback((n) => {
    const ed = ref.current?.getEditor?.(); if (!ed || !n.anchor) return;
    try {
      const hits = ed.findMatches([n.anchor]).flat();
      // match.paragraphIndex is 0-based and lines up with the service's 1-based paragraph numbers
      const hit = hits.find((h) => h.paragraphIndex === n.paragraph - 1) || hits[Math.min(n.occ || 0, hits.length - 1)];
      if (hit) {
        ed.setHighlights('note-focus', [hit], { color: 'rgba(37,99,235,.30)', activeIndex: 0, activeColor: 'rgba(37,99,235,.45)' });
        ed.scrollToBlock(hit.blockId, { block: 'center' }); revealMark();
      }
    } catch (e) { /* highlight is best-effort */ }
  }, []);

  const lastAssistant = [...events].reverse().find((e) => isAgent(e.author) && !['blocked'].includes(e.type));
  const lastDone = [...events].reverse().find((e) => e.type === 'pass_done');
  const working = lastAssistant && Date.now() - new Date(lastAssistant.at) < 60000 && !(lastDone && lastDone.at >= lastAssistant.at);
  const finished = !!lastDone && !!lastAssistant && lastDone.at >= lastAssistant.at;
  const presence = steer.paused ? 'paused' : working ? 'working' : finished ? 'finished' : 'idle';
  const doing = lastAssistant ? (lastAssistant.type === 'reading' ? `reading ¶${lastAssistant.from}–${lastAssistant.to}` : lastAssistant.type === 'note_created' ? `noting ¶${lastAssistant.paragraph ?? ''}` : lastAssistant.type === 'suggestion_created' ? `suggesting ¶${lastAssistant.paragraph ?? ''}` : lastAssistant.type === 'thought_summary' ? 'thinking' : lastAssistant.type === 'assistant_message' ? 'replying' : lastAssistant.type === 'upload_received' ? 'reading upload' : (lastAssistant.tool || lastAssistant.type).replace(/^doc_/, '')) : '';
  const recap = useMemo(() => {
    const since = events.filter((e) => e.at > seen && e.at < sessionStart.current && !e.author?.startsWith(owner.current));
    return { notes: since.filter((e) => e.type === 'note_created').length, questions: since.filter((e) => e.type === 'question'), passes: since.filter((e) => e.type === 'pass_done'), problems: since.filter((e) => e.type === 'error').length };
  }, [events, seen]);
  recap.total = recap.notes + recap.questions.length + recap.passes.length + recap.problems;

  if (!token) return <Login onToken={(t) => { localStorage.setItem('wb.token', t); setToken(t); }} />;
  const slim = narrow && !chrome && pane === 'doc' && phoneTab === 'doc' && !outlineOpen && phoneChromeHidden;
  useEffect(() => { // in slim mode hide the editor's own title, menu, toolbar and ruler rows (every row above the page)
    const root = document.querySelector('.editor-fill'); if (!root) return;
    const apply = () => {
      const sc = root.querySelector('.docx-editor__scroll-container, .docx-editor-scroll'); if (!sc) return;
      const top = root.querySelector('.docx-editor') ?? root;
      for (let n = sc; n && n !== top; n = n.parentElement) for (let x = n.previousElementSibling; x; x = x.previousElementSibling) x.classList.toggle('wb-chrome-hide', slim);
    };
    apply(); const mo = new MutationObserver(apply); mo.observe(root, { childList: true, subtree: true }); return () => mo.disconnect();
  }, [slim, doc, workspace, path]);

  if (!path) return (<><Picker onPick={(p) => setPath(p)} onImport={() => setImporting(true)} />{importing && <Importer onClose={() => setImporting(false)} onOpen={(p) => { setImporting(false); setPath(p); }} />}</>);

  return (
    <div className={`app ${slim ? 'slim' : ''} ${formatOpen ? 'phone-format-open' : ''} phone-tab-${phoneTab} phone-mode-${phoneMode}`}>
      <header className={`${more ? 'more' : ''} ${slim ? 'slim' : ''}`}>
        <button className="menubtn" aria-label="Menu" onClick={() => setChrome(!chrome)}>{chrome ? '✕' : '☰'}</button>
        {narrow && <><button className="phone-aa" aria-label="Text formatting" onClick={() => setFormatOpen((v) => !v)}>Aa</button><button className="phone-outline-btn" aria-label="Outline" onClick={() => { setPhoneTab('doc'); setOutlineOpen((v) => !v); }}>☷</button></>}
        <nav className="panes" aria-label="Panels">
          {workspace === 'grade' && <button className={pane === 'papers' ? 'on' : ''} onClick={() => setPane('papers')}>Papers</button>}
          <button className={pane === 'doc' || (workspace !== 'grade' && pane === 'papers') ? 'on' : ''} onClick={() => setPane('doc')}>Document</button>
          <button className={pane === 'rail' ? 'on' : ''} onClick={() => setPane('rail')}>Assistant</button>
        </nav>
        <b className="hdr-title">Workbench</b>
        {grading && <span className="wsw" title="Workspaces: a layout for each kind of job">
          <button className={workspace === 'write' ? 'on' : ''} onClick={() => chooseWs('write')}>Write</button>
          <button className={workspace === 'grade' ? 'on' : ''} onClick={() => chooseWs('grade')}>Grade</button>
        </span>}
        <span className="path" title={path}>{path.split('/').pop()}</span>
        <span className={`chip ${live}`}>{live}</span>
        <span className={`chip pres ${presence}`} title={cur.current ? 'Click to jump to where the assistant is in the document' : doing} onClick={() => { if (cur.current) paintCursor(true, cur.current.dim); }} style={{ cursor: cur.current ? 'pointer' : 'default' }}>{presence === 'finished' ? '✓ Assistant: finished, no longer working' : `Assistant: ${presence}${presence === 'working' && doing ? ` · ${doing}` : ''}`}{cur.current && presence !== 'working' ? ' · go to spot' : ''}</span>
        <button className="themebtn" title="Switch between dark and light" onClick={() => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.setItem('wb.theme', t); setThemeTick((n) => n + 1); }}>{document.documentElement.dataset.theme === 'dark' ? '☀ Light' : '☾ Dark'}</button>
        <label className="follow" title="What the assistant may do: notes only, tracked edits, or tracked edits plus new paragraphs">Mode <select value={mode} onChange={(e) => changeMode(e.target.value)}><option value="critique">Critique</option><option value="suggest">Suggest</option><option value="draft">Draft</option></select></label>
        <label className="follow" title="Scroll the page to where the assistant is reading or writing"><input type="checkbox" checked={follow} onChange={(e) => { setFollow(e.target.checked); localStorage.setItem('wb.follow', e.target.checked ? '1' : '0'); }} /> Follow</label>
        {steer.paused ? <button className="go hdr-extra" onClick={() => doSteer('resume')}>Resume assistant</button> : <button className="hdr-extra" onClick={() => doSteer('pause')} disabled={presence === 'idle' || presence === 'finished'} title="The assistant stops at its next step and waits">Pause assistant</button>}
        <span className="grow" />
        <button className="morebtn" aria-label="More controls" onClick={() => setMore(!more)}>⋯</button>
        {status && <span className="status">{status}</span>}
        {dirty && <span className="chip warn">unsaved</span>}
        <button onClick={save} disabled={!dirty}>Save</button>
        <button className="hdr-extra" onClick={load} title="Discard my unsaved edits and reload">Reload</button>
        <button onClick={() => (dirty && !confirm('You have unsaved edits. Leave without saving?')) || setPicking(true)} className="hdr-extra">Open…</button>
      </header>
      {picking && <Picker modal onImport={() => { setPicking(false); setImporting(true); }} start={path.split('/').slice(0, -1).join('/').replace(/\/[^/]*\.docx$/i, '')} onPick={(p) => { setPicking(false); if (p !== path) { setDoc(null); setNotes([]); setRevs([]); setEvents([]); setPath(p); } }} onCancel={() => setPicking(false)} />}
      {importing && <Importer onClose={() => setImporting(false)} onOpen={(p) => { setImporting(false); openDoc(p); }} />}
      {conflict && <div className="banner">The assistant added notes while you have unsaved edits. Save your edits first (it will refuse if the file changed under you), then Reload to see its notes in the page.</div>}
      <div className={`body ws-${workspace} pane-${workspace !== 'grade' && pane === 'papers' ? 'doc' : pane}`}>
        {workspace === 'grade' && <PaperList onCloseDocs={closeDocs} config={gradeInfo?.config} papers={papers} idx={idx} path={path} onOpen={(p) => (dirtyRef.current && !confirm('You have unsaved edits. Leave without saving?')) || (setPane('doc'), openDoc(p))} onPrev={() => goPaper(-1)} onNext={() => goPaper(1)} onImport={() => setImporting(true)} onAdded={loadPapers} />}
        <div className="editor">
          {workspace === 'grade' && <OverlayBar margin={marginOn} setMargin={toggleMargin} overlays={overlays} setOverlays={setOverlays} counts={ovCounts} rec={gradeInfo?.record} />}
          <div className={`editor-fill ${marginOn && (notes.length || liveFound.length) ? 'with-margin' : ''}`}>
            {narrow && outlineOpen && <section className="phone-outline" aria-label="Document outline">
              <div className="phone-panel-title"><b>Document outline</b><span>{phoneOutline.length} heading{phoneOutline.length === 1 ? '' : 's'}</span></div>
              {phoneOutline.length ? phoneOutline.map((h) => <button key={h.blockId} className={`outline-heading level-${Math.min(3, (h.level || 0) + 1)}`} onClick={() => { ref.current?.getEditor?.()?.scrollToBlock(h.blockId, { block: 'center' }); setOutlineOpen(false); }}>{h.text}</button>) : <p className="empty">No headings in this document yet.</p>}
            </section>}
            {/* Document pane: Write, Outline, and Review are the document's anchored comments. */}
            {(notes.length > 0 || liveFound.length > 0) && (marginOn || narrow) && <Margin path={path} notes={notes} revs={revs} live={liveFound} edRef={ref} ver={ver} onChanged={refreshReview} collapsed={false} onPhoneSelect={narrow ? ((n) => { if (n) { setPhoneTab('doc'); focusNote(n); setPhoneNote(n); } }) : undefined} onClose={() => toggleMargin(false)} />}
            {!marginOn && (notes.length > 0 || liveFound.length > 0) && <button className="wb-margin-open" onClick={() => toggleMargin(true)} title="Show the comment column">💬 {notes.filter((n) => !n.resolved).length}</button>}
            {bubble && (() => { const root = document.querySelector('.editor-fill')?.getBoundingClientRect(); const W = 340; const left = Math.max(8, Math.min((bubble.rect.right + 14), (root ? root.right : window.innerWidth) - W - 12)); const top = Math.max((root ? root.top : 0) + 8, Math.min(bubble.rect.top - 6, window.innerHeight - 260)); return (
              <div className={`wb-bubble k-${bubble.kind}`} style={{ left, top, width: W }} onMouseEnter={() => setBubble((b) => b && { ...b, pinned: true })} onMouseLeave={() => setBubble((b) => (b && b.pinned && !b.keep ? null : b))}>
                <div className="bh"><b>{bubble.title}</b><span className="meta">{bubble.sub}</span></div>
                <div className="bt">{bubble.text}</div>
                {bubble.next && <div className="bt bn"><b>Next step:</b> {bubble.next}</div>}
                {bubble.notes?.length ? <div className="bnotes">{bubble.notes.map((n, i) => <div key={i}>• {n}</div>)}</div> : null}
              </div>); })()}
            {doc && <DocxEditor ref={ref} key={ver} document={doc.bytes} mode="edit" onChange={(c) => { if (!c?.source) setDirty(true); }} />}
            {narrow && phoneTab === 'comments' && <section className="phone-comments" aria-label="Comments">
              <div className="phone-panel-title"><b>Comments</b><span>{notes.filter((n) => !n.resolved).length} open</span></div>
              <div className="phone-comments-list">
                {notes.filter((n) => n.anchor).map((n) => <button key={n.id} className={`phone-comment-row ${n.resolved ? 'resolved' : ''}`} onClick={() => { setPhoneNote(n); focusNote(n); }}>
                  <q>{String(n.anchor).replace(/\s+/g, ' ').slice(0, 64)}{String(n.anchor).length > 64 ? '…' : ''}</q><small>{whoOf(n.author)} · {partsForPhone(n.text)}</small>
                </button>)}
                {!notes.some((n) => n.anchor) && <p className="empty">No comments yet.</p>}
              </div>
            </section>}
            {narrow && phoneTab === 'neon' && <section className="phone-neon" aria-label="Neon">
              {selectedText && <div className="phone-selected-chip"><span>Selected passage: “{selectedText}”</span><button onClick={() => setSelectedText('')} aria-label="Remove selected passage">×</button></div>}
              <details className="phone-activity"><summary>Activity</summary><span>{passList.length} passes this session · {recap.total} recent events</span></details>
              <div ref={neonDock} className="phone-neon-dock" />{!window.neon?.dock && <div className="phone-neon-fallback">Neon chat is unavailable until the shell bridge is ready.</div>}
            </section>}
            {narrow && phoneNote && <PhoneCommentSheet note={phoneNote} revision={phoneRev(phoneNote)} reply={phoneReply} setReply={setPhoneReply} busy={phoneBusy} onClose={closePhoneSheet} onAction={phoneAction} />}
          </div>
          {narrow && <nav className="phone-format-tools" aria-label="Additional formatting">
            <button aria-label="Underline" onMouseDown={(e) => e.preventDefault()} onClick={() => phoneCommand({ type: 'toggleMark', mark: 'underline' })}><u>U</u></button>
            <button aria-label="Clear formatting" onMouseDown={(e) => e.preventDefault()} onClick={() => phoneCommand({ type: 'clearFormatting' })}>T×</button>
          </nav>}
        </div>
        {/* Assistant pane: Rail is Neon's passes, steering, and event stream, not document comments. */}
        <Rail onIntegrity={setIntNotes} workspace={workspace} onOpen={openDoc} onJump={(x) => { setPane('doc'); jumpTo(x); }} presence={presence} lastDone={lastDone} passList={passList} onUndo={undoPass} path={path} notes={notes} revs={revs} events={events} steer={steer} recap={recap} onSteer={doSteer} onSeen={markSeen} onFocus={focusNote} onFocusRev={focusRev} onChanged={refreshReview} />
      </div>
      {narrow && <nav className="phone-bottom-tools" aria-label="Writing">
        <button className={phoneTab === 'doc' ? 'on' : ''} onClick={() => { closePhoneSheet(); setPhoneTab('doc'); setOutlineOpen(false); }}><span>✎</span>Document</button>
        <button className={phoneTab === 'comments' ? 'on' : ''} onClick={() => { closePhoneSheet(); setPhoneTab('comments'); setOutlineOpen(false); }}><span>✦</span>Comments{notes.filter((n) => !n.resolved).length ? <b className="phone-badge">{notes.filter((n) => !n.resolved).length}</b> : null}</button>
        <button className={phoneTab === 'neon' ? 'on' : ''} onPointerDown={(e) => e.preventDefault()} onClick={askNeon}><span>◐</span>Neon</button>
      </nav>}
    </div>
  );
}

const partsForPhone = (text) => String(text || '').replace(/^(Grammar|APA|Clear writing|Analysis):\s*/, '').slice(0, 100);
const quoteForPhone = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 150);

function PhoneCommentSheet({ note, revision, reply, setReply, busy, onClose, onAction }) {
  return <section className="phone-comment-sheet" role="dialog" aria-label="Comment">
    <div className="phone-sheet-grab" />
    <button className="phone-sheet-close" onClick={onClose} aria-label="Close comment">×</button>
    <blockquote>“{quoteForPhone(note.anchor)}{String(note.anchor || '').length > 150 ? '…' : ''}”</blockquote>
    <div className="phone-sheet-who">{whoOf(note.author)}</div>
    <p>{partsForPhone(note.text)}</p>
    {revision && <div className="phone-sheet-actions"><button disabled={busy} onClick={() => onAction({ action: 'accept', ids: revision.ids })}>Accept</button><button disabled={busy} onClick={() => onAction({ action: 'reject', ids: revision.ids })}>Reject</button></div>}
    {!note.live && <div className="phone-sheet-actions"><button disabled={busy} onClick={() => setReply(reply ? '' : ' ')}>Reply</button><button className="primary" disabled={busy} onClick={() => onAction({ action: 'resolve', id: note.id, resolved: !note.resolved })}>{note.resolved ? 'Reopen' : 'Resolve'}</button><button disabled={busy} onClick={onClose}>Close</button></div>}
    {reply.trim() && <div className="phone-reply"><textarea autoFocus rows={2} value={reply.trimStart()} onChange={(e) => setReply(e.target.value)} placeholder="Reply to this comment…" /><button disabled={busy || !reply.trim()} onClick={() => onAction({ action: 'reply', id: note.id, text: reply.trim() })}>Send</button></div>}
  </section>;
}

function groupRevs(revs) {
  const out = [];
  for (let i = 0; i < revs.length; i++) {
    const a = revs[i], b = revs[i + 1];
    if (a.type === 'Delete' && b?.type === 'Insert' && b.author === a.author && b.paragraph === a.paragraph) { out.push({ ids: [a.id, b.id], paragraph: a.paragraph, del: a.text, ins: b.text }); i++; }
    else out.push({ ids: [a.id], paragraph: a.paragraph, del: a.type === 'Delete' ? a.text : '', ins: a.type === 'Insert' ? a.text.replace(/^\r/, '') : '' });
  }
  return out;
}

function Login({ onToken }) {
  const [v, setV] = useState('');
  return (<div className="login"><h1>Workbench</h1><p>Paste your access token (kept on this device only).</p>
    <input type="password" value={v} onChange={(e) => setV(e.target.value)} />
    <button onClick={() => v.trim() && onToken(v.trim())}>Continue</button></div>);
}
