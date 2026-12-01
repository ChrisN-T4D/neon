// The research lane (docs/NEON-PROJECTS-PLAN.md, phase 5c). A lookup like "what do chapters 9-17 cover" is one job instead of a card per
// command: Neon's code lists the files in ONE approved folder (Nextcloud or a device), reads their text (PDFs page by page), and picks the
// passages that best match the question (core/research/excerpts.mjs); the local model (Strata) answers from those passages only, citing them.
// The model never gets tools or the folder: the code decides what it reads. Read-only throughout.
//
// allow(path) is the caller's wall for each file (a cloud caller never gets a student-data or secret file; the gateway tool decides it), so a
// folder with a walled subfolder still works: that subfolder is skipped and the answer says how many files were left out.
import { chunkPages, scoreChunks, pickChunks } from './excerpts.mjs';

const TEXT = /\.(txt|md|markdown|csv|tsv|json|html?)$/i, PDF = /\.pdf$/i;
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// An HTML page is read as its words: scripts, styles and tags go, the common entities come back.
const textOf = (path, raw) => (/\.html?$/i.test(path) ? String(raw).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"') : String(raw));
const stdout = (r) => String(r?.output ?? '').split('\n[stderr]\n')[0];

export const LIMITS = Object.freeze({ files: 120, depth: 4, chars: 4_000_000, pdfPages: 800, pdfBytes: 80_000_000, budget: 24000, timeoutMs: 300000 });

export function createResearch({ nextcloud = null, devices = null, readPdf = null, llm = () => null, fetchImpl = fetch, limits = LIMITS, log = () => {} }) {
  // ---- what a source can do: list a folder's files, and give one file's pages (an array of page texts)
  const sources = {
    nextcloud: {
      async files(folder) {
        if (!nextcloud?.entries) throw new Error('Nextcloud is not set up on this Neon');
        const out = [], walk = async (dir, depth) => {
          if (out.length >= limits.files || depth > limits.depth) return;
          for (const e of await nextcloud.entries(dir)) {
            const p = `${dir.replace(/\/+$/, '')}/${e.name}`;
            if (e.dir) await walk(p, depth + 1); else if (TEXT.test(e.name) || PDF.test(e.name)) out.push({ path: p, size: e.size });
            if (out.length >= limits.files) return;
          }
        };
        await walk(folder, 0); return out;
      },
      async pages(file) {
        const bytes = Buffer.from(await nextcloud.bytes(file.path));
        if (PDF.test(file.path)) { if (bytes.length > limits.pdfBytes) throw new Error('too large'); const r = await readPdf(bytes, { maxPages: limits.pdfPages }); return r.text.split('\f'); }
        return [textOf(file.path, bytes.toString('utf8'))];
      },
    },
    device: {
      async files(folder, device) {
        if (!devices) throw new Error('no devices');
        const r = await devices.runCommand(device, `find ${q(folder)} -maxdepth ${limits.depth + 1} -type f \\( -iname '*.txt' -o -iname '*.md' -o -iname '*.markdown' -o -iname '*.csv' -o -iname '*.pdf' -o -iname '*.html' \\) -not -path '*/.*' | head -n ${limits.files}`, { approved: true, timeout: 60000 });
        if (!r.ok) throw new Error(`listing ${folder} failed (exit ${r.code})`);
        return stdout(r).split('\n').map((s) => s.trim()).filter(Boolean).map((path) => ({ path }));
      },
      async pages(file, device) {
        if (PDF.test(file.path)) { // the device's own pdftotext: pages are separated by form feeds
          const r = await devices.runCommand(device, `pdftotext -l ${limits.pdfPages} -layout ${q(file.path)} -`, { approved: true, timeout: 120000 });
          if (!r.ok) throw new Error(`pdftotext failed (exit ${r.code})`);
          return stdout(r).split('\f');
        }
        return [textOf(file.path, await devices.readFile(device, file.path))];
      },
    },
  };

  async function ask(question, picked) {
    const m = llm(); if (!m?.baseUrl) throw new Error('no local model is set up (Settings > Engines)');
    const excerpts = picked.map((c) => `[${c.n}] ${c.file}${c.page ? `, page ${c.page}` : ''}\n${c.text}`).join('\n\n');
    const r = await fetchImpl(`${m.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(limits.timeoutMs),
      headers: { 'content-type': 'application/json', 'x-deep-job': 'research', ...(m.apiKey ? { authorization: `Bearer ${m.apiKey}` } : {}) },
      body: JSON.stringify({ model: m.model, temperature: 0.2, max_tokens: 700, chat_template_kwargs: { enable_thinking: false },
        messages: [{ role: 'system', content: 'You answer a question using only the numbered excerpts from the user\'s files. Cite every fact with its excerpt number in square brackets, like [3]. If the excerpts do not contain the answer, say so plainly and say what they do cover. Plain sentences, no preamble, at most 250 words.' },
          { role: 'user', content: `Question: ${question}\n\nExcerpts:\n${excerpts}` }] }) });
    if (!r.ok) throw new Error(`the local model answered ${r.status}`);
    return String((await r.json()).choices?.[0]?.message?.content ?? '').trim();
  }

  return {
    // -> { answer, sources: [{ n, file, page }], files, pages, skipped, passages }
    async run({ source = 'nextcloud', device = null, folder, question, allow = () => true }) {
      const src = sources[source]; if (!src) throw new Error(`unknown source ${source}`);
      const listed = await src.files(folder, device), files = listed.filter((f) => allow(f.path)), skipped = listed.length - files.length;
      let chunks = [], pages = 0, chars = 0, unreadable = 0;
      for (const f of files) {
        if (chars >= limits.chars) break;
        let ps; try { ps = await src.pages(f, device); } catch (e) { unreadable += 1; log(`research: ${f.path}: ${e.message}`); continue; }
        pages += ps.length; chars += ps.reduce((n, p) => n + p.length, 0);
        chunks = chunks.concat(chunkPages(f.path, ps));
      }
      const picked = pickChunks(scoreChunks(chunks, question), { budget: limits.budget });
      if (!picked.length) return { answer: `Nothing in ${folder} matched the question${files.length ? '' : ' (no readable text or PDF files there)'}.`, sources: [], files: files.length, pages, skipped, unreadable, passages: 0 };
      const answer = await ask(question, picked);
      const cited = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
      return { answer, sources: picked.filter((c) => cited.has(c.n)).map(({ n, file, page }) => ({ n, file, page })), files: files.length, pages, skipped, unreadable, passages: picked.length };
    },
  };
}

// The message a finished research job leaves in the conversation that asked for it.
export function researchText({ folder, question }, r) {
  const src = r.sources.length ? `\n\nSources:\n${r.sources.map((s) => `[${s.n}] ${s.file}${s.page ? `, page ${s.page}` : ''}`).join('\n')}` : '';
  const left = [r.skipped ? `${r.skipped} file${r.skipped === 1 ? '' : 's'} left out by the walls` : '', r.unreadable ? `${r.unreadable} unreadable` : ''].filter(Boolean).join(', ');
  return `[Research result for ${folder}]\nQuestion: ${question}\n\n${r.answer}${src}\n\n(Strata read ${r.files} file${r.files === 1 ? '' : 's'}, ${r.pages} page${r.pages === 1 ? '' : 's'}; ${r.passages} passage${r.passages === 1 ? '' : 's'} used${left ? `; ${left}` : ''}.)`;
}
