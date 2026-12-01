// What a project's Preview pane shows (the Projects tab; docs/NEON-PROJECTS-PLAN.md). A project's own conversation can put two kinds of thing there:
//   - an outline: show_diagram draws a tree (core/chat/diagram-tool.mjs); the latest one is kept, and calling it again replaces it;
//   - a design mockup: open_workspace with workspace "mockup" frames /mockups/<name>.html, and the mockup joins the project's `mockups` list.
// `show` is what the pane should put up front: the thing the conversation asked for last. Written only from the project's own conversation (the
// shell's MCP route picks the project from the engine's token, never from a tool argument); read by the signed-in owner's Projects tab.
// One small file, DATA/project-previews.json.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function createProjectPreviews({ file, now = Date.now, log = () => {} }) {
  const load = () => { try { if (existsSync(file)) { const d = JSON.parse(readFileSync(file, 'utf8')); if (d && typeof d === 'object' && !Array.isArray(d)) return d; } } catch (e) { log(`project previews: ${file} unreadable (${e.message}); starting empty`); } return {}; };
  const data = load(); // project id -> { diagram: { title?, nodes, at } | undefined, show: { kind: 'diagram' } | { kind: 'mockup', name } (+ at) }
  const persist = () => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  const at = () => new Date(now()).toISOString();
  return {
    get: (id) => ({ diagram: data[id]?.diagram ?? null, show: data[id]?.show ?? null }),
    // diagram: the data of a diagram.set event (already checked by buildDiagram).
    setDiagram(id, diagram) { const t = at(); data[id] = { ...data[id], diagram: { ...diagram, at: t }, show: { kind: 'diagram', at: t } }; persist(); },
    // name: the mockup's file name, <name>.html (already checked, and found, by the caller).
    showMockup(id, name) { data[id] = { ...data[id], show: { kind: 'mockup', name, at: at() } }; persist(); },
  };
}
