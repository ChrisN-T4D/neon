#!/usr/bin/env node
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');
const driver = process.env.NEON_TEST_DRIVER;
if (process.env.NEON_TEST_WAIT) {
  setInterval(() => {}, 1000);
} else if (process.env.NEON_TEST_PLAIN) {
  console.log('An old CLI without a JSON protocol.');
} else if (driver === 'codex') {
  emit({ type: 'thread.started', thread_id: 'native-thread' });
  emit({ type: 'item.started', item: { id: 'call', type: 'command_execution' } });
  emit({ type: 'item.completed', item: { id: 'call', type: 'command_execution', status: 'completed', exit_code: 1 } });
  emit({ type: 'item.completed', item: { id: 'reply', type: 'agent_message', text: 'Ready.\n\n## Options\n- One\n- Two' } });
  emit({ type: 'turn.completed', usage: { input_tokens: 42 } });
} else if (driver === 'gemini') {
  emit({ type: 'init', session_id: 'native-thread' });
  emit({ type: 'tool_use', tool_id: 'call', tool_name: 'read_file', parameters: {} });
  emit({ type: 'tool_result', tool_id: 'call', status: 'error', output: 'missing' });
  emit({ type: 'message', role: 'assistant', content: 'Ready.\n\n## Options\n- One\n- Two', delta: true });
  emit({ type: 'result', status: 'success', stats: { input_tokens: 42 } });
} else {
  emit({ type: 'system', session_id: 'native-thread' });
  emit({ type: 'assistant', uuid: 'one', message: { id: 'one', content: [{ type: 'tool_use', id: 'call', name: 'shell__read', input: {} }] } });
  emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call', is_error: true, content: 'missing' }] } });
  emit({ type: 'assistant', uuid: 'two', message: { id: 'two', content: [{ type: 'text', text: 'Ready.\n\n## Options\n- One\n- Two' }] } });
  emit({ type: 'result', subtype: 'success' });
}
