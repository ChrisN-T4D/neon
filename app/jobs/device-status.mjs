// Prefer the existing registry's probe result; paired-node status is a fallback.
export async function deviceStatus(gateway, id) {
  const caller = { user: 'scheduler', class: 'local' };
  if (gateway.describeTools().some((tool) => tool.name === 'device_status')) {
    return (await gateway.call('device_status', { device: id }, caller)).text;
  }
  const response = await gateway.call('list_nodes', {}, caller);
  const row = response.text.split('\n').find((line) => line.startsWith(`${id}:`));
  const online = !!row && row.includes(' | up (');
  const offline = !!row && row.startsWith(`${id}: NOT ANSWERING`);
  const overall = online ? 'up' : offline ? 'down' : 'unknown';
  return JSON.stringify({ [id]: { overall, probes: [] } });
}
