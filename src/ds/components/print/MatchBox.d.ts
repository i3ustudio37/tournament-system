import type { HTMLAttributes, ReactElement } from 'react';

export interface PrintMatchTeam {
  seed?: number | null;
  name?: string | null;
  score?: number | null;
  winner?: boolean;
}

export interface MatchBoxProps extends HTMLAttributes<HTMLDivElement> {
  matchNo?: number | null;
  teams: readonly [PrintMatchTeam | null, PrintMatchTeam | null];
}

export function MatchBox(props: MatchBoxProps): ReactElement;
