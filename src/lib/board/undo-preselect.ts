import type { BoardMatch } from './model';
import type { ScoreFeedback } from './score-feedback';

export interface UndoPreselect { matchId: string; a: number | null; b: number | null }

export function rememberUndo(entry: ScoreFeedback): UndoPreselect {
  return { matchId: entry.match.id, a: entry.match.scoreA, b: entry.match.scoreB };
}

export function recheckUndoPreselect(memory: UndoPreselect | null, matches: readonly BoardMatch[], savedMatchId?: string): UndoPreselect | null {
  if (!memory || memory.matchId === savedMatchId) return null;
  const match = matches.find((item) => item.id === memory.matchId);
  return match?.boardStatus === 'lv' && match.scoreA === memory.a && match.scoreB === memory.b ? memory : null;
}

export function undoPanelScores(memory: UndoPreselect | null, match: BoardMatch): { a: number | null; b: number | null } | undefined {
  const valid = recheckUndoPreselect(memory, [match]);
  return valid ? { a: valid.a, b: valid.b } : undefined;
}
