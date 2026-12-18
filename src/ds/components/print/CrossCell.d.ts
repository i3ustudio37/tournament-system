import type { ReactElement, TdHTMLAttributes } from 'react';

export interface PrintCrossMatch {
  matchNo: number | null;
  scoreA?: number | null;
  scoreB?: number | null;
  winner?: 'A' | 'B' | null;
}

export interface CrossCellProps extends TdHTMLAttributes<HTMLTableCellElement> {
  diagonal?: boolean;
  matches?: readonly PrintCrossMatch[];
}

export function CrossCell(props: CrossCellProps): ReactElement;
