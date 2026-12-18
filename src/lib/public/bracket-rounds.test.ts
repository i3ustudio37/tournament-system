/** #135: the contract's `bracket.roundLabel` is the heading the public 賽程圖 draws. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/p/[slug]/rr-view-store', () => ({
  useStoredRoundRobinView: () => null,
  writeStoredRoundRobinView: () => {},
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));

import { PublicBracket } from '@/app/p/[slug]/PublicBracket';

import { scopePublicDivision, trustedPublicRows } from './board';
import { bracketRoundLabel, drawingRoundLabel, knockoutRoundLabel, lastWinnersRound } from './bracket-rounds';
import { fixtureBracketBoard } from './contract-fixture-bracket';
import { toPublicTournamentV1 } from './contract/to-v1';

describe('bracketRoundLabel', () => {
  it('names single elimination rounds by teams left', () => {
    expect(bracketRoundLabel('single_elim', { region: 'winners', round: 1 }, 3)).toBe(knockoutRoundLabel(1, 3));
    expect(bracketRoundLabel('single_elim', { region: 'winners', round: 1 }, 3)).toBe('8 強');
    expect(bracketRoundLabel('single_elim', { region: 'winners', round: 3 }, 3)).toBe('冠軍賽');
    expect(bracketRoundLabel('single_elim', { region: 'placement', round: 2 }, 3)).toBe('名次賽');
  });

  it('names double elimination rounds by side', () => {
    expect(bracketRoundLabel('double_elim', { region: 'winners', round: 2 }, 3)).toBe('第 2 輪');
    expect(bracketRoundLabel('double_elim', { region: 'losers', round: 2 }, 3)).toBe('敗部 · 第 2 輪');
    expect(bracketRoundLabel('double_elim', { region: 'grand_final', round: 1 }, 3)).toBe('冠軍賽');
    expect(bracketRoundLabel('double_elim', { region: 'grand_final', round: 2 }, 3)).toBe('冠軍賽 第 2 場');
    expect(bracketRoundLabel('double_elim', { region: 'placement', round: 1 }, 3)).toBe('名次賽');
    expect(bracketRoundLabel('group_double_elim', { region: 'winners', round: 1 }, 0)).toBe('勝部 · 第 1 輪');
    expect(bracketRoundLabel('group_double_elim', { region: 'losers', round: 3 }, 0)).toBe('敗部 · 第 3 輪');
    expect(bracketRoundLabel('group_double_elim', { region: 'placement', round: 1 }, 0)).toBe('名次賽');
  });

  it('reads the deepest winners round, ignoring other regions and unknown keys', () => {
    expect(lastWinnersRound([{ region: 'winners', round: 2 }, { region: 'losers', round: 5 }, null])).toBe(2);
    expect(lastWinnersRound([])).toBe(0);
  });
});

describe('drawingRoundLabel (issue 188)', () => {
  it('uses the knockout names for single elimination, with the first round as 第 1 輪 when the field is not a power of two', () => {
    expect(drawingRoundLabel('single_elim', { region: 'winners', round: 1 }, 3, false)).toBe('8 強');
    expect(drawingRoundLabel('single_elim', { region: 'winners', round: 1 }, 3, true)).toBe('第 1 輪');
    expect(drawingRoundLabel('single_elim', { region: 'winners', round: 2 }, 3, true)).toBe('4 強');
    expect(drawingRoundLabel('single_elim', { region: 'winners', round: 3 }, 3, true)).toBe('冠軍賽');
    expect(drawingRoundLabel('single_elim', { region: 'placement', round: 1 }, 3, false)).toBe('名次賽');
  });

  it('uses the shared headings for double and grouped double elimination', () => {
    expect(drawingRoundLabel('double_elim', { region: 'winners', round: 1 }, 3, true)).toBe('第 1 輪');
    expect(drawingRoundLabel('group_double_elim', { region: 'losers', round: 2 }, 0, true)).toBe('敗部 · 第 2 輪');
    expect(drawingRoundLabel('double_elim', { region: 'placement', round: 1 }, 3, true)).toBe('名次賽');
    expect(drawingRoundLabel('group_double_elim', { region: 'placement', round: 1 }, 0, true)).toBe('名次賽');
  });
});

describe('contract roundLabel = public 賽程圖 headings', () => {
  const board = fixtureBracketBoard();
  const dto = toPublicTournamentV1(board);
  const rows = trustedPublicRows({ ...board, divisions: board.schedule.divisions });

  it.each(board.schedule.divisions.map((division) => division.id))('%s', (divisionId) => {
    const scope = scopePublicDivision({ divisionId, ...rows });
    const html = renderToStaticMarkup(createElement(PublicBracket, {
      now: null, basePath: '/p/x', stages: scope.stages, matches: scope.matches, teams: scope.teams, entries: scope.entries,
    }));
    const stageIds = new Set(scope.stages.map((stage) => stage.id));
    const labels = new Set(dto.matches.filter((match) => stageIds.has(match.stageId)).map((match) => match.bracket!.roundLabel));

    expect(labels.size).toBeGreaterThan(1);
    for (const label of labels) expect(html).toMatch(new RegExp(`<h[45][^>]*>${label}</h[45]>|>${label}<`));
  });
});
