import type { EndScore } from '@/lib/stages/results';

export interface ScoreDraft {
  teamAId: string;
  teamBId: string;
  scoreA: number;
  scoreB: number;
  endScores: readonly EndScore[] | null;
  endA: string[];
  endB: string[];
}
const keyFor = (matchId: string) => `score-draft:${matchId}`;

export function readScoreDraft(matchId: string, teamAId: string, teamBId: string): ScoreDraft | null {
  try {
    const raw = sessionStorage.getItem(keyFor(matchId));
    if (raw === null) return null;
    const draft = JSON.parse(raw) as ScoreDraft;
    if (draft.teamAId !== teamAId || draft.teamBId !== teamBId) {
      clearScoreDraft(matchId);
      return null;
    }
    if (!Number.isSafeInteger(draft.scoreA) || draft.scoreA < 0
      || !Number.isSafeInteger(draft.scoreB) || draft.scoreB < 0) return null;
    return draft;
  } catch { return null; }
}

export function saveScoreDraft(matchId: string, form: FormData, endScores: readonly EndScore[] | null, teamAId: string, teamBId: string): ScoreDraft {
  const draft = { teamAId, teamBId, scoreA: Number(form.get('scoreA')), scoreB: Number(form.get('scoreB')), endScores,
    endA: form.getAll('endA').map(String), endB: form.getAll('endB').map(String) };
  try { sessionStorage.setItem(keyFor(matchId), JSON.stringify(draft)); } catch { /* Keep the mounted form editable when storage is unavailable. */ }
  return draft;
}
export function clearScoreDraft(matchId: string): void {
  try { sessionStorage.removeItem(keyFor(matchId)); } catch { /* Storage can be disabled. */ }
}
