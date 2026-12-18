'use client';

import { createContext, useContext, useState, type ReactNode, type HTMLAttributes } from 'react';
import type { PublicTournamentV1 } from '@contract/v1';
import { buildRoster } from '@participant/model/view';
import { useRestoreFocus } from '../bracket/useRestoreFocus';
import { TeamSheet } from './RosterSection';
import { useTeamFollows } from './team-follows';
import styles from './info.module.css';

const TeamPanelContext = createContext<((id: string, trigger?: HTMLElement) => void) | null>(null);

/** 排名與賽程圖共用；完整快照讓面板保留跨階段紀錄。 */
export function TeamPanelProvider({ snapshot, children }: { snapshot: PublicTournamentV1; children: ReactNode }) {
  const [id, setId] = useState<string | null>(null);
  const { followed, toggle, message } = useTeamFollows(snapshot);
  const remember = useRestoreFocus(id !== null);
  const team = buildRoster(snapshot).flatMap(d => d.teams).find(t => t.id === id);
  return <TeamPanelContext.Provider value={(next, trigger) => { if (id === null) remember(trigger); setId(next); }}>
    {children}
    {team && <TeamSheet snapshot={snapshot} team={team} followed={followed.has(team.id)} onToggle={() => toggle(team.id)} message={message}
      onTeam={setId} onClose={() => setId(null)} />}
  </TeamPanelContext.Provider>;
}

export function useTeamEntry(teamId: string | null | undefined, disabled = false): HTMLAttributes<HTMLElement> {
  const open = useContext(TeamPanelContext);
  if (!teamId || !open || disabled) return {};
  return {
    role: 'button', tabIndex: 0, 'aria-haspopup': 'dialog',
    onClick: event => { event.stopPropagation(); open(teamId, event.currentTarget); },
    onKeyDown: event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); open(teamId, event.currentTarget); }
    },
  };
}

export function TeamName({ teamId, children }: { teamId: string | null; children: ReactNode }) {
  const entry = useTeamEntry(teamId);
  return entry.onClick ? <button type="button" className={styles.teamLink} {...entry}>{children}</button> : <>{children}</>;
}
