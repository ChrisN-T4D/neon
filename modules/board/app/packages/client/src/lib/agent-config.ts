import type { AgentType } from '@/types';

export const AGENT_DISPLAY: Record<AgentType, { emoji: string; label: string }> = {
  copilot: { emoji: '', label: 'Copilot' },
  claude: { emoji: '', label: 'Claude' },
  codex: { emoji: '', label: 'Codex' },
  opencode: { emoji: '', label: 'OpenCode' },
  hermes: { emoji: '', label: 'Hermes' },
  openclaw: { emoji: '', label: 'OpenClaw' },
  grok: { emoji: '', label: 'Grok' },
};

/** Dropdown-friendly array derived from AGENT_DISPLAY */
export const AGENT_OPTIONS: { value: AgentType; label: string; emoji: string }[] = (
  Object.entries(AGENT_DISPLAY) as [AgentType, { emoji: string; label: string }][]
).map(([value, { emoji, label }]) => ({ value, label, emoji }));

/**
 * Suggested model names per agent for the card form's Model field (free text is still accepted).
 * Blank means "use the agent's configured default" (CODEX_MODEL / CLAUDE_MODEL / OPENCODE_MODEL on the board server).
 */
export const AGENT_MODELS: Partial<Record<AgentType, { value: string; label: string }[]>> = {
  codex: [
    { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol: planning, hard problems' },
    { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna: fast routine coding' },
  ],
  claude: [
    { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { value: 'claude-fable-5-1', label: 'Claude Fable 5.1' },
  ],
  opencode: [
    { value: 'lab-local/deep', label: 'Local 27B (deep)' },
    { value: 'lab-local/voice', label: 'Local 4B (fast)' },
  ],
};

/** Safe lookup — returns undefined for unknown agent types */
export function getAgentDisplay(agentType: string): { emoji: string; label: string } | undefined {
  return AGENT_DISPLAY[agentType as AgentType];
}
