import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { ScheduleTimeline } from '@/components/ScheduleTimeline';
import { ScheduleGrid } from '@/components/ScheduleGrid';
import { MatchCard } from '@/components/MatchCard';
import { OrganizerDeviceGate } from '@/components/OrganizerDeviceGate';
import { ScheduleMatchBadges, ScheduleMatchCard } from '@/app/(app)/t/[id]/schedule/ScheduleMatch';
import { PrintScheduleSheet } from '@/app/(app)/t/[id]/schedule/PrintScheduleSheet';
import { PublicSchedule } from '@/app/p/[slug]/PublicSchedule';
import { defaultStageConfig } from '@/lib/stages/config';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import { scheduleScoreCardProps, scheduleScoreCardKey } from '@/app/(app)/t/[id]/schedule/score-card';
import { buildMatchViews, type MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { buildStageSections, type StageSection } from '@/app/(app)/t/[id]/bracket/model';
import { planPropagation } from '@/lib/stages/propagate';
import { inOverdueWindow, overdueWindow, startTiming, type StartTiming } from '@/lib/ui/start-timing';

const publicRead = vi.hoisted(() => vi.fn());
vi.mock('@/lib/public/read', () => ({ readPublicBoard: publicRead, getPublicTournament: vi.fn() }));
// #14: the page reads through readPublicPage (board + rules); the rules are not under test here.
vi.mock('@/lib/public/page-data', () => ({
  readPublicPage: async (slug: string) => ({ board: await publicRead(slug), rules: null }),
}));
vi.mock('@/lib/public/rules', () => ({ readPublicRules: vi.fn() }));

const stage: StageRecord = {
  id: 'grouped-stage',
  divisionId: 'division-a',
  stageOrder: 1,
  name: '分組雙敗',
  format: 'group_double_elim',
  config: defaultStageConfig('group_double_elim'),
  status: 'active',
};

function match(id: string, matchKey: string, roundNo: number): MatchRecord {
  return {
    id,
    stageId: stage.id,
    matchKey,
    roundNo,
    groupNo: 1,
    teamAId: `team-a-${id}`,
    teamBId: `team-b-${id}`,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt: '2026-08-01T10:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
  };
}

describe('buildMatchViews grouped double-elimination labels', () => {
  it('continues group letters in organizer and public schedules without changing local keys', () => {
    const firstStage: StageRecord = {
      ...stage,
      id: 'first-groups',
      stageOrder: 1,
      name: '預賽分組',
      format: 'round_robin',
      config: { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 4 },
    };
    const groupedStage = { ...stage, stageOrder: 2 };
    const finalStage: StageRecord = {
      ...stage,
      id: 'final-stage',
      stageOrder: 3,
      name: '單敗決賽',
      format: 'single_elim',
      config: defaultStageConfig('single_elim'),
    };
    const matches = [
      { ...match('group-1', 'gde:g1:wb:r1:m1', 1), matchNo: 201 },
      { ...match('group-2', 'gde:g2:wb:r1:m1', 1), groupNo: 2, matchNo: 202 },
    ];
    const stages = [firstStage, groupedStage, finalStage];
    const views = buildMatchViews({
      stages,
      matches,
      teamNames: new Map(),
      eventDate: '2026-08-01',
      conflictRefs: new Set(),
    });

    expect(views.map((view) => [view.label, view.fullLabel])).toEqual([
      ['E 組 勝部第 1 輪第 1 場', '場次 201 · 分組雙敗 · E 組 勝部第 1 輪第 1 場'],
      ['F 組 勝部第 1 輪第 1 場', '場次 202 · 分組雙敗 · F 組 勝部第 1 輪第 1 場'],
    ]);
    expect(matches.map((entry) => [entry.groupNo, entry.matchKey])).toEqual([
      [1, 'gde:g1:wb:r1:m1'],
      [2, 'gde:g2:wb:r1:m1'],
    ]);

    const publicHtml = renderToStaticMarkup(createElement(PublicSchedule, {
      stages,
      matches,
      teams: [],
      divisions: [],
      selectedDivisionId: null,
      selectedDayDate: '2026-08-01',
      courtCount: 2,
      eventDate: '2026-08-01',
    }));
    expect(publicHtml).toContain('場次 201');
    expect(publicHtml).toContain('E 組');
    expect(publicHtml).toContain('場次 202');
    expect(publicHtml).toContain('F 組');
  });

  it('represents an unpaired Swiss reservation as a reserved slot, not a fixture', () => {
    const swiss: StageRecord = {
      ...stage,
      id: 'swiss-stage',
      name: '瑞士制',
      format: 'swiss',
      config: defaultStageConfig('swiss'),
    };
    const reservation: MatchRecord = {
      ...match('reserved', 'swiss:r2:m1', 2),
      stageId: swiss.id,
      groupNo: null,
      teamAId: null,
      teamBId: null,
      matchNo: 8,
    };
    const [view] = buildMatchViews({
      stages: [swiss],
      matches: [reservation],
      teamNames: new Map(),
      eventDate: '2026-08-01',
      conflictRefs: new Set(),
    });

    expect(view).toMatchObject({
      reserved: true,
      status: '預留時段',
      court: 1,
      timeLabel: '10:00',
    });
  });

  it('renders the reserved slot without an invented matchup or score', () => {
    const swiss: StageRecord = {
      ...stage,
      id: 'swiss-stage',
      name: '瑞士制',
      format: 'swiss',
      config: defaultStageConfig('swiss'),
    };
    const reservation: MatchRecord = {
      ...match('reserved-render', 'swiss:r2:m1', 2),
      stageId: swiss.id,
      groupNo: null,
      teamAId: null,
      teamBId: null,
      matchNo: 8,
    };
    const [view] = buildMatchViews({
      stages: [swiss],
      matches: [reservation],
      teamNames: new Map(),
      eventDate: '2026-08-01',
      conflictRefs: new Set(),
    });

    const html = renderToStaticMarkup(createElement(ScheduleTimeline, { views: [view] }));

    expect(html).toContain('時段預留，尚未配對');
    expect(html).toContain('保留時段');
    expect(html).not.toContain('待定');
    expect(html).not.toContain('vs');

    const printHtml = renderToStaticMarkup(createElement(PrintScheduleSheet, {
      eventName: '賽事',
      dayTitle: '8/1（六）',
      detail: '全部組別',
      views: [view],
    }));

    expect(printHtml).toContain('時段預留，尚未配對');
    expect(printHtml).toContain('#8');
    expect(printHtml).not.toContain('待定 對 待定');
    expect(printHtml).toMatch(/<td class="[^"]*score[^"]*"><\/td>/);
  });

  it.each([
    { slots: [8, 8, 8], rowsByPage: [24] },
    { slots: [25, 1], rowsByPage: [26] },
    { slots: [25, 3], rowsByPage: [25, 3] },
    { slots: [27], rowsByPage: [25, 2] },
  ])('paginates slot sizes $slots as $rowsByPage match rows', ({ slots, rowsByPage }) => {
    const [base] = buildMatchViews({
      stages: [stage], matches: [match('print', 'gde:g1:wb:r1:m1', 1)], teamNames: new Map(),
      eventDate: '2026-08-01', conflictRefs: new Set(),
    });
    const views = slots.flatMap((count, slot) => Array.from({ length: count }, (_, row) => ({
      ...base, id: `slot-${slot}-match-${row}`, minute: 540 + 30 * slot, label: '預賽', exactTime: true,
    })));
    const html = renderToStaticMarkup(createElement(PrintScheduleSheet, {
      eventName: '賽事', dayTitle: '8/1（六）', detail: '全部組別', views,
    }));
    const printedIds = html.split(/<section[^>]*data-print-page=""/).slice(1).map(page =>
      [...page.matchAll(/data-print-match-id="([^"]+)"/g)].map(([, id]) => id));
    expect(printedIds.map(ids => ids.length)).toEqual(rowsByPage);
    expect(printedIds.flat()).toEqual(views.map(view => view.id));
  });

  it('describes winners, losers, and placement fixtures from their match keys', () => {
    const views = buildMatchViews({
      stages: [stage],
      matches: [
        match('upper', 'gde:g1:wb:r1:m1', 1),
        match('lower', 'gde:g1:lb:r2:m1', 2),
        match('placement', 'gde:g1:pl:p3-4', 1),
      ],
      teamNames: new Map(),
      eventDate: '2026-08-01',
      conflictRefs: new Set(),
    });

    const labels = [
      'A 組 勝部第 1 輪第 1 場',
      'A 組 敗部第 2 輪第 1 場',
      'A 組 3–4名賽',
    ];
    expect(views.map((view) => view.label)).toEqual(labels);
    expect(views.map((view) => view.fullLabel)).toEqual(
      labels.map((label) => `${stage.name} · ${label}`),
    );
  });

  it('keeps the existing grouped round label for round-robin stages', () => {
    const roundRobinStage: StageRecord = {
      ...stage,
      id: 'round-robin-stage',
      format: 'round_robin',
      config: { ...defaultStageConfig('round_robin'), groupCount: 2 },
    };
    const roundRobinMatch = {
      ...match('round-robin', 'rr:g1:r1:m1', 1),
      stageId: roundRobinStage.id,
    };
    const views = buildMatchViews({
      stages: [roundRobinStage],
      matches: [roundRobinMatch],
      teamNames: new Map(),
      eventDate: '2026-08-01',
      conflictRefs: new Set(),
    });

    expect(views[0]?.label).toBe('A 組 · 第 1 輪');
  });

  it.each([
    {
      format: 'swiss',
      matchKey: 'swiss:r1:m2',
      groupNo: null,
      label: '第 1 輪 第 2 場',
    },
    {
      format: 'single_elim',
      matchKey: 'se:r1:m2',
      groupNo: null,
      label: '第 1 輪 第 2 場',
    },
    {
      format: 'double_elim',
      matchKey: 'de:wb:r1:m2',
      groupNo: null,
      label: '勝部 · 第 1 輪 第 2 場',
    },
  ] as const)('keeps the existing $format label', (fixture) => {
    const legacyStage: StageRecord = {
      ...stage,
      id: `legacy-${fixture.format}-stage`,
      format: fixture.format,
      config: defaultStageConfig(fixture.format),
    };
    const legacyMatch = {
      ...match(`legacy-${fixture.format}`, fixture.matchKey, 1),
      stageId: legacyStage.id,
      groupNo: fixture.groupNo,
    };
    const views = buildMatchViews({
      stages: [legacyStage],
      matches: [legacyMatch],
      teamNames: new Map(),
      eventDate: '2026-08-01',
      conflictRefs: new Set(),
    });

    expect(views[0]?.label).toBe(fixture.label);
  });
});

// P1 tests share the actual raw rows across the rule and both server builders.
const timingCases: {
  name: string;
  patch?: Partial<MatchRecord>;
  now?: string | null;
  timing: StartTiming;
  actualClock?: string | null;
  availability?: 'ready' | 'waiting' | 'bye' | 'void';
  voided?: boolean;
}[] = [
  { name: 'early at -3:00', patch: { status: 'playing', actualStartedAt: '2026-10-03T09:57:00+08:00' }, timing: 'early', actualClock: '09:57' },
  { name: 'no early at -2:59', patch: { status: 'playing', actualStartedAt: '2026-10-03T09:57:01+08:00' }, timing: null, actualClock: '09:57' },
  { name: 'late at +5:00', patch: { status: 'done', actualStartedAt: '2026-10-03T10:05:00+08:00' }, timing: 'late', actualClock: '10:05' },
  { name: 'no late at +4:59', patch: { status: 'done', actualStartedAt: '2026-10-03T10:04:59+08:00' }, timing: null, actualClock: '10:04' },
  { name: 'ready overdue on same Taipei day', timing: 'overdue' },
  { name: 'ready overdue near Taipei midnight', patch: { scheduledAt: '2026-10-03T23:58:00+08:00' }, now: '2026-10-03T23:59:00+08:00', timing: 'overdue' },
  { name: 'ready overdue across Taipei midnight', patch: { scheduledAt: '2026-10-03T23:58:00+08:00' }, now: '2026-10-04T00:01:00+08:00', timing: null },
  { name: 'waiting after scheduled start', patch: { teamBId: null }, timing: null, availability: 'waiting' },
  { name: 'bye', patch: { teamBId: null, courtNo: null, scheduledAt: null }, timing: null, availability: 'bye' },
  { name: 'void reset even with both raw teams present', voided: true, timing: null, availability: 'void' },
  { name: 'estimated start still has actual clock', patch: { status: 'playing', exactTime: false, actualStartedAt: '2026-10-03T10:05:00+08:00' }, timing: null, actualClock: '10:05' },
  { name: 'no scheduled time', patch: { scheduledAt: null }, timing: null },
  { name: 'started without actual start', patch: { status: 'playing' }, timing: null },
  { name: 'done without actual start', patch: { status: 'done', actualStartedAt: null }, timing: null },
  { name: 'pending ignores stale actual clock', patch: { actualStartedAt: '2026-10-03T09:57:00+08:00' }, timing: 'overdue' },
  { name: 'null request clock', now: null, timing: null },
  { name: 'early across midnight', patch: { status: 'playing', scheduledAt: '2026-10-04T00:01:00+08:00', actualStartedAt: '2026-10-03T23:58:00+08:00' }, timing: 'early', actualClock: '23:58' },
  { name: 'late across midnight', patch: { status: 'done', scheduledAt: '2026-10-03T23:58:00+08:00', actualStartedAt: '2026-10-04T00:03:00+08:00' }, timing: 'late', actualClock: '00:03' },
];
const timingFormats = [
  { format: 'single_elim', key: 'se:r1:m1' },
  { format: 'double_elim', key: 'de:wb:r1:m1' },
  { format: 'group_double_elim', key: 'gde:g1:wb:r1:m1' },
  { format: 'swiss', key: 'swiss:r1:m1' },
  { format: 'round_robin', key: 'rr:g1:r1:m1' },
] as const;

function bracketTiming(section: StageSection, key: string) {
  switch (section.kind) {
    case 'elimination': return section.nodes.find((node) => node.key === key);
    case 'group_double_elim': return section.groups[0].nodes.find((node) => node.key === key);
    case 'swiss': return section.rounds[0].pairings[0];
    case 'round_robin': return section.tables[0].cells.get('team-a-timing')?.get('team-b-timing');
    case 'empty': throw new Error('expected a drawn stage');
  }
}

const timingMatrix = ['Asia/Taipei', 'UTC'].flatMap((timezone) => timingCases.flatMap((fixture) =>
  timingFormats
    // A cross table has no cell when one entrant is absent. Other formats
    // expose that row, and only double elimination has a void reset final.
    .filter(({ format }) => fixture.voided ? format === 'double_elim'
      : format !== 'round_robin' || !['waiting', 'bye'].includes(fixture.availability ?? 'ready'))
    .map((format) => ({ ...format, ...fixture, timezone })),
));

describe('P1 start timing consistency', () => {
  it.each(timingMatrix)('$timezone / $format / $name', (fixture) => {
    vi.stubEnv('TZ', fixture.timezone);
    try {
      const source: StageRecord = { ...stage, format: fixture.format, config: defaultStageConfig(fixture.format) };
      const target: MatchRecord = {
        ...match('timing', fixture.voided ? 'de:gf:2' : fixture.key, 1),
        scheduledAt: '2026-10-03T10:00:00+08:00',
        groupNo: fixture.format === 'round_robin' || fixture.format === 'group_double_elim' ? 1 : null,
        ...fixture.patch,
      };
      const rows = fixture.voided ? [
        { ...target, id: 'decider', matchKey: 'de:gf:1', status: 'done' as const, scoreA: 13, scoreB: 5 }, target,
      ] : [target];
      const now = fixture.now === null ? null : new Date(fixture.now ?? '2026-10-03T10:00:01+08:00');
      const teamNames = new Map([['team-a-timing', '甲隊'], ['team-b-timing', '乙隊']]);
      const voided = new Set(planPropagation([source], rows).voided);
      const schedule = buildMatchViews({ stages: [source], matches: rows, teamNames,
        eventDate: '2026-10-03', conflictRefs: new Set(), voided }, now).find((view) => view.id === target.id)!;
      const section = buildStageSections({ stages: [source], matches: rows, teamNames,
        teamOrder: [...teamNames.keys()] }, now)[0];
      const bracket = bracketTiming(section, target.matchKey);
      const direct = startTiming({ status: target.status, scheduledAt: target.scheduledAt,
        exactTime: target.exactTime, actualStartedAt: target.actualStartedAt ?? null,
        startable: (fixture.availability ?? 'ready') === 'ready', now });

      expect(schedule.availability.kind).toBe(fixture.availability ?? 'ready');
      expect(direct).toBe(fixture.timing);
      expect(schedule.timing).toBe(direct);
      expect(bracket).toBeDefined();
      expect(bracket?.timing).toBe(direct);
      const window = overdueWindow({ status: target.status, scheduledAt: target.scheduledAt,
        exactTime: target.exactTime, actualStartedAt: target.actualStartedAt ?? null,
        startable: schedule.availability.kind === 'ready', now });
      expect(schedule.overdueWindow).toEqual(window);
      expect(bracket?.overdueWindow).toEqual(window);
      expect(inOverdueWindow(schedule.overdueWindow, now?.getTime() ?? NaN)).toBe(direct === 'overdue');
      expect(inOverdueWindow(bracket!.overdueWindow ?? null, now?.getTime() ?? NaN)).toBe(direct === 'overdue');
      expect(schedule.actualClock).toBe(fixture.actualClock ?? null);
      expect(bracket?.actualClock).toBe(schedule.actualClock);
      if (fixture.voided) expect(voided.has(schedule.ref)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['2026-10-03T02:00:01Z', '2026-10-03T02:00:01.000Z'],
    ['invalid readAt', null],
    ['', null],
  ])('public page uses readAt %s as the request clock', async (readAt, expected) => {
    publicRead.mockResolvedValue({ tournament: { publicSlug: 'test' }, readAt });
    const { default: PublicBoardPage } = await import('@/app/p/[slug]/page');
    const result = await PublicBoardPage({ params: Promise.resolve({ slug: 'test' }), searchParams: Promise.resolve({}) });
    const renderedBoard = result.props.children;
    expect(renderedBoard.props.viewer).toBe(true);
    expect(renderedBoard.props.now?.toISOString() ?? null).toBe(expected);
    if (expected === null) {
      const [view] = buildMatchViews({ stages: [stage], matches: [match('invalid-clock', 'gde:g1:wb:r1:m1', 1)],
        teamNames: new Map(), eventDate: '2026-08-01', conflictRefs: new Set() }, renderedBoard.props.now);
      expect(view.timing).toBeNull();
    }
  });
});

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : path.endsWith('.tsx') ? [path] : [];
  });
}

// Exact-file exceptions preserve existing timestamp formatting and printing.
// Counts still prohibit adding any other current-clock read to these files.
const timingSourceAllowlist: Record<string, { reason: string; currentClock: number; dates?: boolean; timingImport?: 'type' | 'runtime' }> = {
  'src/app/(app)/t/[id]/schedule/model.ts': { reason: 'server builder computes labels from injected now', currentClock: 0, timingImport: 'runtime' },
  'src/app/(app)/t/[id]/bracket/model.ts': { reason: 'server builder computes labels from injected now', currentClock: 0, timingImport: 'runtime' },
  'src/app/(app)/t/[id]/public/page.tsx': { reason: 'preview server page captures one renderedAt for models and readAt', currentClock: 1, dates: true },
  'src/app/p/[slug]/page.tsx': { reason: 'server page parses snapshot readAt, never reads current clock', currentClock: 0, dates: true },
  'src/app/p/[slug]/PublicBoard.tsx': { reason: 'existing event-day offset conversion, no current-clock read', currentClock: 0, dates: true },
  'src/app/p/[slug]/PublicNowNext.tsx': { reason: 'existing event-day offset conversion, no current-clock read', currentClock: 0, dates: true },
  'src/app/p/[slug]/LiveStatus.tsx': { reason: 'existing readAt formatting, no current-clock read', currentClock: 0, dates: true },
  'src/components/StartTimingBadge.tsx': { reason: 'P4 badge checks the server-provided interval using the shared clock snapshot', currentClock: 0, timingImport: 'runtime' },
  'src/components/StartTimingClockProvider.tsx': { reason: 'P4 provider parses renderedAt for hydration without reading the current clock', currentClock: 0, dates: true },
  'src/lib/ui/server-clock.ts': { reason: 'P4 monotonic clock accepts interval types without computing timing rules', currentClock: 0, timingImport: 'type' },
  'src/components/BracketTree.tsx': { reason: 'P1 type declaration only; erased at runtime', currentClock: 0, timingImport: 'type' },
};
const timingSourceFiles = [...new Set([
  ...sourceFiles('src/app/p/[slug]'),
  ...sourceFiles('src/app/(app)/t/[id]/schedule'),
  ...sourceFiles('src/app/(app)/t/[id]/bracket'),
  'src/app/(app)/t/[id]/d/[divisionId]/bracket/page.tsx',
  'src/lib/print/PrintDocument.tsx',
  ...['BracketTree', 'ScheduleGrid', 'MatchCard', 'ScheduleTimeline'].map((name) => `src/components/${name}.tsx`),
  ...Object.keys(timingSourceAllowlist),
])];

describe('P1 timing stays in server builders', () => {
  it.each(timingSourceFiles)('%s has only explicitly allowed timing/clock uses', (path) => {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const allowance = timingSourceAllowlist[path];
    if (allowance) expect(allowance.reason.length).toBeGreaterThan(0);
    let currentClock = 0;
    let timingImports = 0;
    const client = source.statements.some((statement) => ts.isExpressionStatement(statement)
      && ts.isStringLiteral(statement.expression) && statement.expression.text === 'use client');
    const inspect = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        if (node.moduleSpecifier.text.endsWith('/start-timing')) {
          timingImports++;
          expect(allowance?.timingImport, path).toBeDefined();
          if (allowance?.timingImport === 'type') expect(node.importClause?.isTypeOnly, path).toBe(true);
        }
        if (client && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
          expect(node.importClause.namedBindings.elements.some((item) =>
            ['buildMatchViews', 'buildStageSections'].includes(item.propertyName?.text ?? item.name.text)), path).toBe(false);
        }
      }
      if (ts.isNewExpression(node) && node.expression.getText(source) === 'Date') {
        expect(allowance?.dates, path).toBe(true);
        if ((node.arguments?.length ?? 0) === 0) currentClock++;
      }
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'Date.now') {
        expect.fail(`${path} reads Date.now()`);
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
    expect(currentClock, path).toBe(allowance?.currentClock ?? 0);
    expect(timingImports, path).toBe(allowance?.timingImport ? 1 : 0);
  });
});


function organizerTimingView(patch: Partial<MatchRecord> = {}): MatchView {
  return buildMatchViews({
    stages: [stage], matches: [{ ...match('display-timing', 'gde:g1:wb:r1:m1', 1),
      scheduledAt: '2026-10-03T10:00:00+08:00', matchNo: 21, ...patch }],
    teamNames: new Map(), eventDate: '2026-10-03', conflictRefs: new Set(),
  }, new Date('2026-10-03T10:00:01+08:00'))[0];
}

const organizerTimingDisplays = [
  { name: 'timeline', render: (view: MatchView) => createElement(ScheduleTimeline, { views: [view] }) },
  { name: 'unnumbered card', render: (view: MatchView) => createElement(ScheduleMatchCard, {
    view: { ...view, matchNo: null }, views: [view],
  }) },
];
const organizerTimingLabels = [
  { timing: 'early', label: '提早開賽', icon: 'fast-forward', status: 'playing', actualClock: '09:57' },
  { timing: 'late', label: '延遲開賽', icon: 'clock-alert', status: 'done', actualClock: '10:05' },
  { timing: 'overdue', label: '已過預定時間', icon: 'alarm-clock', status: 'pending', actualClock: null },
] as const;

describe('P2 organizer timing displays and print boundary', () => {
  it.each(organizerTimingDisplays.flatMap((display) => organizerTimingLabels.map((label) => ({ ...display, ...label }))))(
    '$name renders $timing with its icon and print marker', ({ render, timing, label, icon, status, actualClock }) => {
      const view = organizerTimingView({ status, conditional: true,
        actualStartedAt: actualClock ? `2026-10-03T${actualClock}:00+08:00` : null });
      expect(view.timing).toBe(timing);
      const html = renderToStaticMarkup(render(view));
      expect(html).toContain(label);
      expect(html).toContain(`lucide-${icon}`);
      expect(html).toMatch(new RegExp(`<span data-start-timing="true">(?:(?!</span>)[\\s\\S])*${label}`));
      expect(html.indexOf(status === 'pending' ? '待賽' : status === 'done' ? '完成' : '進行中')).toBeLessThan(html.indexOf(label));
      expect(html.indexOf(label)).toBeLessThan(html.indexOf('條件場次'));
      expect(html).toContain('10:00');
      if (actualClock) {
        expect(html).toContain(`實際 ${actualClock}`);
        expect(html).toContain('lucide-play');
        expect(html).toMatch(new RegExp(`<span data-start-timing="true"[^>]*>(?:(?!</span>)[\\s\\S])*實際 ${actualClock}`));
        expect(html.indexOf('10:00')).toBeLessThan(html.indexOf(`實際 ${actualClock}`));
      } else {
        expect(html).not.toContain('實際');
        expect(html).not.toContain('lucide-play');
      }
    },
  );

  it.each(organizerTimingDisplays)('$name keeps actual time for estimated starts without a timing badge', ({ render }) => {
    const view = organizerTimingView({ status: 'playing', exactTime: false,
      actualStartedAt: '2026-10-03T10:05:00+08:00' });
    expect(view.timing).toBeNull();
    const html = renderToStaticMarkup(render(view));
    expect(html).toContain('約 10:00');
    expect(html).toContain('實際 10:05');
    expect(html).toContain('lucide-play');
    expect(html).toContain('估算時間');
    organizerTimingLabels.forEach(({ label }) => expect(html).not.toContain(label));
  });

  it.each(organizerTimingDisplays)('$name omits actual time when no start is recorded', ({ render }) => {
    const view = organizerTimingView({ status: 'done', actualStartedAt: null });
    const html = renderToStaticMarkup(render(view));
    expect(html).toContain('10:00');
    expect(html).not.toContain('實際');
    expect(html).not.toContain('lucide-play');
    expect(html).not.toContain('data-start-timing=');
  });

  it('orders shared card and organizer badges before conditional and estimate badges', () => {
    const view = { ...organizerTimingView(), timing: 'late' as const, exactTime: false, conditional: true };
    const html = renderToStaticMarkup(createElement(ScheduleMatchBadges, { view }));
    const cardHtml = renderToStaticMarkup(createElement(MatchCard, {
      no: 21, status: 'live', timing: 'late', badges: ['est', 'cond'],
      teams: [{ name: '甲隊' }, { name: '乙隊' }],
    }));
    [html, cardHtml].forEach((markup) => {
      expect(markup.indexOf('延遲開賽')).toBeLessThan(markup.indexOf('條件場次'));
      expect(markup.indexOf('條件場次')).toBeLessThan(markup.indexOf('估算時間'));
    });
  });

  it('keeps grid actual time in the title and marks only the timing badge for print', () => {
    const view = organizerTimingView({ status: 'playing', actualStartedAt: '2026-10-03T09:57:00+08:00' });
    const html = renderToStaticMarkup(createElement(ScheduleGrid, { courts: [1], rows: [{
      minute: 600, label: '10:00', cells: [[view]],
    }] }));
    expect(html).toContain('title="實際 09:57"');
    expect(html).not.toContain('>實際');
    expect(html).not.toContain('lucide-play');
    expect(html).toContain('提早開賽');
    expect(html).toMatch(/<span data-start-timing="true">(?:(?!<\/span>)[\s\S])*提早開賽/);
    const noActualHtml = renderToStaticMarkup(createElement(ScheduleGrid, { courts: [1], rows: [{
      minute: 600, label: '10:00', cells: [[{ ...view, actualClock: null, timing: null }]],
    }] }));
    expect(noActualHtml).not.toContain('實際');
    expect(noActualHtml).not.toContain('data-start-timing=');
  });

  it('marks the workspace containing every organizer view while leaving public views outside', () => {
    const view = organizerTimingView({ status: 'playing', actualStartedAt: '2026-10-03T09:57:00+08:00' });
    const organizerHtml = renderToStaticMarkup(createElement(OrganizerDeviceGate, null,
      ...organizerTimingDisplays.map(({ render }) => render(view))));
    expect(organizerHtml).toMatch(/<div[^>]*data-organizer-workspace="true">/);
    expect(organizerHtml.indexOf('data-organizer-workspace')).toBeLessThan(organizerHtml.indexOf('data-start-timing'));
    expect(organizerHtml).toContain('實際 09:57');
    const publicHtml = renderToStaticMarkup(createElement(PublicSchedule, {
      stages: [stage], matches: [], teams: [], divisions: [], selectedDivisionId: null,
      selectedDayDate: '2026-10-03', courtCount: 1, eventDate: '2026-10-03',
    }));
    expect(publicHtml).not.toContain('data-organizer-workspace');
  });

  it('scopes print hiding and SVG scheduled metadata restoration to organizer workspaces', () => {
    const css = readFileSync('src/app/globals.css', 'utf8');
    const print = css.slice(css.lastIndexOf('@media print'));
    expect(css).toMatch(/\[data-start-timing-scheduled="hidden"\]\s*\{\s*display:\s*none;/);
    expect(print).toMatch(/\[data-organizer-workspace\]\s+\[data-start-timing\]\s*\{\s*display:\s*none\s*!important;/);
    expect(print).toMatch(/\[data-organizer-workspace\]\s+\[data-start-timing-scheduled\]\s*\{\s*display:\s*inline\s*!important;/);
    expect(print).not.toMatch(/(?:^|\})\s*\[data-start-timing\]\s*\{/);
    expect(print).not.toMatch(/(?:^|\})\s*\[data-start-timing-scheduled\]\s*\{/);
  });
});


it('passes actual start time from schedule rows to the score card and remount key', () => {
  const actualStartedAt = '2026-08-01T02:01:00.000Z';
  const views = (started: string | null) => buildMatchViews({
    stages: [stage], matches: [{ ...match('started', 'gde:g1:wb:r1:m1', 1), actualStartedAt: started }],
    teamNames: new Map(), eventDate: '2026-08-01', divisions: [], conflictRefs: new Set(), voided: new Set(),
  });
  const before = scheduleScoreCardProps(views(null)[0], 'tournament-1', 4)!;
  const after = scheduleScoreCardProps(views(actualStartedAt)[0], 'tournament-1', 4)!;
  expect(before.actualStartedAt).toBeNull();
  expect(after.actualStartedAt).toBe(actualStartedAt);
  expect(scheduleScoreCardKey(after)).not.toBe(scheduleScoreCardKey(before));
  const unpaired = views(null)[0];
  unpaired.scoreEntry.teamBId = null;
  expect(scheduleScoreCardProps(unpaired, 'tournament-1', 4)).toBeNull();
});
