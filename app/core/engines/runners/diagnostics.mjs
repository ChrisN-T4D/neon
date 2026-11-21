import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Reports deliberately contain no message, prompt, transcript, stderr, command,
// path, tool arguments or provider payload. Only allowlisted operational fields.
const kinds = new Set(['safety_block','permission_denied','rate_limit','authentication','process_error','unknown']);
const sources = new Set(['provider','runner','gateway','shell']);
const codes = new Set(['content_policy_violation','safety_violation','request_blocked','permission_denied','rate_limit_exceeded','authentication_error']);
const explanation = {
  safety_block: 'A safety system blocked the request. The provider did not disclose the triggering content or internal rule.',
  permission_denied: 'An access check refused the operation.',
  rate_limit: 'The service reported a rate or usage limit.',
  authentication: 'The service reported an authentication problem.',
  process_error: 'The runner process failed. Its raw output is excluded from this report.',
  unknown: 'The component reported an error without enough structured information to establish a cause.'
};
export function errorData(message, { source = 'runner', error = {}, exitCode } = {}) {
  const text = String(message ?? 'Unknown error');
  const kind = /potentially unintended activity|blocked by (?:our )?safety systems|content_policy_violation|safety_violation/i.test(text) ? 'safety_block'
    : /rate.?limit|too many requests/i.test(text) ? 'rate_limit'
    : /unauthorized|authentication/i.test(text) ? 'authentication'
    : /permission denied|access denied/i.test(text) ? 'permission_denied'
    : Number.isInteger(exitCode) ? 'process_error' : 'unknown';
  const rawCode = error?.code ?? error?.type;
  const rawId = error?.request_id ?? error?.requestId;
  return {
    message: text.length > 300 ? text.slice(0,299) + '…' : text,
    diagnosticHint: {
      kind, source: sources.has(source) ? source : 'runner',
      code: codes.has(rawCode) ? rawCode : null,
      requestId: typeof rawId === 'string' && /^(?:req_[A-Za-z0-9-]{8,100}|[a-f0-9]{8}-[a-f0-9-]{27,40})$/.test(rawId) ? rawId : null,
      status: Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599 ? error.status : null,
      exitCode: Number.isInteger(exitCode) ? exitCode : null
    }
  };
}
export function makeDiagnostic(data, { runner, at = new Date().toISOString(), eventId = null } = {}) {
  const hint = data?.diagnosticHint ?? errorData(data?.message).diagnosticHint;
  const kind = kinds.has(hint.kind) ? hint.kind : 'unknown';
  const report = {
    version: 1, id: randomUUID(), at, eventId,
    runner: ['codex','claude-code','opencode'].includes(runner) ? runner : 'unknown',
    source: sources.has(hint.source) ? hint.source : 'unknown',
    kind, code: codes.has(hint.code) ? hint.code : null,
    requestId: typeof hint.requestId === 'string' && /^(?:req_[A-Za-z0-9-]{8,100}|[a-f0-9]{8}-[a-f0-9-]{27,40})$/.test(hint.requestId) ? hint.requestId : null,
    status: Number.isInteger(hint.status) && hint.status >= 100 && hint.status <= 599 ? hint.status : null,
    exitCode: Number.isInteger(hint.exitCode) ? hint.exitCode : null,
    explanation: explanation[kind],
    providerReason: kind === 'safety_block' && /potentially unintended activity/i.test(data?.message ?? '') ? 'Potentially unintended activity' : null,
    recovery: 'Start fresh to continue without the old model thread, transcript or summary. Visible chat history is retained.',
    excluded: ['conversation content','files','commands','credentials','raw provider output']
  };
  return report;
}
export function saveDiagnostic(dir, report) {
  // One bounded-size last-error file; historical reports remain attached to the
  // existing event log and can be downloaded from their error cards.
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'last-error.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    return true;
  } catch { return false; } // diagnostics must never prevent recovery
}
