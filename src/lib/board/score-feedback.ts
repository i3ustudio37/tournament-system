import type { BoardMatch } from './model';

export const SCORE_FEEDBACK_MS = 5_000;
export interface ScoreFeedback { match: BoardMatch; savedAt: number; revision: number; undoable?: boolean }
export function scoreFeedback(match: BoardMatch, a: number, b: number, savedAt: number, revision: number, undoable = match.boardStatus === 'lv'): ScoreFeedback {
  return { match: { ...match, boardStatus: 'dn', status: 'done', availability: { kind: 'done' }, scoreA: a, scoreB: b, endScores: null }, savedAt, revision, undoable };
}
export function feedbackForCourt(feedback: readonly ScoreFeedback[], court: number, now: number): ScoreFeedback | null {
  return feedback.find((entry) => entry.match.court === court && now >= entry.savedAt && now < entry.savedAt + SCORE_FEEDBACK_MS) ?? null;
}
/** Even before refresh delivers the saved score, this row is an empty-court entry. */
export function courtEntry(match: BoardMatch | null, feedback: ScoreFeedback | null): 'panel' | 'call' {
  return feedback || !match ? 'call' : 'panel';
}
