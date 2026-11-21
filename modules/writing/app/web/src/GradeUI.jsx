import React, { useEffect, useRef, useState } from 'react';
import * as api from './api.js';

const ICON = { graded: '✓', running: '▸', queued: '○', failed: '✗', ungraded: '·' };

/** Left column of the Grade workspace: the class's papers, with Previous / Next. */
/** Start grading every paper in the folder, one after another, with this folder's rubric; watch it, pause it, stop it. */
function BatchBar({ papers, config }) {
  const folder = papers?.folder; const list = papers?.papers || [];
  const [bs, setBs] = useState([]); const [ask, setAsk] = useState(false); const [refs, setRefs] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const load = () => { if (folder) api.batches(folder).then(setBs).catch(() => {}); };
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [folder]);
  const cur = bs.find((b) => ['running', 'paused'].includes(b.state));
  const todo = list.filter((p) => p.status !== 'graded').length; const has = !!String(config?.rubric || '').trim();
  const start = async () => {
    setBusy(true); setErr('');
    try { await api.batchCreate({ folder, name: folder.split('/').pop(), config: { assignment: config.assignment, rubric: config.rubric, max_points: config.max_points, rubric_source: config.rubric_source, experts: config.experts, refcheck: refs } }); setAsk(false); load(); }
    catch (e) { setErr(e.body?.error || `Could not start (${e.status || e.message})`); }
    setBusy(false);
  };
  const ctl = async (action) => { try { await api.batchControl(cur.id, action); load(); } catch (e) { setErr(e.body?.error || `Could not ${action}`); } };
  if (!folder) return null;
  if (cur) {
    const c = cur.counts || {}; const total = Object.values(c).reduce((a, n) => a + n, 0); const done = (c.done || 0) + (c.skipped || 0);
    return (
      <div className="batchbar">
        <div><b>{cur.state === 'paused' ? 'Batch paused' : 'Grading the class'}</b> <span className="meta">{done} of {total} done{c.running ? ' · 1 in progress' : ''}{c.failed ? ` · ${c.failed} failed` : ''}</span></div>
        <div className="row nav2">
          {cur.state === 'paused' ? <button onClick={() => ctl('resume')}>▶ Resume</button> : <button onClick={() => ctl('pause')} title="Finish the paper in progress, then wait">⏸ Pause</button>}
          <button onClick={() => window.confirm('Stop the batch? The paper in progress finishes; the rest are not graded.') && ctl('cancel')}>■ Stop</button>
        </div>
        {err && <div className="status err">{err}</div>}
      </div>
    );
  }
  return (
    <div className="batchbar">
      <div className="row nav2"><button className="go" disabled={!list.length || !has} onClick={() => setAsk(!ask)} title={has ? 'Grade every paper in this folder, one after another, using this folder\'s rubric' : 'Set up the rubric first (Grade tab, Rubric)'}>▶ Grade all papers</button></div>
      {!has && list.length > 0 && <div className="meta">Set up the rubric first (Grade tab).</div>}
      {ask && (
        <div className="batchask">
          <div><b>{todo}</b> paper{todo === 1 ? '' : 's'} to grade{list.length - todo > 0 ? <span className="meta"> · {list.length - todo} already graded stay as they are</span> : null}</div>
          <div className="meta">Rubric: {config?.rubric_source?.name || 'the one set up for this folder'} · {config?.max_points} points. One paper at a time, every check on; it keeps going if one fails.</div>
          <label className="chk"><input type="checkbox" checked={refs} onChange={(e) => setRefs(e.target.checked)} /> Reference check (looks up the reference list online)</label>
          <div className="row nav2"><button className="go" disabled={busy || todo === 0} onClick={start}>{busy ? 'Starting…' : `Start (${todo})`}</button><button onClick={() => setAsk(false)}>Cancel</button></div>
          {todo === 0 && <div className="meta">Every paper here is already graded.</div>}
          {err && <div className="status err">{err}</div>}
        </div>
      )}
    </div>
  );
}

/** Close out the set: make every student file, write the scores CSV, and mark the folder finished (reopen any time). */
function CloseOut({ folder, onCloseDocs }) {
  const [st, setSt] = useState(null); const [ask, setAsk] = useState(false); const [files, setFiles] = useState(true); const [force, setForce] = useState(false); const [err, setErr] = useState('');
  const load = () => { if (folder) api.closeoutStatus(folder).then(setSt).catch(() => {}); };
  useEffect(() => { setSt(null); setAsk(false); load(); }, [folder]);
  useEffect(() => { if (!st?.job?.running) return; const t = setInterval(load, 1500); return () => clearInterval(t); }, [st?.job?.running, folder]);
  if (!folder || !st || !st.papers) return null;
  const job = st.job; const c = st.closed; const open = st.ungraded.length + st.undecided.length;
  const go = async () => { setErr(''); try { await api.closeoutDo(folder, { make_files: files, force }); setAsk(false); load(); } catch (e) { setErr(e.body?.error || `Could not start (${e.status})`); } };
  if (job?.running) return <div className="batchbar"><b>Closing out…</b> <span className="meta">{job.done} of {job.of}{job.current ? ` · ${job.current.slice(0, 30)}` : ''}</span></div>;
  if (c) return (
    <div className="batchbar closed">
      <div><b>✓ Finished</b> <span className="meta">{new Date(c.closed_at).toLocaleDateString()} · {c.graded} graded{c.student_files ? ` · ${c.student_files} student file sets` : ''}</span></div>
      <div className="meta">Scores: {c.csv.split('/').slice(-2).join('/')}{c.failed?.length ? ` · ${c.failed.length} could not be written` : ''}{c.ungraded?.length ? ` · ${c.ungraded.length} left ungraded` : ''}</div>
      <div className="row nav2"><button className="go" onClick={onCloseDocs} title="Close the open paper and return to the file picker, so nothing stays open">Close documents</button><button onClick={async () => { await api.closeoutDo(folder, { action: 'reopen' }); load(); }} title="Only clears the Finished mark; nothing is deleted">Reopen</button></div>
    </div>);
  return (
    <div className="batchbar">
      {job?.error && <div className="status err">Close-out stopped: {job.error}</div>}
      <div className="row nav2"><button disabled={st.grading || !st.papers} onClick={() => setAsk(!ask)} title={st.grading ? 'A batch is still grading this folder' : 'Make the student files, write the scores list and mark this set finished'}>✔ Finish grading set…</button></div>
      {ask && (
        <div className="batchask">
          <div><b>{st.reviewed}</b> of {st.papers} paper{st.papers === 1 ? '' : 's'} graded and fully reviewed.</div>
          {st.ungraded.length > 0 && <div className="meta" style={{ color: '#b45309' }}>Not graded yet: {st.ungraded.slice(0, 6).join(', ')}{st.ungraded.length > 6 ? ` +${st.ungraded.length - 6} more` : ''}</div>}
          {st.undecided.length > 0 && <div className="meta" style={{ color: '#b45309' }}>Deductions still waiting for you: {st.undecided.slice(0, 6).map((u) => `${u.name} (${u.pending})`).join(', ')}{st.undecided.length > 6 ? ` +${st.undecided.length - 6} more` : ''}</div>}
          <label className="chk"><input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} /> Make the student files (returned paper + score sheet) for every graded paper</label>
          <div className="meta">Also writes a scores list (CSV) in the Feedback folder for entering grades. Nothing is sent to students or Canvas.</div>
          {open > 0 && <label className="chk"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Finish anyway (undecided deductions count as accepted; ungraded papers are left out)</label>}
          <div className="row nav2"><button className="go" disabled={(open > 0 && !force) || st.reviewed + st.undecided.length === 0} onClick={go}>Finish</button><button onClick={() => setAsk(false)}>Cancel</button></div>
          {err && <div className="status err">{err}</div>}
        </div>)}
    </div>);
}

export function PaperList({ papers, idx, path, onOpen, onPrev, onNext, onImport, onAdded, onCloseDocs, config }) {
  const [adding, setAdding] = useState(''); const pick = useRef(null);
  const add = async (files) => { const out = []; for (const f of files) { setAdding(`Adding ${f.name}…`); try { const r = await api.addPaper(papers.folder, f); out.push(r.converted ? `${r.file} (converted from ${r.from})` : r.file); } catch (e) { out.push(`${f.name}: ${e.body?.error || e.status}`); } } setAdding(out.join(' · ')); onAdded?.(); setTimeout(() => setAdding(''), 8000); };
  const list = papers?.papers || [];
  const done = list.filter((p) => p.status === 'graded').length;
  return (
    <aside className="plist">
      <div className="ph2"><b>Papers</b><span className="meta">{list.length ? `${done} of ${list.length} graded` : ''}</span></div>
      <BatchBar papers={papers} config={config} />
      <CloseOut folder={papers?.folder} onCloseDocs={onCloseDocs} />
      <div className="row nav2"><button disabled={!papers?.folder || !!adding && adding.startsWith('Adding')} onClick={() => pick.current?.click()} title="Add another student's paper (.docx, or a PDF / text file that gets converted) to this folder">Add paper…</button><input ref={pick} type="file" multiple accept=".docx,.pdf,.html,.htm,.txt" hidden onChange={(e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) add(fs); }} /></div>
      {adding && <div className="meta" style={{ padding: '0 10px' }}>{adding}</div>}
      <div className="row nav2"><button onClick={onImport} title="Unpack a Canvas submissions zip that is in your documents into a folder of papers">Import Canvas zip…</button></div>
      <div className="row nav2"><button onClick={onPrev} disabled={idx <= 0} title="Previous paper: [ or Alt+["> ← Prev</button><button onClick={onNext} disabled={idx < 0 || idx >= list.length - 1} title="Next paper: ] or Alt+]">Next →</button></div>
      {idx >= 0 && <div className="meta" style={{ padding: '0 10px' }}>{idx + 1} of {list.length} · keys [ ]  (Alt+[ ] while typing)</div>}
      <div className="plist-body">
        {!papers && <p className="empty" style={{ padding: 10 }}>Loading…</p>}
        {list.map((p) => (
          <button key={p.path} className={`pitem ${p.status} ${p.path === path ? 'cur' : ''}`} onClick={() => p.path !== path && onOpen(p.path)} title={p.name}>
            <span className="pi">{ICON[p.status] || '·'}</span>
            <span className="pn">{p.name.replace(/\.docx$/i, '')}</span>
            <span className="ps">{p.total != null ? `${p.total}/${p.max}` : ''}{p.overruled ? ' ✎' : ''}</span>
          </button>))}
        {papers && list.length === 0 && <p className="empty" style={{ padding: 10 }}>No .docx papers in this folder.</p>}
      </div>
      <div className="plegend meta">✓ graded · ▸ grading · ○ waiting · ✗ failed · ✎ you overruled</div>
    </aside>
  );
}

/** Strip above the paper: switch each overlay on or off, with a legend. */
export function OverlayBar({ overlays, setOverlays, counts, rec, margin, setMargin }) {
  const t = (k) => setOverlays({ ...overlays, [k]: !overlays[k] });
  return (
    <div className="ovbar">
      <span className="meta">Overlays</span>
      <button className={`ov ${overlays.rubric ? 'on' : ''}`} onClick={() => t('rubric')} title="Each rubric criterion on the text it was scored from, with its points"><i className="sw rub" /> Rubric evidence {counts.rubric ? <b>{counts.rubric}</b> : null}</button>
      <button className={`ov ${overlays.apa ? 'on' : ''}`} onClick={() => t('apa')} title="APA, grammar and coherence problems the section checks found"><i className="sw apa" /> <i className="sw gram" /> <i className="sw coh" /> <i className="sw ana" /> APA · grammar · clarity · analysis {counts.apa ? <b>{counts.apa}</b> : null}</button>
      <button className={`ov ${overlays.integrity ? 'on' : ''}`} onClick={() => t('integrity')} title="Passages the Integrity tab lists: shared wording, formatting that differs, claims with no source, wording patterns"><i className="sw int" /> Integrity notes {counts.integrity ? <b>{counts.integrity}</b> : null}</button>
      <button className={`ov ${overlays.refs ? 'on' : ''}`} onClick={() => t('refs')} title="References that could not be found, close-but-different matches, and citations missing from the reference list"><i className="sw ref" /> References {counts.refs ? <b>{counts.refs}</b> : null}</button>
      <button className={`ov ${margin ? 'on' : ''}`} onClick={() => setMargin(!margin)} title="Word-style column of comment cards beside the page, lined up with the text they are about">💬 Comments column</button>
      <button className={`ov ${overlays.bubbles ? 'on' : ''}`} onClick={() => t('bubbles')} title="Hover or click a highlight to read its comment in a bubble beside it">Hover bubbles</button>
      {!rec && <span className="meta">Grade this paper to see overlays.</span>}
    </div>
  );
}

/** Pick a Canvas zip in the documents folder, unpack it into a folder of papers, show what happened. */
export function Importer({ onClose, onOpen }) {
  const [dir, setDir] = useState('Grading'); const [items, setItems] = useState(null);
  const [zip, setZip] = useState(null); const [dest, setDest] = useState(''); const [job, setJob] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { if (zip) return; setItems(null); api.ls(dir, 'zip').then((r) => setItems(r.items)).catch(() => setItems([])); }, [dir, zip]);
  useEffect(() => { if (!job?.running) return; const t = setInterval(() => api.importStatus().then(setJob).catch(() => {}), 1500); return () => clearInterval(t); }, [job?.running]);
  const choose = (p) => { setZip(p); setDest(p.replace(/\.zip$/i, '')); };
  const start = async () => { setErr(''); try { await api.importCanvas(zip, dest); setJob(await api.importStatus()); } catch (e) { setErr(e.body?.error || `Could not start (${e.status})`); } };
  const r = job?.report;
  const first = r ? [...r.imported, ...r.converted].map((x) => x.file).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0] : null;
  return (
    <div className="modal"><div className="picker">
      <div className="ph"><h2>Import Canvas submissions</h2><button onClick={onClose}>{r ? 'Close' : 'Cancel'}</button></div>
      <p className="meta">Download the submissions zip from Canvas, put it in your Documents folder, then pick it here. Word files are copied unchanged; PDFs, text entries and text files become text-only Word files (originals kept). Everything stays on this machine.</p>
      {!zip && (<>
        <div className="crumbs meta">{dir}</div>
        {dir !== 'Grading' && <button onClick={() => setDir(dir.split('/').slice(0, -1).join('/') || 'Grading')}>← up</button>}
        <ul>{(items || []).map((i) => <li key={i.path}><button onClick={() => (i.dir ? setDir(i.path) : choose(i.path))}><span>{i.dir ? '▸ ' : ''}{i.name}</span>{!i.dir && <span className="meta">{Math.round(i.size / 1048576)} MB</span>}</button></li>)}</ul>
        {items && items.length === 0 && <p className="empty">No folders or .zip files here.</p>}
      </>)}
      {zip && !job && (<div className="wiz"><div><b>{zip.split('/').pop()}</b></div>
        <label className="meta">Put the papers in this folder<input value={dest} onChange={(e) => setDest(e.target.value)} /></label>
        {err && <div className="status err">{err}</div>}
        <div className="row"><button className="go" onClick={start}>Import</button><button onClick={() => setZip(null)}>Pick another</button></div></div>)}
      {job?.running && <div className="working"><b>● Importing…</b> <span className="meta">{job.current || ''}</span></div>}
      {job?.error && <div className="status err">{job.error}</div>}
      {r && (<div className="wiz">
        <div><b>Done.</b> {r.imported.length} Word file(s) copied unchanged, {r.converted.length} converted, {r.skipped.length} skipped. {r.students} student(s).</div>
        {r.skipped.length > 0 && <div className="meta warnb">Skipped: {r.skipped.slice(0, 6).map((s) => `${s.key}: ${s.why}`).join(' · ')}</div>}
        {r.no_document.length > 0 && <div className="meta warnb">No document from: {r.no_document.join(', ')} (only video, audio or images)</div>}
        {r.multiple_files.length > 0 && <div className="meta">More than one file: {r.multiple_files.join(', ')}</div>}
        {Object.keys(r.other_files).length > 0 && <div className="meta">Not imported: {Object.entries(r.other_files).map(([k, n]) => `${n} × ${k}`).join(', ')}</div>}
        <div className="meta">A full report is saved as _import-report.md in the folder.</div>
        {first && <div className="row"><button className="go" onClick={() => onOpen(`${job.dest}/${first}`)}>Open the first paper</button></div>}
      </div>)}
    </div></div>
  );
}
