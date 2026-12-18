/**
 * Built-in MCP server mounted at POST /mcp/ops: the credential broker as tools.
 *  - list_credentials: names, what each is for, the exact commands each allows (never a value)
 *  - run_command: run ONE allow-listed command with a credential the broker injects (the session never holds it)
 *  - railway_api: one GraphQL call to a registered API credential (reads run; secret-returning fields are refused)
 */
import { readBodyBuffer } from '../http-body.mjs';

export function createOpsMcpHandler({ broker, approvals = null }) {
  const tools = [
    {
      name: 'list_credentials',
      description: 'List the credentials you can use in this project: name, purpose, folder, the exact commands each allows, and whether changes need the owner\'s tap. Values are never shown. Call this first.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'run_command',
      description:
        'Run ONE allow-listed command with a stored credential. The broker injects the secret into that command only and blanks it from the output, so you never need (or get) the token. ' +
        'Pass `credential` and either `command` (a plain command line: no pipes, redirects, $vars, ; or &&) or `argv` (a list of words). ' +
        'If the owner must approve it the call waits for their tap (up to ~100 s); if still waiting it returns an approval id: tell them, then call again with `approval`.',
      inputSchema: {
        type: 'object',
        properties: {
          credential: { type: 'string', description: 'Credential name from list_credentials' },
          command: { type: 'string', description: 'One plain command line, e.g. "railway status --json"' },
          argv: { type: 'array', items: { type: 'string' }, description: 'The command as a list of words (use instead of command)' },
          cwd: { type: 'string', description: 'Folder to run in, only when the credential does not fix one' },
          approval: { type: 'string', description: 'Approval id returned by an earlier call that was waiting' },
          timeoutSeconds: { type: 'integer', description: 'Max run time, 5..600 (default 120)' },
        },
        required: ['credential'],
      },
    },
    {
      name: 'railway_api',
      description:
        'One Railway GraphQL call with the stored API credential (queries run directly; mutations follow the credential\'s approval setting). ' +
        'Anything that can return a secret (variables, tokens, credentials) is refused: the owner reads those themselves.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'GraphQL query or mutation' },
          variables: { type: 'object', description: 'Optional GraphQL variables' },
          credential: { type: 'string', description: 'API credential name (default railway-api)' },
          approval: { type: 'string', description: 'Approval id returned by an earlier call that was waiting' },
        },
        required: ['query'],
      },
    },
  ];

  const text = (t, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: t }] });
  const render = (r) => {
    if (r.state === 'waiting' || r.state === 'denied') return text(r.text);
    const head = r.ok ? `ok (exit ${r.code}, ${r.ms} ms)` : `FAILED (exit ${r.code}, ${r.ms} ms)`;
    return text(`${head}\n${r.text || '(no output)'}`, !r.ok);
  };

  return async function handleOpsMcp(req, res, urlObj) {
    const scope = urlObj.searchParams.get('scope') || 'main';
    const project = scope.startsWith('proj-') ? scope.slice(5) : null;
    let raw;
    try {
      raw = await readBodyBuffer(req);
    } catch (err) {
      res.writeHead(err.status || 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: err.message } }));
      return;
    }
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    const { id = null, method, params = {} } = body;
    const send = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, ...obj })); };
    const reply = (result) => send({ result });
    const fail = (code, message) => send({ error: { code, message } });

    if (method === 'initialize') return reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'neon-ops', version: '1.0.0' } });
    if (method === 'notifications/initialized' || method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools });
    if (method !== 'tools/call') return fail(-32601, `Unknown method: ${method}`);

    const name = params.name;
    const args = params.arguments || {};
    try {
      if (name === 'list_credentials') {
        const out = broker.list(project);
        const pending = approvals ? approvals.list({ pendingOnly: true }).filter((a) => !a.scope || a.scope === scope) : [];
        return reply(text(JSON.stringify({ credentials: out.items, problems: out.problems, waitingForOwner: pending.map((a) => ({ id: a.id, summary: a.summary })) }, null, 2)));
      }
      if (name === 'run_command') {
        const p = broker.prepare({ credential: String(args.credential || ''), argv: Array.isArray(args.argv) ? args.argv : undefined, command: args.command, cwd: args.cwd, project });
        const timeout = Math.min(Math.max(Number(args.timeoutSeconds) || 120, 5), 600) * 1000;
        return reply(render(await broker.dispatch(p, { approval: args.approval || null, scope, project, timeout })));
      }
      if (name === 'railway_api') {
        const p = broker.prepareGraphql({ query: args.query, variables: args.variables, credential: args.credential || 'railway-api', project });
        return reply(render(await broker.dispatch(p, { approval: args.approval || null, scope, project })));
      }
      return fail(-32601, `Unknown tool: ${name}`);
    } catch (err) {
      return reply(text(`Tool error: ${err.message}`, true));
    }
  };
}
