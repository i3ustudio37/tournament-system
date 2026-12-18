import { describe, expect, it } from 'vitest';
import { fixtureBoard } from '../contract-fixture';
import { withChampionRoundCaption } from './__fixtures__/champion-round-caption';
import frozenRatio from './__snapshots__/v1-fixture-ratio.json';
import { toPublicTournamentV1 } from './to-v1';

/** Three one-win teams: A separates on ratio; B/C remain tied despite B's win. */
export function ratioBoard() {
  const board = fixtureBoard();
  const ids = ['team-1', 'team-2', 'team-3'];
  board.stages = board.stages.map((stage) => stage.id === 'stage-rr'
    ? { ...stage, config: { ...stage.config, tiebreakRule: 'ratio-v1' as const } } : stage);
  board.entries = board.entries.filter((entry) => entry.stageId !== 'stage-rr' || ids.includes(entry.teamId));
  board.matches = board.matches.filter((match) => match.stageId !== 'stage-rr');
  const template = fixtureBoard().matches[0];
  const results = [
    ['team-1', 'team-2', 13, 2], ['team-2', 'team-3', 10, 3], ['team-3', 'team-1', 12, 10],
  ] as const;
  board.matches.push(...results.map(([teamAId, teamBId, scoreA, scoreB], i) => ({
    ...template, id: `ratio-${i}`, matchKey: `rr:g1:r${i + 1}:m1`, roundNo: i + 1,
    teamAId, teamBId, scoreA, scoreB, status: 'done' as const,
  })));
  return board;
}

describe('ratio-v1 keeps the v1 public contract', () => {
  it('exports whole-table labels, null Swiss values, ratios and the unresolved playoff notice', () => {
    const dto = toPublicTournamentV1(ratioBoard());
    const table = dto.results.standings.find((table) => table.stageId === 'stage-rr')!;
    expect(table.rows.map(({ teamId, rank }) => [teamId, rank])).toEqual([
      ['team-1', 1], ['team-3', 2], ['team-2', 2],
    ]);
    expect(table.rows.every((row) => row.tiebreakValues === null)).toBe(true);
    expect(table.rows.map((row) => row.decidedBy)).toEqual(['全組商率', null, null]);
    expect(table.rows.map((row) => row.pointsRatio)).toEqual([1.643, 0.75, 0.75]);
    expect(table.tiePlayoffNotice).toBe(true);
    expect(table.tiebreakers).toEqual(['積分', '全組商率', '加賽']);
    expect(JSON.stringify(dto)).toBe(JSON.stringify(withChampionRoundCaption(frozenRatio, 'm-se:r1:m1')));
  });
});
