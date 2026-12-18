import { expect, it } from 'vitest';
import { advancementFixture } from '@/app/style-check/board/adv-fixture';
import { advancementPreviewChart } from './advancement-preview';

it('fills the exact planned match without mutating the source chart', () => {
  const { ops } = advancementFixture('219')!;
  const chart = ops.charts![0];
  if (chart.kind !== 'elimination') throw new Error('elimination fixture');
  const id = chart.sections[0].rounds[0].matches[0].row.id;
  const result = advancementPreviewChart(chart, { error: null, random: false, fills: [{ match_id: id, team_a_id: 'b', team_b_id: 'c' }] }, { b: '安和隊', c: '福壽隊' });
  if (result?.kind !== 'elimination') throw new Error('elimination result');
  expect(result.sections[0].rounds[0].matches[0].row.a.name).toBe('安和隊');
  expect(result.sections[0].rounds[0].matches[0].row.b.name).toBe('福壽隊');
  expect(chart.sections[0].rounds[0].matches[0].row.a.name).toBe('仁愛隊');
});
it('hides every hypothetical placement for a random draw, even if fills are supplied', () => {
  const chart = advancementFixture('219')!.ops.charts![0];
  const result = advancementPreviewChart(chart, { error: null, random: true, fills: [] }, {});
  if (result?.kind !== 'elimination') throw new Error('elimination result');
  for (const card of result.sections.flatMap((s) => s.rounds.flatMap((r) => r.matches))) {
    expect(card.row.a.teamId).toBeNull(); expect(card.row.b.teamId).toBeNull();
    expect(card.row.a.name).toBe('待定');
  }
});

it('shows actual team names without old placeholder hints when reusing withdrawn seats', () => {
  const chart = advancementFixture('219')!.ops.charts![0];
  if (chart.kind !== 'elimination') throw new Error('elimination fixture');
  const card = chart.sections[0].rounds[0].matches[0];
  card.row.a.hint = '上一階段分組冠軍';
  const result = advancementPreviewChart(chart, { error: null, random: false,
    seatReuse: { error: null, kind: 'reuse', reason: null, swaps: [], seatPlanKey: 'key' },
    fills: [{ match_id: card.row.id, team_a_id: 'b', team_b_id: 'c' }],
  }, { b: '安和隊', c: '福壽隊' });
  if (result?.kind !== 'elimination') throw new Error('elimination result');
  expect(result.sections[0].rounds[0].matches[0].row.a.name).toBe('安和隊');
  expect(result.sections[0].rounds[0].matches[0].row.a.hint).toBeUndefined();
  expect(card.row.a.hint).toBe('上一階段分組冠軍');
});
