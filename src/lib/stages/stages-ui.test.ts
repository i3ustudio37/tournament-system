import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StagesView } from '@/app/(app)/t/[id]/stages/StagesView';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { StageDrawRow, StageExpansion, stageGroups } from '@/app/(app)/t/[id]/stages/StageExpansion';
import { organizerFixture } from '@/lib/board/ops-fixture';
import { buildStageList, swissRounds } from '@/lib/board/ops-model';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { defaultStageConfig } from './config';
import type { MatchRecord, StageRecord } from './types';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({ applyStagePlan: vi.fn(), editStage: vi.fn(), removeStage: vi.fn(), reorderStage: vi.fn(), changeStageStructure: vi.fn(), redrawStage: vi.fn(), adjustStageDraw: vi.fn() }));
const stage: StageRecord = { id: 's', divisionId: 'd', name: '決賽', stageOrder: 1,
  format: 'single_elim', config: defaultStageConfig('single_elim'), status: 'active' };
const match: MatchRecord = { id: 'm', stageId: 's', matchKey: 'se:r1:m1', roundNo: 1,
  groupNo: null, teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: 1,
  courtNo: 1, scheduledAt: '2026-09-22T10:30:00+08:00', exactTime: false,
  conditional: false, status: 'pending' };

describe('stage page presentation', () => {
  it.each(['swiss', 'single_elim'] as const)('matches board counts with a bye in %s', (format) => {
    const { snapshot, ops } = organizerFixture(fixtureBoard());
    const division = snapshot.schedule.divisions[0];
    const current: StageRecord = { ...stage, divisionId: division.id, format,
      config: { ...defaultStageConfig(format), ...(format === 'swiss' ? { roundCount: 1 } : {}) } };
    const prefix = format === 'swiss' ? 'swiss' : 'se';
    const matches: MatchRecord[] = [
      { ...match, matchKey: `${prefix}:r1:m1`, teamAId: 'a', teamBId: 'b', scoreA: 13, scoreB: 7, status: 'done' },
      { ...match, id: 'm2', matchKey: `${prefix}:r1:m2`, teamAId: 'c', teamBId: 'd', matchNo: 2 },
      { ...match, id: 'bye', matchKey: `${prefix}:r1:m3`, teamAId: 'e', matchNo: null, scheduledAt: null, courtNo: null, status: 'done' },
    ];
    const stages = [current];
    const updated = { ...snapshot, stages, matches: matches.map((row) => ({ ...row, endScores: null })) };
    const counts = format === 'swiss'
      ? swissRounds(updated, current.id)[0]
      : buildStageList(updated, { ...ops, entries: [] }).stages[0];
    expect(counts).toMatchObject({ played: 1, total: 2 });

    const row = { stage: current, entries: [], matches };
    const props = { tournamentId: 't', divisionOrder: 1, stages, teams: [] };
    const views = [
      renderToStaticMarkup(createElement(StageExpansion, { ...props, ...row })),
      renderToStaticMarkup(createElement(StageDrawRow, { ...props, row, stageIndex: 0 })),
    ];
    for (const html of views) {
      expect(html).toContain(`共 ${counts.total} 場`);
      expect(html).not.toContain('個預留時段');
      if (format === 'swiss') expect(html).toContain(`${counts.played}／${counts.total} 場完成`);
    }
  });

  it('renders the planner once and sends match details to the schedule and bracket links', () => {
    const props = { tournament: { id: 't', name: '合成賽事' }, division: { id: 'd', name: '公開組' },
      divisions: [], stages: [stage], teams: [], matches: [match], swissPanels: [],
      planner: createElement('h2', null, '階段規劃'), renderSwissPanel: () => null };
    const html = renderToStaticMarkup(createElement(StagesView, props));
    expect(html.match(/<h2[^>]*>階段規劃<\/h2>/g)).toHaveLength(1);
    expect(html).not.toContain('已套用階段');
    expect(html).not.toContain('aria-label="切換組別"');
    // Equivalent division summary info (0 隊 · 1 個階段 · 1 場) now renders inside StagePlanEditor's header/flow.
    const plannedHtml = renderToStaticMarkup(createElement(StagesView, {
      ...props,
      planner: createElement(StagePlanEditor, {
        tournamentId: 't',
        divisionId: 'd',
        divisionName: '公開組',
        rosterCount: 0,
        expectedRevision: 1,
        initialStages: [{ clientKey: stage.id, existingStageId: stage.id, name: stage.name, config: stage.config }],
        stageMatchCounts: { [stage.id]: 1 },
        locked: false,
        previewOnly: true,
      }),
    }));
    expect(plannedHtml).toContain('0 隊');
    expect(plannedHtml.match(/data-stage-card="true"/g)).toHaveLength(1);
    expect(plannedHtml).toContain('階段 1');
    expect(plannedHtml).toMatch(/<b[^>]*>1<\/b>\s*場/);
    // The redesigned stage page no longer duplicates opponents or timing.
    expect(html).not.toContain('待定 vs 待定');
    expect(html).not.toContain('10:30');
    const expansionProps = { tournamentId: 't', divisionOrder: 1, stage, stages: [stage], entries: [], teams: [], matches: [match] };
    const expansion = renderToStaticMarkup(createElement(StageExpansion, expansionProps));
    expect(expansion).toContain('共 1 場');
    expect(expansion).toContain('href="/t/t?step=generate&amp;view=table"');
    expect(expansion).toContain('href="/t/t?step=generate&amp;d=1&amp;view=bracket&amp;stage=1"');
    expect(expansion).toContain('場次號、時間、場地與比分請到賽程表查看');
    const exact = renderToStaticMarkup(createElement(StageExpansion, { ...expansionProps, matches: [{ ...match, exactTime: true }] }));
    expect(exact).toBe(expansion);
  });
  it('uses recorded group membership and current draw order without inventing team slots from match order', () => {
    const grouped: StageRecord = { ...stage, format: 'round_robin', config: { ...defaultStageConfig('round_robin'), groupCount: 2 } };
    const entries = [{ stageId: 's', teamId: 'a', groupNo: 1, seedInStage: 2 }, { stageId: 's', teamId: 'b', groupNo: 1, seedInStage: 1 }];
    const draw = { version: 1 as const, kind: 'groups' as const, method: 'seed' as const, sameUnit: 'separate' as const, groupCount: 2, inputTeamIds: ['a', 'b'], groups: [['a'], ['b']], adjusted: true as const };
    expect(stageGroups(grouped, entries, [], draw).map((group) => group.rows.map((row) => row.teamId))).toEqual([['a'], ['b']]);
    const fallback = stageGroups(grouped, [], [{ ...match, groupNo: 2, teamAId: 'b' }]);
    expect(fallback[0]).toMatchObject({ groupNo: 2, rows: [{ teamId: 'b', seed: null }] });
    const html = renderToStaticMarkup(createElement(StageExpansion, { tournamentId: 't', divisionOrder: 1, stage: grouped, stages: [grouped], entries, teams: [{ id: 'a', name: '石虎', org: '北投', seed: 2 }, { id: 'b', name: '追風', org: '內湖', seed: 1 }], matches: [], draw }));
    expect(html).toContain('role="tabpanel"'); expect(html).toContain('北投'); expect(html).toContain('已調整');
    expect(html).toContain('種子序'); expect(html).toContain('B 組');
    // #200: drawn but not scheduled reads as pending, not 「共 0 場」.
    expect(html).toContain('尚未產生賽程'); expect(html).not.toContain('共 0 場');
  });
  it('shows an undrawn explanation and distinguishes Swiss reserved rounds from completed pairings', () => {
    const empty = renderToStaticMarkup(createElement(StageExpansion, { tournamentId: 't', divisionOrder: 1, stage, stages: [stage], entries: [], teams: [], matches: [] }));
    expect(empty).toContain('尚未抽籤');
    const swiss: StageRecord = { ...stage, format: 'swiss', config: { ...defaultStageConfig('swiss'), roundCount: 2 } };
    const html = renderToStaticMarkup(createElement(StageExpansion, { tournamentId: 't', divisionOrder: 1, stage: swiss, stages: [swiss], entries: [], teams: [], matches: [{ ...match, matchKey: 'swiss:r1:m1', teamAId: 'a', teamBId: 'b', status: 'done' }, { ...match, id: 'r', matchKey: 'swiss:r2:m1', roundNo: 2 }], swissPanel: createElement('button', null, '抽下一輪') }));
    expect(html).toContain('第 1 輪'); expect(html).toContain('第 2 輪'); expect(html).toContain('尚未配對'); expect(html).toContain('抽下一輪');
    expect(html).toContain('1 個預留時段');
  });
});
