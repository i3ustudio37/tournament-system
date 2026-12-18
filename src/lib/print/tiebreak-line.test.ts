import { expect, it } from 'vitest';
import { printTiebreakLine } from './tiebreak-line';

it('uses the configured Swiss order, abbreviated print columns and corresponding legend', () => {
  const card = printTiebreakLine({
    format: 'swiss', tiebreakRule: 'swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full',
  });
  expect(card.line).toBe('比序：勝 → BHN → fBHN → 分差 → 得分 → 兩隊對戰');
  expect(card.legend).toContain('BHN｜所有對手的勝場加總');
});

it('lists head-to-head points when draws are allowed', () => {
  const card = printTiebreakLine({
    format: 'round_robin', tiebreakRule: 'h2h-diff-v1', allowDraws: true,
  });
  expect(card.line).toBe('比序：積分 → 相關積分 → 相關分差 → 相關得分 → 加賽');
  expect(card.legend).toContain('相關積分｜相關隊伍積分');
});
