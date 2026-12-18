import type { MatchScoreCardProps } from '../scoring/MatchScoreCard';
import type { MatchView } from './model';

export function scheduleScoreCardProps(view: MatchView, tournamentId: string, expectedRevision: number): MatchScoreCardProps | null {
  if (view.scoreEntry.teamAId === null || view.scoreEntry.teamBId === null) return null;

  return {
    tournamentId,
    matchId: view.id,
    expectedRevision,
    stageId: view.stageId,
    matchKey: view.matchKey,
    teamAId: view.scoreEntry.teamAId,
    teamBId: view.scoreEntry.teamBId,
    fullLabel: view.fullLabel,
    court: view.court,
    meta: [view.timeLabel, view.court === null ? null : `場地 ${view.court}`]
      .filter((part): part is string => part !== null)
      .join(' · '),
    teamA: view.teamA,
    teamB: view.teamB,
    mode: view.scoreEntry.mode,
    allowDraws: view.scoreEntry.allowDraws,
    pointsToWin: view.scoreEntry.pointsToWin,
    endsLimit: view.scoreEntry.endsLimit,
    scoreA: view.scoreEntry.scoreA,
    scoreB: view.scoreEntry.scoreB,
    endScores: view.scoreEntry.endScores,
    status: view.scoreEntry.status,
    actualStartedAt: view.scoreEntry.actualStartedAt ?? null,
    conditional: view.conditional,
    next: false,
  };
}

export function scheduleScoreCardKey(props: MatchScoreCardProps): string {
  return `${props.matchId}:${props.teamAId}:${props.teamBId}:${props.scoreA}:${props.scoreB}:${JSON.stringify(props.endScores)}:${props.status}:${props.actualStartedAt ?? ''}`;
}
