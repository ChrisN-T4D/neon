import path from 'node:path';
import { CONFIG_DIR, DATA_DIR } from '../config.mjs';
import { createReplies } from './replies.mjs';

// Short conversational asides spoken when Neon runs a tool or pauses with no output.
// Lines live in config/tool-narration.default.json and can be overridden in data/tool-narration.json
// without restarting (same hot-reload pattern as home-replies.default.json).

export const NARRATION_DEFAULTS = {
  recentSpeechMs: 4000,
  minGapMs: 3500,
  pauseMs: 5000,
};

/** Maps a tool name (native CLI or MCP) to a narration category. */
export function classifyTool(toolName = '') {
  const raw = String(toolName || '').replace(/^subagent\s*·\s*/i, '').trim();
  if (!raw) return 'other';

  // Memory tools first so memory_write maps to "memory", not "write".
  if (/(?:^mcp__memory|memory_|memory\b|qmd|memq|\bnotes?\b)/i.test(raw)) {
    return 'memory';
  }

  // File writing / editing / plan updates.
  if (
    /^(?:Edit|Write|NotebookEdit|write_file|edit_file|apply_patch|create_file|delete_file|replace_file_content|multi_replace_file_content)$/i.test(raw) ||
    /(?:^|[_.\-\s])(?:write|edit|save|patch|create|update|propose|commit|append)(?:$|[_.\-\s])/i.test(raw)
  ) {
    return 'write';
  }

  // Shell / command execution.
  if (
    /^(?:Bash|run_command|execute|shell|terminal|pc_run)$/i.test(raw) ||
    /(?:^|[_.\-\s])(?:bash|shell|exec|execute|run_command|terminal|command|run)(?:$|[_.\-\s])/i.test(raw)
  ) {
    return 'command';
  }

  // Reading / searching / looking things up.
  if (
    /^(?:Read|Glob|Grep|WebSearch|WebFetch|read_file|search_web|list_dir|find_by_name|grep_search|view_file|GetLiveContext)$/i.test(raw) ||
    /(?:^|[_.\-\s])(?:read|search|grep|glob|find|list|get|fetch|status|inspect|look|check|query|summary|docs|context|history)(?:$|[_.\-\s])/i.test(raw)
  ) {
    return 'lookup';
  }

  return 'other';
}

export function createNarrationReplies({
  configDir = CONFIG_DIR,
  dataDir = DATA_DIR,
  defaultFile = path.join(configDir, 'tool-narration.default.json'),
  overrideFile = path.join(dataDir, 'tool-narration.json'),
  rand = Math.random,
} = {}) {
  return createReplies({ defaultFile, overrideFile, rand });
}

/**
 * Per-turn chooser/skipper for spoken tool asides.
 * - Skips when the engine just said something itself (within recentSpeechMs).
 * - Skips rapid back-to-back tool calls (within minGapMs).
 * - Rotates lines randomly without repeating back to back (delegated to createReplies).
 * - Supports a quiet-pause aside after pauseMs with no output.
 */
export function createToolNarrator({
  replies = createNarrationReplies(),
  now = () => Date.now(),
  recentSpeechMs = NARRATION_DEFAULTS.recentSpeechMs,
  minGapMs = NARRATION_DEFAULTS.minGapMs,
  pauseMs = NARRATION_DEFAULTS.pauseMs,
} = {}) {
  let lastTextAt = 0;
  let lastAsideAt = 0;
  let startedAt = now();

  function pick(category) {
    return replies.say(category) || (category !== 'other' ? replies.say('other') : '');
  }

  return {
    reset() {
      lastTextAt = 0;
      lastAsideAt = 0;
      startedAt = now();
    },

    noteText(chunk) {
      if (String(chunk || '').trim()) {
        lastTextAt = now();
      }
    },

    onTool(toolName) {
      const t = now();
      if (lastTextAt > 0 && t - lastTextAt < recentSpeechMs) return null;
      if (lastAsideAt > 0 && t - lastAsideAt < minGapMs) return null;
      const category = classifyTool(toolName);
      const text = pick(category);
      if (!text) return null;
      lastAsideAt = t;
      return { text, category, tool: String(toolName || '') };
    },

    onPause() {
      const t = now();
      const ref = Math.max(startedAt, lastTextAt, lastAsideAt);
      if (t - ref < pauseMs) return null;
      const text = pick('pause');
      if (!text) return null;
      lastAsideAt = t;
      return { text, category: 'pause', tool: '' };
    },
  };
}
