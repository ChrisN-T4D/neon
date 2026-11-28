import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { NEON_ORIGIN } from './neon-chat';

export interface GoalLink {
  projectId: string;
  cardId: string;
  goalId: string;
  goalTitle: string;
  objectiveId: string;
  objectiveText: string;
}

const GoalLinks = createContext<GoalLink[]>([]);
export const useGoalLinks = () => useContext(GoalLinks);

const valid = (v: unknown): v is GoalLink => {
  if (!v || typeof v !== 'object') return false;
  const link = v as Record<string, unknown>;
  return ['projectId', 'cardId', 'goalId', 'goalTitle', 'objectiveId', 'objectiveText']
    .every((key) => typeof link[key] === 'string' && (link[key] as string).length > 0 && (link[key] as string).length <= 500);
};

/** Goal links are owned by Neon. The Board only receives labels when embedded in that trusted shell. */
export function NeonGoalLinksProvider({ children }: { children: ReactNode }) {
  const [links, setLinks] = useState<GoalLink[]>([]);
  useEffect(() => {
    if (window.parent === window) return;
    let parentOrigin: string;
    try { parentOrigin = new URL(document.referrer).origin; } catch { return; }
    if (parentOrigin !== NEON_ORIGIN) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== NEON_ORIGIN || event.data?.type !== 'neon:goal-links') return;
      const next = event.data.links;
      if (!Array.isArray(next) || next.length > 3000 || !next.every(valid)) return;
      setLinks(next);
    };
    window.addEventListener('message', receive);
    window.parent.postMessage({ type: 'neon:goal-links:request' }, NEON_ORIGIN);
    return () => window.removeEventListener('message', receive);
  }, []);
  return <GoalLinks.Provider value={links}>{children}</GoalLinks.Provider>;
}
