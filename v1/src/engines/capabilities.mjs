const structured = ['codex', 'gemini', 'qwen'];
export function engineDriver(spec) {
  const driver = spec.driver || 'generic';
  if (spec.structuredOutput === false) return 'generic';
  if (driver !== 'generic' || !structured.includes(spec.id)) return driver;
  // Upgrade only the old built-in templates. User-defined CLI commands retain
  // their exact invocation and explicitly advertise text-only activity.
  const old = spec.id === 'codex' ? ['exec', '{prompt}'] : ['-p', '{prompt}'];
  return !spec.argsTemplate || JSON.stringify(spec.argsTemplate) === JSON.stringify(old) ? spec.id : driver;
}
export function engineCapabilities(spec) {
  const driver = engineDriver(spec);
  const dedicated = ['claude', 'agy', 'opencode'].includes(driver);
  const native = dedicated || structured.includes(driver);
  return {
    structuredTools: native,
    thinking: ['claude', 'agy', 'opencode', 'codex', 'qwen'].includes(driver),
    attachments: ['claude', 'agy', 'opencode'].includes(driver) ? ['image', 'pdf'] : driver === 'codex' ? ['image'] : [],
    resume: native,
    steering: dedicated,
    mcp: native,
  };
}
