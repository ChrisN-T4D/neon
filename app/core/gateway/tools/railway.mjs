import { trunc } from '../util.mjs';

// ---- the Railway module: Railway's GraphQL API through the credential broker (credential `railway-api`, its token pasted in Settings > Tokens).
// Queries run directly; a mutation (deploy, create, delete, change) is an approval card; fields that can return secret values are refused by the broker.
export function register({ railway, credentials, add, approve, credLog, tools }) {
  if (!railway || !credentials) return;
  const run = async (a, caller) => { const p = credentials.prepareGraphql({ query: a.query, variables: a.variables, klass: caller.class }); return [p, await credentials.execGraphql(p)]; };
  add('railway_api', 'Query the Railway GraphQL API with the owner\'s Railway token, which Neon holds (you never see it). Queries run directly. Any mutation (deploy, create, delete, change) shows the owner an approval card first. Fields that can return secret values (variables, tokens, credentials) are refused. Example query: { projects { edges { node { id name services { edges { node { id name } } } } } } }',
    { query: { type: 'string', description: 'A GraphQL query or mutation.' }, variables: { type: 'object', description: 'GraphQL variables, optional.' }, reason: { type: 'string' } }, ['query'],
    async (a, caller) => {
      let p; try { p = credentials.prepareGraphql({ query: a.query, variables: a.variables, klass: caller.class }); } catch (e) { credLog(caller, 'railway_api', 'refused', trunc(String(a.query), 160), 'refused:credential'); throw e; }
      if (p.tier !== 'read' || caller.forceAsk) { const r = await approve(p.tier !== 'read' && caller.forceAsk === 'connections' ? { ...caller, forceAsk: undefined } : caller, 'railway_api', { query: a.query, variables: a.variables, reason: a.reason }, null); credLog(caller, 'railway_api', p.tier !== 'read' ? 'credential' : 'rule-ask', trunc(String(a.query), 160), 'asked', { askId: r.ev.id }); return { text: r.text, ev: r.ev }; }
      const r = await credentials.execGraphql(p); credLog(caller, 'railway_api', 'credential-read', trunc(String(a.query), 160), r.ok ? 'ok' : `http ${r.status}`);
      return { text: `${r.ok ? '' : `[http ${r.status}]\n`}${r.text}` };
    });
  tools.get('railway_api').approved = async (a, caller) => { const [, r] = await run(a, caller); credLog(caller, 'railway_api', 'credential-approved', trunc(String(a.query), 160), r.ok ? 'ok' : `http ${r.status}`); return `${r.ok ? 'Done.' : `Failed (http ${r.status}).`}\n${r.text}`.slice(0, 6000); };
  tools.get('railway_api').say = (a) => ({ say: ['Call the Railway API (a change, not just a read):', trunc(String(a.query), 1500), ...(a.variables ? [`variables: ${trunc(JSON.stringify(a.variables), 400)}`] : []), 'Neon adds the Railway token itself; the assistant never sees it.'] });
}
