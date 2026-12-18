import type { ReactNode } from 'react';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import styles from './stages-page.module.css';

export interface SwissPanelView {
  stage: StageRecord;
  totalRounds: number;
  nextRound: number | null;
  blockedReason: string | null;
}

export function StagesView({ planner }: {
  tournament: { id: string; name: string };
  division: { id: string; name: string };
  divisions: readonly { id: string; name: string }[];
  stages: readonly StageRecord[];
  teams: readonly { id: string; name: string }[];
  matches: readonly MatchRecord[];
  swissPanels: readonly SwissPanelView[];
  planner: ReactNode;
  renderSwissPanel: (panel: SwissPanelView) => ReactNode;
}) {
  return <div className={styles.page}>{planner}</div>;
}
