import type { MatchRecord } from './types';

export const STAGE_HAS_SCORES_ERROR = '這個階段已有比分，比序無法修改。';

export function stageHasScores(
  matches: readonly Pick<MatchRecord, 'stageId' | 'status' | 'scoreA' | 'scoreB' | 'actualStartedAt'>[],
  stageId: string,
): boolean {
  return matches.some((match) => match.stageId === stageId && (
    match.status === 'playing' || match.status === 'done' ||
    match.scoreA !== null || match.scoreB !== null || match.actualStartedAt != null
  ));
}
