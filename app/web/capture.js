const f = document.getElementById('f'), t = document.getElementById('t'), s = document.getElementById('s');
f.addEventListener('submit', async (e) => {
  e.preventDefault(); const text = t.value.trim(); if (!text) return; s.textContent = 'Saving...';
  try { const r = await fetch('/actions/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status); s.textContent = 'Saved'; t.value = ''; window.close(); }
  catch (x) { s.textContent = 'Not saved: ' + x.message; }
});
