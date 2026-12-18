import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { buildMatchViews } from '@/app/(app)/t/[id]/schedule/model';
import { PrintScheduleSheet } from '@/app/(app)/t/[id]/schedule/PrintScheduleSheet';
import { starfieldFixture } from '@/app/style-check/print/_fixtures/sample-event';
import { legacyBaselineFixture } from '@/app/style-check/print/legacy-baseline/fixture';

it.each([
  { sample: 'swiss', stageName: '預賽', matchKey: 'swiss:r2:m1', title: '公開組 · 預賽 · 第 2 輪', printed: '公開組 · 第 2 輪' },
  { sample: 'round-robin', stageName: '循環預賽', matchKey: 'rr:g1:r2:m1', title: '公開組 · 循環預賽', printed: '公開組 · 循環預賽' },
  { sample: 'single-elim', stageName: '淘汰賽', matchKey: 'se:r3:m1', title: '公開組 · 淘汰賽 · 4 強', printed: '公開組 · 4 強' },
] as const)('builds the O5 title and prints the compact title for $sample', ({ sample, stageName, matchKey, title, printed }) => {
  const { division, stages, matches, teams, schedule, eventName } = legacyBaselineFixture(sample);
  const views = buildMatchViews({
    stages: [{ ...stages[0], name: stageName }],
    matches,
    teamNames: new Map(teams.map((team) => [team.id, team.name])),
    eventDate: schedule.days[0].date,
    divisions: [division],
    conflictRefs: new Set(),
  });
  const view = views.find((entry) => entry.matchKey === matchKey)!;
  expect(`${view.divisionName} · ${view.printTitle?.title}`).toBe(title);
  const html = renderToStaticMarkup(createElement(PrintScheduleSheet, {
    eventName, dayTitle: '第一天', detail: '', views: [view],
  }));
  expect(html).toContain(`title="${printed}">${printed}</span>`);
});

it('uses the full round-robin draw to identify the first fixture of the second cycle', () => {
  const { stages, matches, teams, schedule } = starfieldFixture();
  const stage = stages.find(({ format }) => format === 'round_robin')!;
  const views = buildMatchViews({
    stages,
    matches,
    teamNames: new Map(teams.map((team) => [team.id, team.name])),
    eventDate: schedule.days[0].date,
    divisions: schedule.divisions,
    conflictRefs: new Set(),
  });
  expect(views.find((view) => view.stageId === stage.id && view.roundNo === 1)?.printTitle?.round)
    .toBe('第 1 循環');
  expect(views.find((view) => view.stageId === stage.id && view.roundNo === 4)?.printTitle?.round)
    .toBe('第 2 循環');
});
