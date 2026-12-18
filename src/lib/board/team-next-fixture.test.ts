import { describe, expect, it } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import { teamNextFixture } from './team-next-fixture';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { buildBoardData, findTeams, matchesOnDay, type BoardMatch } from './model';
import { buildStageList, swissRounds, type OpsView, type StageListRow } from './ops-model';
import { organizerFixture } from './ops-fixture';

const day = '2026-12-08';
const match = boardFixture(16).matches.find(({ teamAId }) => teamAId !== null)!;
const teamId = match.teamAId!;
const swiss = { ...match, stageId: 'swiss', stageOrder: 1, boardStatus: 'dn', scheduledAt: '2026-12-08T00:30:00Z' } satisfies BoardMatch;
const stage: StageListRow = {
  stageId: swiss.stageId, stageName: '瑞士制', divisionId: 'division', divisionName: '公開組',
  format: 'swiss', state: 'playing', played: 1, total: 1, pending: true, submitted: false,
  nextStageId: null, nextRound: 2, finishedRound: 1,
};
const ops: Pick<OpsView, 'list' | 'rounds'> = {
  list: { stages: [stage], today: { played: 1, total: 1 } },
  rounds: { swiss: [
    { round: 1, state: 'done', played: 1, total: 1, canDraw: false },
    { round: 2, state: 'undrawn', played: 0, total: 0, canDraw: true },
    { round: 3, state: 'undrawn', played: 0, total: 0, canDraw: false },
  ] },
};
const empty = { kind: 'message', text: '目前沒有已排定的下一場' };

describe('team next fixture', () => {
  it('uses the first undrawn Swiss round after the last match', () => {
    expect(teamNextFixture([swiss], teamId, day, ops, false)).toEqual({ kind: 'message', text: '第 2 輪待配對' });
  });

  it.each(['no', 'wt', 'lv'] as const)('dates a cross-day fixture with status %s', (boardStatus) => {
    const tomorrow: BoardMatch = { ...swiss, id: 'tomorrow', boardStatus, court: 3,
      scheduledAt: '2026-12-09T00:30:00Z', timeLabel: '08:30' };
    expect(teamNextFixture([tomorrow, swiss], teamId, day, ops, false)).toEqual({ kind: 'scheduled', when: '12/9 08:30', court: 3 });
  });

  it('preserves the planned time label on the selected day', () => {
    const sameDay: BoardMatch = { ...swiss, id: 'later', boardStatus: 'no', court: 3,
      scheduledAt: '2026-12-08T04:30:00Z', timeLabel: '約 12:30' };
    expect(teamNextFixture([sameDay, swiss], teamId, day, ops, false)).toEqual({ kind: 'scheduled', when: '約 12:30', court: 3 });
  });

  it.each([true, undefined])('uses the fallback for withdrawal state %s', (withdrawn) => {
    expect(teamNextFixture([swiss], teamId, day, ops, withdrawn)).toEqual(empty);
  });

  it('uses the fallback when all Swiss rounds have been drawn', () => {
    const rounds = { swiss: ops.rounds!.swiss.map((round) => ({ ...round, state: 'done' as const })) };
    expect(teamNextFixture([swiss], teamId, day, { ...ops, rounds }, false)).toEqual(empty);
  });

  it('uses the most advanced stage across dates, including an elimination stage', () => {
    const eliminated = { ...swiss, stageId: 'elim', stageOrder: 2, scheduledAt: '2026-12-09T00:30:00Z' };
    const list = { ...ops.list, stages: [stage, { ...stage, stageId: 'elim', format: 'single_elim' as const }] };
    expect(teamNextFixture([eliminated, swiss], teamId, day, { ...ops, list }, false)).toEqual(empty);
  });
});

function openingSwiss() {
  const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
  const [stage] = snapshot.stages;
  snapshot.stages = [stage];
  const allRounds = snapshot.matches.filter((match) => match.stageId === stage.id);
  snapshot.matches = allRounds.filter((match) => match.roundNo === 1);
  const bye = snapshot.matches.find((match) => match.teamBId === null)!;
  const data = (date = day) => {
    const data = buildBoardData(snapshot, [], 0);
    const opsView = { list: buildStageList(snapshot, ops), rounds: { [stage.id]: swissRounds(snapshot, stage.id) } };
    return { data, opsView, fixture: (id = bye.teamAId!, withdrawn: boolean | undefined = false) =>
      teamNextFixture(data.matches, id, date, opsView, withdrawn, data.teamStages) };
  };
  return { snapshot, stage, bye, allRounds, data };
}

describe('Swiss board search', () => {
  it('finds an opening bye whose team has no match card, regardless of the selected day', () => {
    const { bye, data } = openingSwiss();
    expect(data().data.matches.some((match) => match.id === bye.id)).toBe(false);
    const waiting = { kind: 'message', text: '本輪輪空，第 2 輪待配對' };
    expect(data().fixture()).toEqual(waiting);
    expect(data('2026-12-09').fixture()).toEqual(waiting);
    expect(data().fixture('team-1')).toEqual({ kind: 'message', text: '第 2 輪待配對' });
    expect(data().fixture(bye.teamAId!, true)).toEqual(empty);
    const { data: board, opsView } = data();
    expect(teamNextFixture(board.matches, bye.teamAId!, day, opsView, undefined, board.teamStages)).toEqual(empty);
  });

  it.each([
    ['empty seat', { teamAId: null }],
    ['reserved slot', { teamAId: null, matchNo: 8, courtNo: 1, scheduledAt: '2026-12-08T00:00:00Z' }],
    ['awaiting team', { courtNo: 1, scheduledAt: '2026-12-08T00:00:00Z' }],
    ['numbered one-sided match', { matchNo: 8 }],
    ['round/key mismatch', { matchKey: 'swiss:r2:m3' }],
    ['unknown team', { teamAId: 'missing' }],
  ] as const)('does not infer a bye from a %s', (_label, patch) => {
    const { bye, data } = openingSwiss();
    Object.assign(bye, patch);
    expect(data().fixture('team-5')).toEqual(empty);
  });

  it('does not count an elimination bye even when it comes after a Swiss bye', () => {
    const { snapshot, stage, bye, data } = openingSwiss();
    const elimination = { ...stage, id: 'elim', stageOrder: 2, format: 'single_elim' as const,
      config: { ...stage.config, format: 'single_elim' as const } };
    snapshot.stages.push(elimination);
    snapshot.matches.push({ ...bye, id: 'elim-bye', stageId: elimination.id, matchKey: 'se:r1:m1' });
    expect(data().data.teamStages?.[bye.teamAId!]).toEqual({ stageId: elimination.id });
    expect(data().fixture()).toEqual(empty);
  });

  it('keeps a bye for an active final round and clears it when the round ends', () => {
    const { snapshot, allRounds, data } = openingSwiss();
    snapshot.matches = allRounds.map((match) => match.roundNo === 3 && match.teamBId
      ? { ...match, status: 'playing', scoreA: null, scoreB: null } : match);
    expect(data().fixture('team-2')).toEqual({ kind: 'message', text: '本輪輪空' });
    snapshot.matches = allRounds;
    expect(data().fixture('team-2')).toEqual(empty);
  });

  it('clears a prior bye after the next draw, even when the new match is already complete', () => {
    const { snapshot, allRounds, data } = openingSwiss();
    snapshot.matches = allRounds.filter((match) => match.roundNo <= 2);
    expect(data().fixture()).toEqual({ kind: 'message', text: '第 3 輪待配對' });
  });

  it('uses the full roster, preserves same-name teams, deduplicates IDs, and prioritizes live fixtures', () => {
    const live = { ...swiss, boardStatus: 'lv' as const };
    const others = Array.from({ length: 7 }, (_, i) => ({ id: `roster-team-${i}`, name: 'Same' }));
    const roster = [
      { divisionName: '公開組', teams: [{ id: 'unscheduled', name: 'Same' }, ...others] },
      { divisionName: 'U13', teams: [{ id: 'unscheduled', name: 'Same' }, { id: teamId, name: 'Same' }] },
    ];
    const matches = [live, { ...swiss, id: 'one-sided', teamAId: 'unscheduled', teamBId: null, boardStatus: 'wt' as const }];
    const found = findTeams(matches, ' sAME ', roster);
    expect(found).toHaveLength(8);
    expect(found[0]).toMatchObject({ id: teamId, divisionName: 'U13', current: live });
    expect(found.filter(({ id }) => id === 'unscheduled')).toEqual([
      { id: 'unscheduled', name: 'Same', divisionName: '公開組', current: null, next: null },
    ]);
    expect(findTeams(matchesOnDay({ ...boardFixture(16), matches }, '2026-12-10'), 'same', roster)).toHaveLength(8);
  });
});
