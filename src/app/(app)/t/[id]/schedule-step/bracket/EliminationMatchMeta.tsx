import type { MatchRow } from '@participant/model/view';
import { scheduleMatchLabel } from '@/lib/stages/schedule-view-model';

export function EliminationMatchMeta({ row, className, splitTime = false }: {
  row: MatchRow;
  className: string;
  splitTime?: boolean;
}) {
  const number = scheduleMatchLabel(row.matchNo);
  const court = row.courtNo === null ? '場地待定' : row.courtName.trim() || `場地 ${row.courtNo}`;
  if (!splitTime) {
    return <span className={className}>{[number, court, row.time].filter(Boolean).join(' · ')}</span>;
  }

  return <span className={className} data-match-meta>
    <span>{number && <span>{number} · </span>}<span>{court}</span></span>
    {row.time && <span data-match-time> · {row.time}</span>}
  </span>;
}
