import type { ReactNode } from 'react';
import type { MatchRecord } from '@/lib/stages/types';
import type { StageSection } from '../model';

export type PrintSheetProps<Kind extends StageSection['kind']> = {
  section: Extract<StageSection, { kind: Kind }>;
  stageMatches: readonly MatchRecord[];
  teamNames: ReadonlyMap<string, string>;
  tournamentName: string;
  divisionName: string;
  eventMeta: string;
};

export type PrintSheetOutput = {
  /** New formats supply a PrintDocument and omit the legacy print wrapper. */
  legacy: boolean;
  content: ReactNode;
};
