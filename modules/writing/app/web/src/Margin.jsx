import { useEffect, useRef, useState } from 'react';
import * as api from './api.js';

// Word-style margin comments: one card per comment in a column beside the page, each lined up with the text it is anchored to.
// Anchors get a faint highlight (Word's yellow); cards are measured and stacked so they never overlap, and follow the page as it scrolls.
const who = (a) => String(a || '').replace(/\s*\(local model\)/i, '');
const kind = (n) => (/^Rubric ·/.test(n.text) ? 'rubric' : /^Grammar:/.test(n.text) ? 'grammar' : /^APA:/.test(n.text) ? 'apa' : /^Clear writing:/.test(n.text) ? 'clarity' : /^Analysis:/.test(n.text) ? 'analysis' : 'other');
const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
const setKind = (n) => (n.live ? 'live' : kind(n));   // the editor allows only 32 highlight sets in all, so comments share one set per kind, never one each
// split a stored comment into a short header tag and its body: "Rubric · Criterion (2/2): Evidence. text" -> tag "Criterion 2/2", body "Evidence. text"
const parts = (n) => { const t = String(n.text || ''); const m = /^Rubric · (.*?) \(([\d.]+)\/([\d.]+)\): ([\s\S]*)$/.exec(t); if (m) return { tag: `${m[1].split(',')[0].slice(0, 34)} ${m[2]}/${m[3]}`, body: m[4] }; return { tag: '', body: t.replace(/^(Grammar|APA|Clear writing|Analysis):\s*/, '') }; };

export default function Margin({ path, notes, revs = [], live = [], edRef, ver, onClose, onChanged, collapsed = false, onPhoneSelect }) {
  const [pop, setPop] = useState(null);           // phone: the comment whose highlight was tapped
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState({});            // id -> top (px, relative to the margin column)
  const [open, setOpen] = useState(null);
  const col = useRef(null); const cardEls = useRef({});
  const order = useRef({}); const marked = useRef(new WeakMap());   // order: per kind, the comment ids in the order their ranges were given; marked: painted band -> comment id
  const list0 = (notes || []).filter((n) => !n.resolved && n.anchor && (!/^Rubric · .*?\): Evidence\. /.test(n.text) || n.replyDetails?.length)).map((n) => ({ ...n, displayReplies: n.replyDetails || [] }));   // Review is only for comments anchored to document text; evidence stays on the highlight.
  const sig = [...list0, ...live.map((x, k) => ({ id: `L${k}`, occ: 0, anchor: x.anchor }))].map((n) => `${n.id}|${n.occ}|${n.anchor}`).join('\n');   // refreshing the notes list must not clear and redraw the anchors
  // findings announced while a run is in progress: dashed cards, replaced by the real comments when the run finishes
  const liveItems = live.filter((x) => x.anchor).map((x, k) => ({ id: `L${k}`, author: x.author, text: `${x.kind}: ${x.text}`, anchor: x.anchor, occ: 0, live: true }));
  const list = [...list0, ...liveItems];
  const revGroups = groupRevs(revs);
  const revFor = (n) => n.text?.startsWith('Suggestion:') && revGroups.find((g) => g.paragraph === n.paragraph && [g.del, g.ins].filter(Boolean).some((x) => n.anchor.includes(x)));

  // 1. faint Word-yellow highlight on the anchor text of every comment: ONE set per kind of comment (the editor allows 32 sets in all)
  useEffect(() => {
    let tries = 0; let t; const names = new Set();
    const COL = { live: 'rgba(13,148,136,.20)' };
    const go = () => {
      const ed = edRef.current?.getEditor?.(); if (!ed) return false;
      let missing = 0; const by = {}; const ord = {};
      for (const n of list) {
        const q = String(n.anchor || '').replace(/\s+/g, ' ').trim(); if (q.length < 4) continue;
        let r = null; try { const hits = ed.findMatches([q.slice(0, 160)]).flat(); r = hits[Math.min(n.occ || 0, hits.length - 1)]; } catch { /* editor not ready */ }
        if (!r) { missing++; continue; }
        (by[setKind(n)] ||= []).push(r); (ord[setKind(n)] ||= []).push(n.id);
      }
      for (const [k, rs] of Object.entries(by)) { const name = `wbn-${k}`; try { ed.setHighlights(name, rs, { className: `wb-nt wb-nt-k-${k}`, color: COL[k] || 'rgba(250,204,21,.22)', priority: 1 }); names.add(name); } catch { missing++; } }
      order.current = ord; marked.current = new WeakMap();   // new ranges: forget which band was whose
      for (const name of names) if (!by[name.slice(4)]) { try { ed.clearHighlights(name); } catch { /* gone */ } }
      return missing === 0;
    };
    const run = () => { if (!go() && tries++ < 40) t = setTimeout(run, 500); };   // keep trying while the page is still laying out
    t = setTimeout(run, 300);
    const watch = setInterval(() => { if (list.length && !document.querySelector('.wb-nt')) go(); }, 1500);   // the editor drops every highlight when it refreshes the document: put them back
    return () => { clearTimeout(t); clearInterval(watch); const ed = edRef.current?.getEditor?.(); try { names.forEach((n) => ed?.clearHighlights(n)); } catch { /* editor already gone */ } };
  }, [sig, ver]);

  // which painted band belongs to which comment: ask the editor which set and range sits under the band's centre
  const bands = () => {
    const ed = edRef.current?.getEditor?.(); const out = new Map();   // comment id -> its topmost band
    for (const el of document.querySelectorAll('.wb-nt')) {
      const k = /wb-nt-k-([a-z]+)/.exec(el.className)?.[1]; if (!k) continue;
      let id = marked.current.get(el);
      if (id === undefined) {
        id = null; const r = el.getBoundingClientRect();
        if (ed && r.width > 0 && r.height > 0) { try { const h = ed.getHighlightsAt(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2).find((x) => x.name === `wbn-${k}`); if (h) id = order.current[k]?.[h.index] ?? null; } catch { /* page not painted */ } }
        marked.current.set(el, id);
      }
      if (id == null) continue; const top = el.getBoundingClientRect().top; const cur = out.get(id);
      if (!cur || top < cur.getBoundingClientRect().top) out.set(id, el);
    }
    return out;
  };
  const markFor = (n) => bands().get(n.id) || null;

  // 2. measure where each anchor is on screen and stack the cards in the column
  useEffect(() => {
    let raf = 0; let last = '';
    const place = () => {
      raf = 0; const c = col.current; if (!c) return;
      const top0 = c.getBoundingClientRect().top; const rows = [];
      const bm = bands(); for (const n of list) { const el = bm.get(n.id); if (el) rows.push({ id: n.id, y: el.getBoundingClientRect().top - top0 }); }
      const found = new Set(rows.map((r) => r.id));
      let fallback = rows.length ? Math.max(...rows.map((r) => r.y)) + 100 : 40;
      for (const n of list) if (!found.has(n.id)) { rows.push({ id: n.id, y: fallback }); fallback += (cardEls.current[n.id]?.offsetHeight || 64) + 6; }
      rows.sort((a, b) => a.y - b.y); let floor = -1e9; const out = {};
      for (const r of rows) { const h = cardEls.current[r.id]?.offsetHeight || 64; const y = Math.max(r.y, floor); out[r.id] = Math.round(y); floor = y + h + 6; }
      const sig = JSON.stringify(out); if (sig !== last) { last = sig; setPos(out); }
    };
    const kick = () => { if (!raf) raf = requestAnimationFrame(place); };
    const iv = setInterval(kick, 300); document.addEventListener('scroll', kick, true); window.addEventListener('resize', kick); kick();
    return () => { clearInterval(iv); document.removeEventListener('scroll', kick, true); window.removeEventListener('resize', kick); cancelAnimationFrame(raf); };
  }, [sig, ver, open]);

  useEffect(() => { // phone: tap a highlighted passage to read its comment in the bottom sheet
    if (!collapsed && !onPhoneSelect) { setPop(null); return undefined; }
    const tap = (e) => {
      if (e.target?.closest?.('.wb-pop')) return; // card controls must not dismiss the card
      const el = e.target?.closest?.('.wb-nt');
      if (el) bands();
      const id = el ? marked.current.get(el) : null;
      if (id != null && onPhoneSelect) { const n = list.find((x) => String(x.id) === String(id)); if (n) onPhoneSelect(n); return; }
      if (!collapsed) return;
      setReplying(false); setReply('');
      setPop(id != null ? { id: String(id), rect: el.getBoundingClientRect() } : null);
    };
    document.addEventListener('click', tap, true); return () => document.removeEventListener('click', tap, true);
  }, [collapsed, sig, onPhoneSelect]);

  const jump = (n) => { setOpen(open === n.id ? null : n.id); markFor(n)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  const doit = async (body) => {
    if (!path || !onChanged) return;
    setBusy(true);
    try { await api.act(path, body); await onChanged(); setPop(null); setReplying(false); setReply(''); }
    catch (e) { alert(`Could not do that (${e.status || e.message}): ${e.body?.error || ''}`); }
    setBusy(false);
  };
  if (collapsed) {
    const n = pop && list.find((x) => String(x.id) === String(pop.id));
    if (!n) return null;
    const top = Math.min(Math.max(8, pop.rect.bottom + 8), Math.max(8, window.innerHeight - 220));
    return (<div className="wb-pop" style={{ top }} role="dialog" aria-label="Comment">
      <div className="wc-h"><b>{who(n.author)}</b>{parts(n).tag && <span className="wc-tag">{parts(n).tag}</span>}<button onClick={() => setPop(null)} aria-label="Close comment">×</button></div>
      <div className="wc-t">{parts(n).body}</div>
      {n.displayReplies?.map((r, i) => <div className="wc-t" key={i}><b>{who(r.author)}</b><p>{r.text}</p></div>)}
      {revFor(n) && <div className="wc-actions"><button disabled={busy} onClick={() => doit({ action: 'accept', ids: revFor(n).ids })}>Accept</button><button disabled={busy} onClick={() => doit({ action: 'reject', ids: revFor(n).ids })}>Reject</button></div>}
      {!n.live && <div className="wc-actions">
        <button disabled={busy} onClick={() => setReplying(!replying)}>Reply</button>
        <button disabled={busy} onClick={() => doit({ action: 'resolve', id: n.id, resolved: !n.resolved })}>{n.resolved ? 'Reopen' : 'Resolve'}</button>
      </div>}
      {replying && <div className="wc-reply"><textarea rows={2} value={reply} autoFocus onChange={(e) => setReply(e.target.value)} placeholder="Reply to this comment…" /><button disabled={busy || !reply.trim()} onClick={() => doit({ action: 'reply', id: n.id, text: reply })}>Send</button></div>}
    </div>);
  }
  return (
    <div className="wb-margin" ref={col}>
      <div className="wb-margin-head"><b>Comments</b> <span className="meta">{list0.length}{liveItems.length ? ` · ${liveItems.length} new` : ''}</span><button onClick={onClose} title="Hide the comment column">×</button></div>
      {list.map((n) => {
        const top = pos[n.id]; const k = kind(n); const on = open === n.id;
        return (
          <div key={n.id} ref={(el) => { cardEls.current[n.id] = el; }} className={`wb-card k-${k} ${on ? 'open' : ''} ${n.live ? 'live' : ''}`} style={{ transform: `translateY(${top ?? -9999}px)`, visibility: top == null ? 'hidden' : 'visible' }} onClick={() => jump(n)}>
            <div className="wc-h"><b>{who(n.author)}</b>{n.live ? <span className="wc-tag">new</span> : parts(n).tag && <span className="wc-tag">{parts(n).tag}</span>}</div>
            <div className="wc-t">{parts(n).body}</div>
            {n.displayReplies?.map((r, i) => <div className="wc-t" key={i}><b>{who(r.author)}</b><p>{r.text}</p></div>)}
          </div>
        );
      })}
    </div>
  );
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
