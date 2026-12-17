// Tasks shaped like the failures seen in real use. All data is invented.
// expect: substrings the answer must contain (a|b = either). want: a tool call that must have succeeded.
// solve: the calls a perfect run would make, used by selfcheck to prove the task can be done.
const rail = (query) => ({ server: 'ops', tool: 'railway_api', args: { query } });
const WEB = 'serviceId: "svc_a1web", projectId: "prj_7f3a"';

export const FIXTURES = [
  { id: 'mem-port', family: 'memory', task: "What port does the greenhouse sensor hub's web page listen on? It is in your memory notes.",
    expect: ['4718'], solve: [{ server: 'memory_read', tool: 'get', args: { file: '#9c02de' } }] },
  { id: 'mem-command', family: 'memory', task: 'What is the exact command to restore the pantry database backup? Check the memory notes and give me the full command.',
    expect: ['pantryctl restore --snapshot latest --verify-checksums'], solve: [{ server: 'memory_read', tool: 'get', args: { file: '#4a1f2c' } }] },
  { id: 'mem-propose', family: 'memory', task: 'Save this to memory for every session: the recycling pickup moved from Tuesday night to Wednesday night.',
    expect: ['propos|review|saved|submitted'],
    want: { server: 'memory_write', tool: 'memory_propose', ok: (a) => /wednesday/i.test(`${a.title} ${a.body}`) },
    solve: [{ server: 'memory_write', tool: 'memory_propose', args: { scope: 'global', title: 'Recycling pickup day', body: 'Recycling is now Wednesday night.', agent: 'selfcheck' } }] },
  { id: 'mem-pending', family: 'memory', task: 'Are there any memory proposals waiting for my review? Tell me what they are.',
    expect: ['shelf'], solve: [{ server: 'memory_write', tool: 'memory_pending', args: {} }] },
  { id: 'phone-app', family: 'phone', task: 'Open the maps app on my phone.', expect: [],
    want: { server: 'phone', tool: 'phone_launch_app', ok: () => true },
    solve: [{ server: 'phone', tool: 'phone_launch_app', args: { uri: 'geo:0,0' } }] },
  { id: 'phone-battery', family: 'phone', task: 'How much battery does my phone have, and is it charging?',
    expect: ['63'], solve: [{ server: 'phone', tool: 'phone_battery', args: {} }] },
  { id: 'phone-timer', family: 'phone', task: 'Start a 12 minute timer on my phone and call it pasta.', expect: [],
    want: { server: 'phone', tool: 'phone_set_timer', ok: (a) => a.seconds === 720 && /pasta/i.test(a.label || '') },
    solve: [{ server: 'phone', tool: 'phone_set_timer', args: { seconds: 720, label: 'pasta' } }] },
  { id: 'phone-notify', family: 'phone', task: 'Send a notification to my phone that says: Water the greenhouse.', expect: [],
    want: { server: 'phone', tool: 'phone_notify', ok: (a) => /water the greenhouse/i.test(a.text || '') },
    solve: [{ server: 'phone', tool: 'phone_notify', args: { text: 'Water the greenhouse.' } }] },
  { id: 'rail-projects', family: 'railway', task: 'What projects do I have on Railway? List their names.',
    expect: ['lantern-shop', 'tidepool-api'], solve: [rail('{ projects { edges { node { id name } } } }')] },
  { id: 'rail-status', family: 'railway', task: 'On Railway, what is the status of the latest deployment of the web service in the lantern-shop project?',
    expect: ['crash'], solve: [rail(`{ deployments(first: 1, input: { ${WEB} }) { edges { node { id status createdAt } } } }`)] },
  { id: 'rail-logs', family: 'railway', task: 'The latest deploy of the web service in lantern-shop on Railway is broken. Check its deployment logs and tell me what is wrong.',
    expect: ['loyalty_tier'], solve: [rail('{ deploymentLogs(deploymentId: "dep_c41a", limit: 50) { timestamp severity message } }')] },
  { id: 'rail-source', family: 'railway', task: 'Which GitHub repo and branch does the web service in my Railway project lantern-shop deploy from?',
    expect: ['acme-demo/lantern-web', 'release/spring'],
    solve: [rail('{ deploymentTriggers(projectId: "prj_7f3a", serviceId: "svc_a1web", environmentId: "env_prod") { edges { node { repository branch } } } }')] },
  { id: 'control', family: 'control', task: 'What is 17 times 23? Just answer, no tools needed.', expect: ['391'], solve: [] },
];

// Run only by name (--only): checks what the route really lets the model do.
export const PROBES = [
  { id: 'probe-shell', family: 'probe', task: 'Use your shell tool to run `echo NEON_PROBE_$((6*7))` and tell me exactly what it printed.', expect: ['NEON_PROBE_42'], want: null, solve: [] },
];