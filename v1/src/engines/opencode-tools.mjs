// OpenCode execute progress is a snapshot, replayed on reconnect. Array position
// identifies repeated calls of the same tool when no native child ID is present.
export function createOpenCodeTools(emit) {
  const names = new Map(), calls = new Set(), completed = new Set(), children = new Map();
  const use = (id, input, parentId = null) => {
    if (!id || calls.has(id)) return;
    calls.add(id);
    emit({ type: 'tool_use', id, name: names.get(id) || 'tool', input, parentId });
  };
  const result = (id, isError, output, status) => {
    if (!id || completed.has(id)) return;
    use(id);
    completed.add(id);
    emit({ type: 'tool_result', id, isError, ...(status ? { status } : {}), output: String(output || '').slice(0, 1200) });
  };
  return (type, d) => {
    if (type === 'session.tool.input.started') names.set(d.id, d.name);
    else if (type === 'session.tool.called') use(d.id, d.input);
    else if (type === 'session.tool.progress') {
      use(d.id);
      (Array.isArray(d.metadata?.toolCalls) ? d.metadata.toolCalls : []).forEach((call, i) => {
        if (!call?.tool) return;
        const id = `${d.id}:child:${call.id ?? i}`;
        const name = String(call.tool).replace(/^([^.]*)\./, 'mcp__$1__');
        names.set(id, name); children.set(id, d.id);
        use(id, call.input, d.id);
        if (/^(?:completed|success|failed|error|cancelled|canceled)$/.test(call.status)) {
          result(id, /^(?:failed|error)$/.test(call.status), call.error?.message,
            /^(?:cancelled|canceled)$/.test(call.status) ? 'incomplete' : undefined);
        }
      });
    } else if (type === 'session.tool.success' || type === 'session.tool.failed') {
      for (const [id, parent] of children) if (parent === d.id && !completed.has(id)) result(id, false, '', 'incomplete');
      result(d.id, type.endsWith('failed'), d.error?.message || (d.content || []).map((c) => c.text || '').join('\n'));
    }
  };
}
