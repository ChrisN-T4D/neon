import { redact, namesPrivateSite } from '../../policy/policy.mjs';
import { bad } from '../util.mjs';

export function register({ devices, add, approve, dev, log }) {
  // ---- sandbox: a throwaway workspace on a node. Isolated (no network unless approved, none of the user's files, hard limits), so it runs without asking.
  const wsArg = { type: 'string', description: 'Workspace name: lowercase letters, digits, hyphens. The same name keeps the same files between calls; workspaces are removed after a day unused.' };
  add('sandbox_run', 'Run ANY shell command (pipes, redirects, python, node, gcc, git) in an isolated scratch workspace on a node. It cannot see or change anything outside the workspace, has no network by default, and has hard time and memory limits, so it runs without asking. Use it to try code, test ideas and build things. Files persist per workspace name. network:true needs the user\'s approval. To put results somewhere real, read them with sandbox_get and save with write_file.',
    { device: dev, workspace: wsArg, command: { type: 'string' }, network: { type: 'boolean', description: 'Needs approval' }, timeout: { type: 'number', description: 'Seconds, default 120, max 600' }, reason: { type: 'string' } }, ['device', 'workspace', 'command'],
    async (a, caller) => {
      devices.known().includes(a.device) || bad(`unknown device '${a.device}'`);
      if (a.network && caller.class !== 'local' && namesPrivateSite(a.command)) { log(caller, 'sandbox_run', 'refused', `${a.device}/${a.workspace}`, 'refused:site'); bad('refused: that command names the user\'s own Nextcloud, whose web pages they keep for the private (local) model. Use nc_ls / nc_cat: they work folder by folder.'); }
      if (a.network || caller.forceAsk) { const r = await approve(caller, 'sandbox_run', { device: a.device, workspace: a.workspace, command: a.command, ...(a.network ? { network: true } : {}), timeout: a.timeout, reason: a.reason }, null); log(caller, 'sandbox_run', a.network ? 'risky' : 'rule-ask', `${a.device}/${a.workspace}${a.network ? ' (network)' : ''}: ${a.command}`, 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
      const r = await devices.sandboxRun(a.device, a.workspace, a.command, { timeout: a.timeout });
      log(caller, 'sandbox_run', 'sandbox', `${a.device}/${a.workspace}: ${a.command}`, r.ok ? 'ok' : `exit ${r.code}`);
      return { text: redact(`${r.ok ? '' : `[exit ${r.code}]\n`}${r.output || '(no output)'}`) };
    });
  add('sandbox_put', 'Put a text file into a sandbox workspace (path relative to the workspace).', { device: dev, workspace: wsArg, path: { type: 'string' }, content: { type: 'string' } }, ['device', 'workspace', 'path', 'content'],
    async (a, caller) => { const r = await devices.sandboxPut(a.device, a.workspace, a.path, a.content); log(caller, 'sandbox_put', 'sandbox', `${a.device}/${a.workspace}/${a.path}`, 'ok'); return { text: `Put ${r.bytes} bytes at ${a.path} in workspace ${a.workspace}.` }; });
  add('sandbox_get', 'Read a text file from a sandbox workspace (up to 200 KB).', { device: dev, workspace: wsArg, path: { type: 'string' } }, ['device', 'workspace', 'path'],
    async (a, caller) => { const t = await devices.sandboxGet(a.device, a.workspace, a.path); log(caller, 'sandbox_get', 'sandbox', `${a.device}/${a.workspace}/${a.path}`, 'ok'); return { text: redact(t) }; });
  add('sandbox_list', 'List the files in a sandbox workspace.', { device: dev, workspace: wsArg }, ['device', 'workspace'],
    async (a, caller) => ({ text: redact(await devices.sandboxList(a.device, a.workspace)) }));
  add('sandbox_clean', 'Delete a sandbox workspace.', { device: dev, workspace: wsArg }, ['device', 'workspace'],
    async (a, caller) => { await devices.sandboxClean(a.device, a.workspace); log(caller, 'sandbox_clean', 'sandbox', `${a.device}/${a.workspace}`, 'ok'); return { text: `Removed workspace ${a.workspace}.` }; });

}
