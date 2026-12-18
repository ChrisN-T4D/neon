// Routes a tool call to the synthetic world. Nothing here touches the real machine or network.
import { memoryCall } from './world-memory.mjs';
import { phoneCall } from './world-phone.mjs';
import { createRailway } from './world-railway.mjs';

const say = (text) => ({ content: [{ type: 'text', text }] });
const no = (text) => ({ isError: true, content: [{ type: 'text', text }] });

const CREDENTIALS = {
  credentials: [{ name: 'railway-api', purpose: 'Railway GraphQL API: projects, services, deployments, logs', kind: 'api', changesNeedApproval: true }],
  problems: [],
  waitingForOwner: [],
};

export function createWorld({ schemaData }) {
  const railwayApi = createRailway(schemaData);
  return {
    async call(server, name, args, tool) {
      if (server === 'memory_read' || server === 'memory_write' || server === 'neon_core') return memoryCall(server, name, args);
      if (server === 'phone') return phoneCall(name, args, tool);
      if (server === 'ops' && name === 'list_credentials') return say(JSON.stringify(CREDENTIALS, null, 2));
      if (server === 'ops' && name === 'railway_api') {
        if (typeof args.query !== 'string') return no("Tool error: the query must be 1 to 20000 characters of GraphQL");
        return railwayApi(args);
      }
      return no(`Tool error: ${name} is not available in this test`);
    },
  };
}