import { describe, expect, it } from 'vitest';
import { fixtureBoard } from '../contract-fixture';
import { withChampionRoundCaption } from './__fixtures__/champion-round-caption';
import frozenDraws from './__snapshots__/v1-fixture-draws.json';
import { toPublicTournamentV1 } from './to-v1';

export function drawFixture() {
  const board = fixtureBoard();
  board.stages = board.stages.map((stage) => stage.id === 'stage-rr'
    ? { ...stage, config: { ...stage.config, allowDraws: true, tiebreakRule: 'h2h-ratio-v1', time: { ...stage.config.time, extraEnds: 1 } } } : stage);
  board.matches = board.matches.map((match) => match.id === 'm-rr:g1:r1:m1' ? { ...match, scoreA: 6, scoreB: 6 } : match);
  return toPublicTournamentV1(board);
}

describe('v1 draws fixture', () => {
  it('adds only draw and draw-stage standings fields', () => {
    const dto = drawFixture();
    expect(dto.matches.find((match) => match.id === 'm-rr:g1:r1:m1')?.draw).toBe(true);
    expect(dto.matches.filter((match) => match.id !== 'm-rr:g1:r1:m1').every((match) => !Object.hasOwn(match, 'draw'))).toBe(true);
    expect(dto.results.standings[0].rows.every((row) => typeof row.drawn === 'number' && typeof row.points === 'number')).toBe(true);
    expect(JSON.stringify(dto)).toBe(JSON.stringify(withChampionRoundCaption(frozenDraws, 'm-se:r1:m1')));
  });
  it('keeps the table wording, abbreviates the summary and keeps the time item', () => {
    const dto = drawFixture();
    const summary = dto.summary.flatMap((division) => division.stages).find((stage) => stage.stageId === 'stage-rr')!;
    const tableWords = dto.results.standings[0].tiebreakers;
    expect(tableWords).toEqual([
      '積分', '相關隊伍積分',
      '相關隊伍商率', '相關隊伍分差', '相關隊伍得分', '加賽',
    ]);
    expect(tableWords[0]).toBe('積分');
    expect(summary.tiebreakers).toEqual(['積分', '相關積分', '相關商率', '相關分差', '相關得分', '加賽']);
    expect(summary.tiebreakNote).toContain('積分：勝 3、和 1、負 0。相關積分：只算相關隊伍彼此之間的比賽，得到的積分。');
    expect(summary.items.filter((item) => item.label === '時間')).toHaveLength(1);
    expect(summary.items.find((item) => item.label === '時間')?.value).toContain('同分記平手');
  });
});
