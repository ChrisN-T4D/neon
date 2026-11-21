import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Task, AgentType } from '../types.js';

export interface BoardRoleDecision {
  agentType: AgentType;
  model: string;
  role: string;
  reason: string;
  message: string;
  instructions: string;
}
export type BoardRolePolicy = (task: Task) => BoardRoleDecision;

/** The policy comes from the trusted installation, never a task/worktree path. */
export async function loadBoardRolePolicy(
  policyFile = process.env.NEON_BOARD_ROLE_POLICY || join(homedir(), 'assistant-workbench/shell/chat/board-role-policy.mjs'),
): Promise<BoardRolePolicy | null> {
  if (!existsSync(policyFile)) {
    if (process.env.NEON_BOARD_ROLE_POLICY || existsSync(join(homedir(), 'assistant-workbench'))) throw new Error('Configured Board role policy is missing');
    // Portable upstream installations have no Neon settings; the lab installation does.
    return null;
  }
  const policy = await import(pathToFileURL(policyFile).href);
  if (typeof policy.resolveBoardTask !== 'function') throw new Error('Invalid Board role policy module');
  return (task: Task) => policy.resolveBoardTask(task) as BoardRoleDecision;
}
