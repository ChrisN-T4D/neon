import { redact } from '../../policy/policy.mjs';
import { bad } from '../util.mjs';

export function register({ workbench, add }) {
  // ---- the Writing module: tools for the document open in this conversation's Writing session (chat/document-bridge.mjs)
  if (workbench) {
    add('document_tools', 'Learn the Writing document tool schemas. Read settings first; use document_tool to call one.', {}, [], async () => ({ text: JSON.stringify(await workbench.listTools()) }));
    add('document_tool', 'Call a Writing tool for the document selected in this message. Read settings and document before editing; obey critique/suggest/draft modes. Server enforces privacy and tracked edits.', { tool: { type: 'string' }, path: { type: 'string' }, args: { type: 'object' } }, ['tool','path'], async (a, caller) => {
      const scope = workbench.scope(caller); // the caller's own session decides: a main-chat caller has none, a document session's caller gets only its own document
      if (!scope || scope.path !== a.path || scope.klass !== caller.class) bad('This tool requires the document selected in the active Writing message.');
      const out = await workbench.call(a.tool,a.path,a.args ?? {},caller.class);
      return { text: redact(out).slice(0,60000) };
    });
  }
}
