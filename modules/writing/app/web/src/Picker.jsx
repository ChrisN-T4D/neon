import React, { useEffect, useRef, useState } from 'react';
import * as api from './api.js';

export default function Picker({ onPick, onCancel, modal, start, onImport }) {
  const [dir, setDir] = useState(start && start.startsWith('Documents') ? start : 'Documents');
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const recent = JSON.parse(localStorage.getItem('wb.recent') || '[]');
  const [newest, setNewest] = useState(null);
  useEffect(() => { api.recentDocs().then(setNewest).catch(() => setNewest([])); }, []);
  useEffect(() => { setItems(null); setErr(''); api.ls(dir).then((r) => setItems(r.items)).catch((e) => setErr(e.status === 401 ? 'token rejected' : `could not list (${e.status || e.message})`)); }, [dir]);
  const pick = (p) => { localStorage.setItem('wb.recent', JSON.stringify([p, ...recent.filter((x) => x !== p)].slice(0, 6))); onPick(p); };
  const file = useRef(null); const [busy, setBusy] = useState(false);
  const upload = async (f) => { setErr(''); setBusy(true); try { const uploadDir = 'Documents/Uploads'; const r = await api.addPaper(uploadDir, f); pick(`${uploadDir}/${r.file}`); } catch (e) { setErr(`could not upload: ${e.body?.error || e.status || e.message}`); } setBusy(false); };
  const crumbs = dir.split('/');
  const box = (
    <div className="picker">
      <div className="ph"><h2>Open a document</h2>{onCancel && <button onClick={onCancel}>Cancel</button>}</div>
      <div className="row" style={{ margin: '6px 0' }}><button disabled={busy} onClick={() => file.current?.click()}>{busy ? 'Uploading…' : 'Upload from this computer…'}</button><input ref={file} type="file" accept=".docx,.pdf,.html,.htm,.txt" hidden onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) upload(f); }} /><span className="meta">saved into <b>Documents/Uploads</b>, then opened (PDF and text files are converted to Word)</span></div>
      {onImport && <div className="row" style={{ margin: '6px 0' }}><button onClick={onImport}>Import a Canvas zip…</button><span className="meta">unpack a submissions zip from your documents into a folder of papers</span></div>}
      {newest && newest.length > 0 && (
        <div className="newest"><span className="meta">Recently changed, all folders</span>
          {newest.map((d) => (<button key={d.path} onClick={() => pick(d.path)} title={d.path}><span>{d.name}</span><span className="meta">{d.folder.replace(/^Documents\/?/, '') || 'Documents'} · {new Date(d.modified).toLocaleDateString()}</span></button>))}
        </div>)}
      {recent.length > 0 && <div className="recent"><span className="meta">Recent</span>{recent.map((r) => <button key={r} onClick={() => pick(r)} title={r}>{r.split('/').pop()}</button>)}</div>}
      <div className="crumbs">{crumbs.map((c, i) => <span key={i}><button onClick={() => setDir(crumbs.slice(0, i + 1).join('/'))}>{c}</button>{i < crumbs.length - 1 && ' / '}</span>)}</div>
      {err && <p className="status">{err}</p>}
      {!items && !err && <p className="empty">Loading…</p>}
      {items && items.length === 0 && <p className="empty">No folders or .docx files here.</p>}
      <ul>
        {items?.map((it) => (
          <li key={it.path}><button onClick={() => (it.dir ? setDir(it.path) : pick(it.path))}>
            <span>{it.dir ? '▸ ' : ''}{it.name}</span>
            {!it.dir && <span className="meta">{Math.round(it.size / 1024)} KB · {new Date(it.modified).toLocaleDateString()}</span>}
          </button></li>))}
      </ul>
    </div>
  );
  return modal ? <div className="modal">{box}</div> : <div className="login wide">{box}</div>;
}
