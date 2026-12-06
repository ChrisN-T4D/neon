// Secret path/name/text rules in Settings > Gateway rules start empty (opt-in only).
// Tests that verify how opt-in secret rules, exceptions, elevation lifts, and sandbox hiding behave apply these classic secret patterns as the user's opted-in list.
import { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { validateRules } from '../core/policy/rules-store.mjs';
import { setExtraRules } from '../core/policy/policy.mjs';

const W = (s) => s.split(/\s+/).filter(Boolean);
export const SECRET_MARKS = {
  secretPaths: {
    add: ['.ssh', '.gnupg', '/run/secrets', ...W('neon opencode rclone gh').map((x) => `.config/${x}`), '.codex', '.neon-node', 'agent-bridge', '.claude', '.aws', '.kube', '.docker/config*', '.railway*',
      '.local/share/opencode', '.local/share/keyrings', '.local/share/neon/codex-home', '.local/share/neon/opencode-home', '.local/share/neon/document-runners'],
    remove: [],
  },
  secretFileNames: {
    add: ['.env', '.env.*', '*.env', '*.pem', '*.key', 'id_*', '*token*', '*secret*', '*credential*', 'auth.json', '.netrc', '.git-credentials', '.claude.json', '.npmrc', '.pypirc', '*.kdbx', '*password*'],
    remove: [],
  },
  secretArgText: {
    add: [String.raw`re:/\.ssh\b`, String.raw`re:\bid_(ed25519|rsa)\b`, String.raw`re:(?:^|[^\w])\.env\b|\w\.env(?=$|[\/\\])`],
    remove: [],
  },
  sandboxHideSecret: {
    add: ['.ssh', '.gnupg', '.codex', '.claude', '.claude.json', ...W('neon opencode rclone gh').map((x) => `.config/${x}`), '.local/share/opencode', '.local/share/neon/codex-home', '.local/share/neon/opencode-home', '.local/share/neon/document-runners', '.netrc', '.git-credentials', '.railway'],
    remove: [],
  },
};
export const MARKS = SECRET_MARKS;
export const marksDelta = (extra = {}) => ({ ...SECRET_MARKS, ...extra });
export function applySecretMarks({ home = '/home/tester', extra = {} } = {}) {
  const v = validateRules({ delta: marksDelta(extra) }, { home });
  assert.deepEqual(v.errors, []);
  setExtraRules(v.compiled);
  return v;
}
export const applyMarks = applySecretMarks;
export const markStore = (rules, extra = {}) => rules.save({ delta: marksDelta(extra) });
export function secretMarksForFile({ home = '/home/neon', extra = {} } = {}) {
  beforeEach(() => { applySecretMarks({ home, extra }); });
  afterEach(() => { setExtraRules(null); });
}
export const marksForFile = secretMarksForFile;
