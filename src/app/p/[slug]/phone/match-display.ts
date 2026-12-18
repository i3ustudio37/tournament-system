import { matchCourtLabel } from '@participant/model/court-label';
import type { MatchRow, MatchSide } from '@participant/model/view';

export interface MatchDisplayOptions {
  showScore?: boolean;
  showResult?: boolean;
  scoreAtEnd?: boolean;
  showDone?: boolean;
}

export const SCHEDULE_DISPLAY = { showScore: true, showResult: true, scoreAtEnd: true, showDone: true } as const;

/** The rendered row and feedback comparison must use the same visibility rules. */
export function matchDisplay(row: MatchRow, context: string, options: MatchDisplayOptions = {}) {
  const decided = options.showResult && row.badge === 'done' && (row.a.winner || row.b.winner);
  const side = (item: MatchSide) => ({
    name: item.name,
    state: decided ? item.winner ? 'winner' as const : 'loser' as const : undefined,
  });
  const score = options.showScore && (!options.scoreAtEnd || row.badge === 'done') ? row.score : null;
  return {
    matchNo: row.matchNo ?? '場次待定',
    context,
    court: matchCourtLabel(row.courtNo, row.courtName, row.court),
    badge: row.badge === 'playing' ? 'playing' : options.showDone && row.badge === 'done' ? 'done' : null,
    a: side(row.a), b: side(row.b),
    score,
    draw: Boolean(score && row.outcome === 'draw'),
  };
}

export interface DisplayedMatch { id: string; value: ReturnType<typeof matchDisplay> & { time?: string } }
