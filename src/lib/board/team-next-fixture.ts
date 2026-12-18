import { nextTeamMatch, taipeiDay, type BoardData, type BoardMatch } from './model';
import type { OpsView } from './ops-model';

export function scheduledTeamFixture(match: BoardMatch, day: string) {
  const date = match.scheduledAt === null ? day : taipeiDay(match.scheduledAt);
  const dateLabel = date === day ? null : `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
  return { kind: 'scheduled' as const, when: [dateLabel, match.timeLabel].filter(Boolean).join(' '), court: match.court };
}

type TeamNextFixture = ReturnType<typeof scheduledTeamFixture> | { kind: 'message'; text: string };

export function teamNextFixture(matches: readonly BoardMatch[], teamId: string, day: string,
  ops: Pick<OpsView, 'list' | 'rounds'> | undefined, withdrawn: boolean | undefined,
  teamStages?: BoardData['teamStages']): TeamNextFixture {
  const empty = { kind: 'message', text: '目前沒有已排定的下一場' } as const;
  if (withdrawn === true) return empty;

  const next = nextTeamMatch(matches, teamId);
  if (next) return scheduledTeamFixture(next, day);
  if (withdrawn !== false || !ops) return empty;

  const assignment = teamStages?.[teamId] ?? (teamStages === undefined ? matches.reduce<BoardMatch | undefined>((last, match) => {
    if (match.teamAId === null || match.teamBId === null || (match.teamAId !== teamId && match.teamBId !== teamId)) return last;
    return !last || match.stageOrder > last.stageOrder ? match : last;
  }, undefined) : undefined);
  const stage = ops.list.stages.find((row) => row.stageId === assignment?.stageId);
  if (stage?.format !== 'swiss') return empty;

  const rounds = ops.rounds?.[stage.stageId];
  const nextRound = rounds?.find((row) => row.state === 'undrawn');
  const byeRound = teamStages?.[teamId]?.byeRound;
  if (nextRound) {
    return { kind: 'message', text: `${byeRound === undefined ? '' : '本輪輪空，'}第 ${nextRound.round} 輪待配對` };
  }
  const finalRound = rounds?.at(-1);
  return finalRound && finalRound.round === byeRound && finalRound.state === 'playing' ? { kind: 'message', text: '本輪輪空' } : empty;
}
