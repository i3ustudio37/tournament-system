import type { ScoreState } from '@/app/(app)/t/[id]/scoring/actions';
import type { BoardMatch } from './model';
import { matchForm } from './forms';
import { SCORE_FEEDBACK_MS, type ScoreFeedback } from './score-feedback';

export function canUndoScore(entry: ScoreFeedback, now: number, offline: boolean): boolean {
  return entry.undoable === true && !offline && now >= entry.savedAt && now < entry.savedAt + SCORE_FEEDBACK_MS;
}
export function undoCourtError(entry: ScoreFeedback, matches: readonly BoardMatch[]): string | null {
  return matches.some((match) => match.id !== entry.match.id && match.court === entry.match.court
    && (match.boardStatus === 'wt' || match.boardStatus === 'lv'))
    ? '場地已有其他場次，請用「更正」。' : null;
}
export function undoError(result: ScoreState): string | null {
  return result.code === 'blocked_dependency' ? '後續場次已開始，無法復原，請用「更正」。' : result.error;
}
export function undoScoreForm(tournamentId: string, revision: number, entry: ScoreFeedback): FormData {
  const form = matchForm(tournamentId, revision, entry.match);
  form.set('intent', 'reopen');
  return form;
}
