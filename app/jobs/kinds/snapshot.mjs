// Repo snapshot: each night, the work in progress in the repos you list is recorded as a commit on refs/snapshots/daily (jobs/snapshot/snapshot.py,
// run on the workspace device where the repos live). Your branches, staged changes and files are never touched, and nothing is pushed.
// Secret-looking files, student data and big files are held back and reported by path only.
import { ensureCard, PROJECT_FIELD } from '../card.mjs';

const SCRIPT = new URL('../snapshot/snapshot.py', import.meta.url).pathname;

export function repoPaths(list, root) {
  return list.map((p) => {
    const abs = p.startsWith('/') ? p : `${root}/${p.replace(/^\.?\/+/, '')}`;
    if (/(^|\/)\.\.(\/|$)/.test(abs) || !abs.startsWith(`${root}/`)) throw Object.assign(new Error(`${p}: repos must be inside your workspace`), { tool: true });
    return abs.replace(/\/+$/, '');
  });
}

export function report(r) {
  const rec = r.repos.filter((x) => x.status === 'committed'), same = r.repos.filter((x) => x.status === 'unchanged').map((x) => x.repo);
  const held = r.repos.flatMap((x) => x.held_back.map((h) => [x.repo, h])), clutter = r.repos.reduce((n, x) => n + (x.clutter ?? 0), 0);
  const lines = ['Recorded the day\'s work in progress in each repo as a commit on `refs/snapshots/daily`. Your branches, staged changes and files are never touched, and nothing is pushed.', '',
    rec.length ? '**Recorded**' : '**Nothing new to record today.**', ...rec.map((x) => `- ${x.repo} (${x.branch ?? ''}): ${x.files} file(s), +${x.added} -${x.deleted}, commit ${x.commit}`)];
  if (same.length) lines.push('', `No changes since the last snapshot: ${same.join(', ')}`);
  if (held.length) lines.push('', '**Held back, not recorded** (secret-looking, student data, or too big; the file itself is untouched):', ...held.map(([repo, h]) => `- ${repo}: \`${h.path}\` (${h.reason})`));
  if (clutter) lines.push('', `Left out as backup, cache or log files: ${clutter}.`);
  if (r.errors.length) lines.push('', '**Problems:**', ...r.errors.map((x) => `- ${x.repo}: ${x.error}`));
  lines.push('', 'Look at a day: `git -C <repo> log --stat refs/snapshots/daily`. Get a file back: `git -C <repo> restore --source=refs/snapshots/daily -- <file>`.');
  return { text: lines.join('\n'), rec: rec.length, held: held.length };
}

export const repoSnapshot = {
  id: 'repo-snapshot', builtin: true, label: 'Daily repo snapshot', schedule: { cron: '45 23 * * *' }, needs: 'the workspace device',
  about: 'Each night, records the work in progress in the repos you list as a commit on a side ref, so a lost change can be got back. Never touches your branches; never pushes.',
  settings: [{ key: 'repos', label: 'Repos in your workspace (one per line)', type: 'list', default: [], max: 40 }, { key: 'maxFileMB', label: 'Leave out files bigger than (MB)', type: 'number', default: 5, min: 1, max: 100 }, { key: 'card', label: 'Keep a report card on the Board', type: 'boolean', default: true }, PROJECT_FIELD],
  available: (ctx) => !!ctx.snapshot,
  async run({ settings, ctx, now }) {
    if (!settings.repos?.length) return { ok: true, detail: 'no repos chosen' };
    const { device, root, runArgv } = ctx.snapshot;
    const cfg = { max_file_bytes: Math.round(settings.maxFileMB * 1e6), repos: repoPaths(settings.repos, root).map((path) => ({ path })) };
    const p = await runArgv(device, ['python3', SCRIPT, 'run', '--json', '--config-json', JSON.stringify(cfg)], { timeout: 280000 });
    let r; try { r = JSON.parse(p.stdout); } catch { return { ok: false, detail: `the snapshot printed no result: ${String(p.stderr || p.stdout).slice(-200)}` }; }
    const rep = report(r);
    if (settings.card && ctx.board) await ensureCard(ctx.board, settings.project, 'Daily snapshot', rep.text, r.errors.length ? 'high' : rep.held ? 'medium' : 'low', { now: now() });
    return { ok: !r.errors.length, detail: `${rep.rec} recorded, ${r.repos.length - rep.rec - r.errors.length} unchanged${rep.held ? `, ${rep.held} held back` : ''}${r.errors.length ? `, ${r.errors.length} failed (${r.errors.map((x) => x.repo).join(', ')})` : ''}` };
  },
};
