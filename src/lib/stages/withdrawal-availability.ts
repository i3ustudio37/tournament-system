import type { MatchRecord, StageRecord } from './types';

export const WITHDRAW_UNSUPPORTED = '這個階段的晉級目前不能撤回，換隊請用「調整晉級名單」。';

/** Match the RPC's started check across the target and its later division stages. */
export function withdrawalHasStarted(
  stages: readonly StageRecord[],
  matches: readonly (Pick<MatchRecord, 'stageId' | 'status' | 'scoreA' | 'scoreB' | 'actualStartedAt'> & {
    endScores: unknown;
  })[],
  target: StageRecord,
): boolean {
  const affected = new Set(stages.filter((stage) =>
    stage.divisionId === target.divisionId && stage.stageOrder >= target.stageOrder,
  ).map((stage) => stage.id));
  return matches.some((match) => affected.has(match.stageId) && (
    match.status !== 'pending' || match.scoreA !== null || match.scoreB !== null ||
    match.endScores !== null || match.actualStartedAt != null
  ));
}
