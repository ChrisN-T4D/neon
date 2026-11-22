
const slotLine = (s) => `${s.label}${s.kind === 'node' ? ` on ${s.node}` : ''}: ${s.state}${s.state === 'unknown' ? ` (${s.phase})` : ` (${s.running} of ${s.capacity} busy${s.waiting ? `, ${s.waiting} waiting` : ''})`}`;

export function register({ devices, now, add, slots = () => [] }) {
  // ---- what machines Neon has, and what each can do
  add('list_nodes', 'List the machines and devices Neon works through, what each can do (system control, sandbox), what toolchain it has, and whether it answers right now.', {}, [],
    async () => {
      const rows = await Promise.all(devices.known().map(async (d) => { try { const p = (await devices.nodeProbe(d)).split('\n'); const noSbx = /no sandbox/.test(p[0]); return `${d}: control YES (run_command, read_file, list_dir, write_file) | sandbox ${noSbx ? 'NO' : 'YES (sandbox_*, no network unless approved)'}${devices.hasCap?.(d, 'desktop') ? ' | desktop YES (desktop_look/desktop_act, private model only)' : ''} | up (${devices.via ? devices.via(d) : 'ssh'}) | ${p[0]} | ${p.slice(1, 5).join(', ')}${p[5] && p[5] !== '?' ? ` | free disk ${p[5]}` : ''}`; } catch (e) { return `${d}: NOT ANSWERING (${String(e.message).slice(0, 80)})`; } }));
      const here = devices.presenceSummary?.(); if (here) rows.push(here);
      let ms = []; try { ms = slots(); } catch { /* slots are a nicety here */ }
      if (ms.length) rows.push(`Model slots: ${ms.map(slotLine).join('; ')}.`);
      return { text: rows.join('\n') };
    });

}
