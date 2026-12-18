/* eslint-disable no-restricted-syntax -- Assertions verify approved pixel breakpoints and measured CSS values. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { glyphs } from '@/ds/icons/glyphs';
import { PublicNowNext } from '@/app/p/[slug]/PublicNowNext';
import { CompactFixture } from '@/app/p/[slug]/CompactFixture';
import { PublicBoard } from '@/app/p/[slug]/PublicBoard';
import type { MatchView } from '@/app/(app)/t/[id]/schedule/model';
import { PublicSchedule } from '@/app/p/[slug]/PublicSchedule';
import { PublicBracket } from '@/app/p/[slug]/PublicBracket';
import { GroupDoubleElimView } from '@/app/(app)/t/[id]/bracket/GroupDoubleElimView';
import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { starfieldFixture } from '@/app/style-check/print/_fixtures/sample-event';
import { TeamFinder, type FinderFixture } from '@/app/p/[slug]/TeamFinder';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';

const finderState = vi.hoisted(() => ({ selected: false }));
// Follows are trusted and stored in `BoardFollows` (tested in follows.test.ts); here only what the board draws for them.
vi.mock('@/app/p/[slug]/BoardFollows', () => ({
  BoardFollowsProvider: ({ children }: { children?: unknown }) => children,
  useBoardFollows: () => ({ followedIds: finderState.selected ? ['team-a'] : [], follow: () => {}, unfollow: () => {}, notice: null }),
}));
vi.mock('@/app/p/[slug]/LiveStatus', () => ({ LiveStatus: () => null }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null, useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { finderState.selected = false; });
import { BoardTabs } from '@/app/p/[slug]/BoardTabs';
import type { EventSchedule } from '@/lib/divisions/types';
import { parsePublicBoardSelection } from './board';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const schedule: EventSchedule = {
  days: [
    { id: 'day-1', date: '2026-09-24', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] },
    { id: 'day-2', date: '2026-09-25', dayOrder: 2, startMinute: 540, endMinute: 1080, breaks: [] },
  ],
  courts: [],
  divisions: [
    { id: 'division-a', divisionOrder: 1, name: '公開組', courtNos: [], dayIndexes: [], dayWindows: [] },
    { id: 'division-b', divisionOrder: 2, name: '進階組', courtNos: [], dayIndexes: [], dayWindows: [] },
  ],
};

function markup(query: { view?: string; d?: string; day?: string }) {
  return renderToStaticMarkup(createElement(BoardTabs, {
    basePath: '/p/sample-slug',
    viewer: true,
    schedule,
    selection: parsePublicBoardSelection(query, schedule),
    nowPanel: '找我的隊',
    schedulePanel: '時間軸',
    bracketPanel: '交叉表',
    standingsPanel: '積分榜',
    infoPanel: '賽事資訊面板',
  }));
}

function tabBar(html: string): string {
  return html.match(/<nav[^>]*aria-label="公開賽況分頁"[^>]*>(.*?)<\/nav>/)?.[1] ?? '';
}

const boardCss = readFileSync(
  fileURLToPath(new URL('../../app/p/[slug]/board.module.css', import.meta.url)),
  'utf8',
);

/** The body of the first `selector { … }` block at the top level of `css`, or inside `@media query`. */
function cssRule(css: string, selector: string, media?: string): string {
  const scope = media === undefined
    ? css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
    : css.match(new RegExp(`@media ${media.replace(/[()]/g, '\\$&')} \\{((?:[^{}]*\\{[^{}]*\\})*[^{}]*)\\}`))?.[1] ?? '';
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return scope.match(new RegExp(`(?:^|\\n)\\s*${escaped} \\{([^}]*)\\}`))?.[1] ?? '';
}

describe('public five-view navigation', () => {
  it('shows the five tabs in order and starts on now', () => {
    const html = markup({});
    const nav = tabBar(html);
    expect(nav.match(/role="tab"/g)).toHaveLength(5);
    expect([...nav.matchAll(/id="public-tab-([a-z]+)"/g)].map((match) => match[1])).toEqual([
      'now', 'schedule', 'bracket', 'standings', 'info',
    ]);
    expect(nav.replace(/<[^>]+>/g, '')).toBe('現在賽程賽程圖排名資訊');
    expect(html).toContain('找我的隊');
    expect(html.match(/role="tabpanel"/g)).toHaveLength(5);
  });

  it.each([
    ['now', {}, '找我的隊'],
    ['schedule', { view: 'schedule' }, '時間軸'],
    ['bracket', { view: 'bracket' }, '交叉表'],
    ['standings', { view: 'standings' }, '積分榜'],
    ['info', { view: 'info' }, '賽事資訊面板'],
  ] as const)('marks only the %s tab current and renders only its panel', (view, query, panel) => {
    const html = markup(query);
    const nav = tabBar(html);
    expect(nav.match(/aria-current="page"/g)).toHaveLength(1);
    expect(nav.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(nav).toMatch(new RegExp(`<a[^>]*id="public-tab-${view}"[^>]*aria-selected="true"[^>]*aria-current="page"`));
    expect(html).toContain(panel);
    for (const other of ['找我的隊', '時間軸', '交叉表', '積分榜', '賽事資訊面板'].filter((text) => text !== panel)) {
      expect(html).not.toContain(other);
    }
  });

  it('opens old ?view=results links on the standings tab', () => {
    const html = markup({ view: 'results', d: '2' });
    expect(html).toMatch(/<a[^>]*id="public-tab-standings"[^>]*aria-current="page"/);
    expect(html).toContain('積分榜');
    expect(html).not.toContain('view=results');
    expect(tabBar(html)).not.toContain('結果');
  });

  it('keeps legacy bracket links as the bracket view', () => {
    const html = markup({ view: 'bracket' });
    expect(html).toContain('交叉表');
    expect(html).toContain('id="public-tab-bracket" role="tab" aria-selected="true"');
    expect(html).toContain('href="/p/sample-slug?view=bracket&amp;d=1"');
  });

  it('preserves a trusted division and day when moving between tabs', () => {
    const scheduleHtml = markup({ view: 'schedule', d: '2', day: '2' });
    expect(scheduleHtml).toContain('href="/p/sample-slug?d=2&amp;day=2"');

    const nowHtml = markup({ d: '2', day: '2' });
    expect(nowHtml).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/p\/sample-slug\?d=2&amp;day=2"/);
    expect(nowHtml).toContain('href="/p/sample-slug?view=standings&amp;d=2&amp;day=2"');
    expect(nowHtml).toContain('href="/p/sample-slug?view=info&amp;d=2&amp;day=2"');
  });

  it('keeps the tab bar out of print', () => {
    expect(markup({})).toMatch(/<nav class="no-print [^"]*"[^>]*aria-label="公開賽況分頁"/);
    expect(cssRule(boardCss, '.tabBar', 'print')).toContain('display: none !important');
  });

  it('keeps viewer tabs fixed at the content bottom, with measured clearance and safe area', () => {
    const viewer = cssRule(boardCss, '.viewerBoard .tabBar');
    expect(viewer).toContain('position: fixed');
    expect(viewer).toContain('bottom: 0');
    expect(viewer).toContain('env(safe-area-inset-bottom, 0px)');
    expect(cssRule(boardCss, '.viewerBoard .tabList')).toContain('repeat(5, minmax(0, 1fr))');
    expect(cssRule(boardCss, '.viewerBoard.viewerBoard')).toContain('padding-inline: 0');
    expect(boardCss).toContain('--tab-bar-space: var(--viewer-tab-height');
    const wide = cssRule(boardCss, '.viewerBoard .tabBar', '(min-width: 768px)');
    expect(wide).not.toMatch(/--viewer-sidebar|--viewer-gap/);
    expect(wide).toContain('var(--viewer-edge)');
    expect(boardCss).toContain(".viewerBoard[data-viewer-keyboard='open'] { --tab-bar-space: 0px; }");
    expect(cssRule(boardCss, '.viewerBoard .tabBar[hidden]')).toContain('display: none');
  });
});


const timingStage: StageRecord = {
  id: 'timing-stage', divisionId: 'division-a', stageOrder: 1, name: '決賽', format: 'single_elim',
  config: { format: 'single_elim', pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 }, advanceCount: null },
  status: 'active',
};
const timingTeams: TeamRecord[] = [
  { id: 'team-a', divisionId: 'division-a', name: '甲隊', org: null, seed: 1, teamNo: 1, ...EMPTY_TEAM_STAFF },
  { id: 'team-b', divisionId: 'division-a', name: '乙隊', org: null, seed: 2, teamNo: 2, ...EMPTY_TEAM_STAFF },
];
function timingMatch(overrides: Partial<MatchRecord> = {}): MatchRecord {
  return {
    id: 'timing-match', stageId: timingStage.id, matchKey: 'se:r1:m1', roundNo: 1, groupNo: null,
    teamAId: 'team-a', teamBId: 'team-b', scoreA: null, scoreB: null, matchNo: 1, courtNo: 1,
    scheduledAt: '2026-09-24T09:00:00+08:00', exactTime: true, conditional: false, status: 'playing',
    ...overrides,
  };
}
function scheduleTimingMarkup(match: MatchRecord) {
  return renderToStaticMarkup(createElement(PublicSchedule, {
    now: new Date('2026-09-24T09:10:00+08:00'), stages: [timingStage], matches: [match], teams: timingTeams,
    divisions: [], selectedDivisionId: null, selectedDayDate: null, courtCount: 1, eventDate: '2026-09-24',
  }));
}
function bracketTimingMarkup(match: MatchRecord, format: 'single_elim' | 'double_elim' | 'round_robin' = 'single_elim') {
  const stage = { ...timingStage, format, config: { ...timingStage.config, format } };
  return renderToStaticMarkup(createElement(PublicBracket, {
    now: new Date('2026-09-24T09:10:00+08:00'), basePath: '/p/sample-slug', stages: [stage], matches: [match], teams: timingTeams, entries: [],
  }));
}
const timingCases = [
  ['early', '提早開賽', 'fast-forward', { actualStartedAt: '2026-09-24T08:57:00+08:00' }, '08:57'],
  ['late', '延遲開賽', 'clock-alert', { actualStartedAt: '2026-09-24T09:05:00+08:00' }, '09:05'],
  ['overdue', '已過預定時間', 'alarm-clock', { status: 'pending' as const }, null],
] as const;
/** The 依階段查看 table: the grid now comes first, so find the stage table by its caption. */
function stageTable(html: string): string {
  return html.match(/<table[^>]*><caption[^>]*>[^<]*輪賽程<\/caption>[\s\S]*?<\/table>/)?.[0] ?? '';
}
function gridTable(html: string): string {
  return html.split('class="data-table schedule-grid')[1]?.split('</table>')[0] ?? '';
}

it('uses named courts in the public bracket and retains the existing organizer group-bracket text', () => {
  const { teams, stages, matches, entries } = starfieldFixture();
  const stage = stages.find(({ format }) => format === 'group_double_elim')!;
  const groupMatches = matches.filter(({ stageId }) => stageId === stage.id);
  const [section] = buildStageSections({
    stages: [stage], matches: groupMatches, teamNames: new Map(teams.map(({ id, name }) => [id, name])),
    teamOrder: teams.map(({ id }) => id),
  });
  if (section.kind !== 'group_double_elim') throw new Error('Expected a grouped elimination fixture');

  const organizer = renderToStaticMarkup(createElement(GroupDoubleElimView, {
    stageId: stage.id, stageName: stage.name, groups: section.groups, matches: groupMatches,
  }));
  expect(organizer).toMatch(/ · 場地 1 · \d\d:\d\d/);
  expect(organizer).not.toContain('中央球場');

  const viewer = renderToStaticMarkup(createElement(PublicBracket, {
    stages: [stage], matches: groupMatches, teams, entries, basePath: '/p/starfield',
    courtNames: new Map([[1, '中央球場']]), viewer: true,
  }));
  expect(viewer).toMatch(/ · 中央球場 · \d\d:\d\d/);
  expect(viewer).toMatch(/ · 場地 2 · \d\d:\d\d/);
  expect(viewer).not.toMatch(/ · 場地 1 · \d\d:\d\d/);
});

it('uses the named court in the stage schedule and preserves its unassigned mark', () => {
  const html = renderToStaticMarkup(createElement(PublicSchedule, {
    stages: [timingStage], matches: [timingMatch(), timingMatch({ id: 'second', matchKey: 'se:r2:m1', matchNo: 2, courtNo: null })],
    teams: timingTeams, divisions: [], selectedDivisionId: null, selectedDayDate: null, eventDate: '2026-09-24',
    courtCount: 1, courtNames: new Map([[1, '中央球場']]),
  }));
  expect(stageTable(html)).toMatch(/中央球場/);
  expect(html).toMatch(/class="tnum [^"]*court[^"]*">—<\/span>/);
});
function expectTimingBadge(html: string, label: string, icon: string) {
  expect(html).toMatch(new RegExp(`<span data-start-timing="true">.*?lucide-${icon}.*?${label}`));
}
function expectActual(html: string, clock: string | null) {
  if (clock === null) {
    expect(html).not.toContain('實際');
  } else {
    expect(html).toMatch(new RegExp(`<span data-start-timing="true"[^>]*><svg[^>]*width="12"[^>]*lucide-play.*?實際 ${clock}`));
  }
}

describe('public schedule start timing markup', () => {
  it.each(timingCases)('shows %s in timeline, table and grid', (_timing, label, icon, overrides, clock) => {
    const html = scheduleTimingMarkup(timingMatch(overrides));
    const timeline = html.split('aria-label="賽程時間軸"')[1]?.split('<h2 class="no-print')[0] ?? '';
    const table = stageTable(html);
    const grid = gridTable(html);
    for (const part of [timeline, table, grid]) expectTimingBadge(part, label, icon);
    expectActual(timeline, clock);
    expectActual(table, clock);
    expect(grid).not.toMatch(/>實際 /);
    if (clock !== null) expect(grid).toContain(`實際 ${clock}`);
    expect(table.indexOf('進行中') >= 0 ? table.indexOf('進行中') : table.indexOf('待賽')).toBeLessThan(table.indexOf(label));
  });

  it('keeps timing directly after status and before conditional labels', () => {
    const match = timingMatch({ actualStartedAt: '2026-09-24T09:05:00+08:00', conditional: true });
    const html = scheduleTimingMarkup(match);
    const table = stageTable(html);
    expect(table.indexOf('進行中')).toBeLessThan(table.indexOf('延遲開賽'));
    expect(table.indexOf('延遲開賽')).toBeLessThan(table.indexOf('若需要才打'));
    const mobile = bracketTimingMarkup(match).split('依輪次排列的對戰')[1] ?? '';
    expect(mobile.indexOf('進行中')).toBeLessThan(mobile.indexOf('延遲開賽'));
    expect(mobile.indexOf('延遲開賽')).toBeLessThan(mobile.indexOf('若需要才打'));
  });

  it('keeps actual time but omits badges for estimated matches', () => {
    const html = scheduleTimingMarkup(timingMatch({ exactTime: false, actualStartedAt: '2026-09-24T09:05:00+08:00' }));
    expect(html).toContain('約 09:00');
    expect(html).toContain('實際 09:05');
    for (const [, label] of timingCases) expect(html).not.toContain(label);
  });

  it('omits timing markup without actual or timing values', () => {
    const html = scheduleTimingMarkup(timingMatch({ actualStartedAt: null }));
    expect(html).not.toContain('data-start-timing');
    expect(html).not.toContain('實際');
  });
});

describe('public bracket mobile start timing markup', () => {
  it.each(['single_elim', 'double_elim'] as const)('shows badges and actual time in %s mobile cards', (format) => {
    for (const [, label, icon, overrides, clock] of timingCases) {
      const key = format === 'double_elim' ? 'de:wb:r1:m1' : 'se:r1:m1';
      const html = bracketTimingMarkup(timingMatch({ ...overrides, matchKey: key }), format);
      const mobile = html.split('依輪次排列的對戰')[1] ?? '';
      expectTimingBadge(mobile, label, icon);
      expectActual(mobile, clock);
      if (clock !== null) expect(mobile.indexOf('進行中')).toBeLessThan(mobile.indexOf(label));
    }
  });

  it('keeps actual time for an estimated mobile card and omits null values', () => {
    const estimated = bracketTimingMarkup(timingMatch({ exactTime: false, actualStartedAt: '2026-09-24T09:05:00+08:00' })).split('依輪次排列的對戰')[1] ?? '';
    expect(estimated).toContain('約 09:00');
    expectActual(estimated, '09:05');
    for (const [, label] of timingCases) expect(estimated).not.toContain(label);
    const empty = bracketTimingMarkup(timingMatch()).split('依輪次排列的對戰')[1] ?? '';
    expect(empty).not.toContain('data-start-timing');
  });

  it('omits timing and actual time from an estimated round robin mobile list', () => {
    const html = bracketTimingMarkup(timingMatch({ matchKey: 'rr:r1:m1', groupNo: 1, exactTime: false, actualStartedAt: '2026-09-24T09:05:00+08:00' }), 'round_robin');
    const mobile = html.split('crossTeamList')[1] ?? '';
    expect(mobile).not.toContain('data-start-timing');
    expect(mobile).not.toContain('實際');
  });

  it.each(timingCases)('adds only the %s badge in the round robin mobile list', (_timing, label, icon, overrides) => {
    const html = bracketTimingMarkup(timingMatch({ ...overrides, matchKey: 'rr:r1:m1', groupNo: 1 }), 'round_robin');
    const mobile = html.split('crossTeamList')[1] ?? '';
    expectTimingBadge(mobile, label, icon);
    expect(mobile).not.toContain('實際');
    expect(mobile).not.toContain('lucide-play');
  });
});

describe('TeamFinder start timing props', () => {
  function finderMarkup(overrides: Partial<FinderFixture>) {
    finderState.selected = true;
    return renderToStaticMarkup(createElement(TeamFinder, {
      teams: [{ id: 'team-a', name: '甲隊', org: null, division: '公開組' }],
      fixtures: [{ id: 'fixture', teamAId: 'team-a', teamBId: 'team-b', teamA: '甲隊', teamB: '乙隊', status: '進行中', statusKey: 'live',
        scoreA: null, scoreB: null, court: 1, time: '09:00', label: '場次 1', day: 1, walkover: false, timing: null, actualClock: null, ...overrides }],
    }));
  }
  it.each(timingCases)('renders the supplied %s props with markers', (timing, label, icon, _overrides, actualClock) => {
    const html = finderMarkup({ timing, actualClock });
    expectTimingBadge(html, label, icon);
    expectActual(html, actualClock);
    expect(html.indexOf('進行中')).toBeLessThan(html.indexOf(label));
  });
  it('shows estimated and actual times with no timing badge', () => {
    const html = finderMarkup({ time: '約 09:00', actualClock: '09:05' });
    expect(html).toContain('約 09:00');
    expectActual(html, '09:05');
    expect(html.match(/data-start-timing/g)).toHaveLength(1);
  });
  it('omits new markup for null values', () => {
    const html = finderMarkup({});
    expect(html).not.toContain('data-start-timing');
    expect(html).not.toContain('實際');
  });
});

function view(
  id: string,
  overrides: Partial<MatchView> = {},
): MatchView {
  return {
    id,
    ref: `stage-1:${id}`,
    stageId: 'stage-1',
    matchKey: id,
    stageName: '決賽',
    matchNo: 1,
    matchNoLabel: '場次 1',
    divisionOrder: 1,
    divisionName: '公開組',
    divisionLabel: '組別 1 · 公開組',
    roundNo: 1,
    label: '第 1 輪第 1 場',
    fullLabel: '場次 1 · 決賽 · 第 1 輪第 1 場',
    teamA: '甲隊',
    teamB: '乙隊',
    byeLine: '輪空，直接晉級',
    status: '未開始',
    statusTone: 'neutral',
    availability: { kind: 'ready' },
    scoreEntry: {
      teamAId: 'team-a',
      teamBId: 'team-b',
      mode: 'timed',
      pointsToWin: 13,
      endsLimit: 0,
      scoreA: null,
      scoreB: null,
      endScores: null,
      status: 'pending',
    },
    conditional: false,
    conflicted: false,
    walkover: false,
    reserved: false,
    court: 1,
    minute: 540,
    timeLabel: '09:00',
    actualClock: null,
    timing: null,
    overdueWindow: null,
    startTime: '09:00',
    exactTime: true,
    ...overrides,
  };
}



describe('PublicNowNext start timing markup', () => {
  it.each([
    ['early', '提早開賽', 'fast-forward'],
    ['late', '延遲開賽', 'clock-alert'],
    ['overdue', '已過預定時間', 'alarm-clock'],
  ] as const)('renders %s after the status with an icon and print marker', (timing, label, icon) => {
    const html = renderToStaticMarkup(createElement(PublicNowNext, {
      now: timing === 'overdue' ? [] : [view('current', { timing, actualClock: '09:06' })],
      next: timing === 'overdue' ? [view('next', { timing })] : [],
    }));
    expect(html.indexOf(timing === 'overdue' ? '待賽' : '進行中')).toBeLessThan(html.indexOf(label));
    expect(html).toMatch(new RegExp(`<span data-start-timing="true">.*?lucide-${icon}.*?${label}`));
    if (timing === 'overdue') expect(html).not.toContain('實際');
    else expect(html).toMatch(/<span data-start-timing="true"[^>]*><svg[^>]*width="12"[^>]*lucide-play.*?實際 09:06/);
  });

  it('shows actual time for an estimated fixture without a timing badge', () => {
    const html = renderToStaticMarkup(createElement(PublicNowNext, {
      now: [view('estimated', { exactTime: false, timeLabel: '約 09:00', actualClock: '09:06' })], next: [],
    }));
    expect(html).toContain('約 09:00');
    expect(html).toContain('實際 09:06');
    expect(html.match(/data-start-timing/g)).toHaveLength(1);
  });

  it('omits all new markup when timing and actualClock are null', () => {
    const html = renderToStaticMarkup(createElement(PublicNowNext, { now: [], next: [view('next')] }));
    expect(html).not.toContain('data-start-timing');
    expect(html).not.toContain('實際');
  });
});


describe('PublicBoard to TeamFinder timing integration', () => {
  function boardFinderMarkup(overrides: Partial<MatchRecord>) {
    finderState.selected = true;
    const html = renderToStaticMarkup(createElement(PublicBoard, {
      basePath: '/p/sample', query: {}, preview: true, now: new Date('2026-09-24T09:10:00+08:00'),
      board: {
        tournament: { id: 'tournament', name: '公開賽', venue: null, publicSlug: 'sample', units: {} },
        stages: [timingStage], teams: timingTeams, matches: [timingMatch(overrides)], entries: [], schedule,
        readAt: '2026-09-24T09:10:00+08:00',
      },
    }));
    // Select the followed-teams section so the now rows cannot mask missing props.
    const finder = html.match(/<section[^>]*aria-label="追蹤的隊伍"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(finder).toContain('該隊所有場次');
    expect(finder).toContain('甲隊 vs 乙隊');
    return finder;
  }

  it.each(timingCases)('passes %s and actualClock from model views into finder markup', (_timing, label, icon, overrides, clock) => {
    const finder = boardFinderMarkup(overrides);
    expectTimingBadge(finder, label, icon);
    expectActual(finder, clock);
  });

  it('passes actualClock for estimated time with no timing label', () => {
    const finder = boardFinderMarkup({ exactTime: false, actualStartedAt: '2026-09-24T09:05:00+08:00' });
    expect(finder).toContain('約 09:00');
    expectActual(finder, '09:05');
    expect(finder.match(/data-start-timing/g)).toHaveLength(1);
    for (const [, label] of timingCases) expect(finder).not.toContain(label);
  });

  it('passes null values without adding timing markup', () => {
    const finder = boardFinderMarkup({ actualStartedAt: null });
    expect(finder).not.toContain('data-start-timing');
    expect(finder).not.toContain('實際');
  });
});

describe('PublicBoard five-tab skeleton', () => {
  function boardMarkup(query: { [key: string]: string }, overrides: Partial<MatchRecord> = {}, selected = false) {
    finderState.selected = selected;
    return renderToStaticMarkup(createElement(PublicBoard, {
      basePath: '/p/sample', query, preview: true, now: new Date('2026-09-24T09:10:00+08:00'),
      board: {
        tournament: { id: 'tournament', name: '公開賽', venue: '河濱球場', publicSlug: 'sample', units: {} },
        stages: [timingStage], teams: timingTeams, matches: [timingMatch({ status: 'pending', ...overrides })], entries: [], schedule,
        readAt: '2026-09-24T09:10:00+08:00',
      },
    }));
  }

  it('offers 追蹤隊伍 on the now tab until a team is followed', () => {
    const html = boardMarkup({});
    const myTeam = html.match(/<section[^>]*aria-label="追蹤的隊伍"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(myTeam).toContain('追蹤隊伍');
    expect(myTeam).toContain('id="public-team-search"');
    expect(myTeam).not.toContain('追蹤 · ');
    expect(myTeam).not.toContain('取消追蹤');
  });

  it('leads the now tab with each followed team\'s dark card and next match, keeping the search', () => {
    const html = boardMarkup({}, {}, true);
    const myTeam = html.match(/<section[^>]*aria-label="追蹤的隊伍"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';
    const text = myTeam.replace(/<[^>]+>/g, '');
    const star = myTeam.match(/<svg[^>]*stroke="var\(--info\)"[^>]*>[\s\S]*?<\/svg>/)?.[0];
    expect(star).toContain(`d="${glyphs['star-filled'].elements[0].attrs.d}"`);
    expect(star).toContain('fill="currentColor"');
    expect(text).toContain('追蹤 · 公開組');
    expect(text).toContain('甲隊');
    // A two-day event names the day in front of the time.
    expect(text).toContain('場次 1 · 第 1 天 09:00 · 場地 1');
    expect(text).toContain('vs 乙隊');
    expect(text).toContain('取消追蹤');
    // The markup lists 現在 first; the followed card is raised above it by CSS (`.nowLayout:has(.myTeamItem)`).
    expect(html.indexOf('進行中 <span')).toBeLessThan(html.indexOf('aria-label="追蹤的隊伍"'));
    expect(cssRule(boardCss, '.nowLayout:has(.myTeamItem) > .nowMine')).toContain('order: 0');
    expect(text).toContain('再追蹤其他隊伍');
    expect(html).toContain('id="public-team-search"');
  });

  it('marks teams by id in the now rows', () => {
    const html = boardMarkup({});
    const panel = html.split('id="public-panel-now"')[1] ?? '';
    expect(panel).toContain('data-team-id="team-a"');
    expect(panel).toContain('data-team-id="team-b"');
    expect(panel).toContain('data-my-team-row');
  });

  it('links the header search to the now tab\'s my-team section, keeping the division', () => {
    const link = boardMarkup({ view: 'schedule', d: '1' }).match(/<a[^>]*aria-label="追蹤隊伍"[^>]*>/)?.[0] ?? '';
    expect(link).toContain('href="/p/sample?d=1#public-my-team"');
  });

  it('moves the format summary to the info tab with the event basics', () => {
    const now = boardMarkup({});
    expect(now).not.toContain('賽制摘要');
    const info = boardMarkup({ view: 'info' });
    const panel = info.split('id="public-panel-info"')[1] ?? '';
    expect(panel).toContain('賽事資訊');
    expect(panel.replace(/<[^>]+>/g, '')).toContain('地點河濱球場');
    expect(panel.replace(/<[^>]+>/g, '')).toContain('隊數2 隊');
    expect(panel).toContain('賽制摘要');
  });

  it('lists the selected division\'s roster on the info tab, with division pills that keep the view', () => {
    const all = boardMarkup({ view: 'info' }).split('id="public-panel-info"')[1] ?? '';
    expect(all).toContain('data-team-id="team-a"');
    expect(all).toContain('data-team-id="team-b"');
    expect(all).toContain('共 2 隊');
    expect(all).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/p\/sample\?view=info"[^>]*>全部 2<\/a>/);
    expect(all).toMatch(/<a[^>]*href="\/p\/sample\?view=info&amp;d=1"[^>]*>公開組 2<\/a>/);
    expect(all).toMatch(/<a[^>]*href="\/p\/sample\?view=info&amp;d=2"[^>]*>進階組 0<\/a>/);

    const other = boardMarkup({ view: 'info', d: '2' }).split('id="public-panel-info"')[1] ?? '';
    expect(other).not.toContain('data-team-id="team-a"');
    expect(other).toContain('共 0 隊');
    expect(other).toMatch(/<a[^>]*aria-current="page"[^>]*>進階組 0<\/a>/);
  });

  it('keeps the hidden info section hidden although sections are grids', () => {
    expect(boardCss).toMatch(/\.infoSection \{ display: grid;/);
    expect(boardCss).toMatch(/\.infoSection\[hidden\] \{ display: none; \}/);
  });

  it('opens ?view=results on the standings tab', () => {
    const html = boardMarkup({ view: 'results' });
    expect(html).toMatch(/<a[^>]*id="public-tab-standings"[^>]*aria-current="page"/);
    expect(html).not.toMatch(/<div id="public-panel-standings"[^>]*hidden/);
  });
});

describe('S3a public board announcement placement', () => {
  function announcementBoard(view: string, preview = false, unpublished = false) {
    return renderToStaticMarkup(createElement(PublicBoard, {
      basePath: '/p/sample', query: { view }, preview, unpublished,
      board: {
        tournament: { id: 'tournament', name: '公開賽', venue: null, publicSlug: 'sample', units: {} },
        stages: [timingStage], teams: timingTeams, matches: [], entries: [], schedule,
        readAt: '2026-09-24T09:10:00+08:00',
        announcements: [
          { id: 'new', body: '最新公告', createdAt: '2026-09-24T01:00:00Z' },
          { id: 'old', body: '較早公告', createdAt: '2026-09-24T00:00:00Z' },
        ],
      },
    }));
  }
  it('leads now with the newest announcement and shows all on info', () => {
    const now = announcementBoard('now');
    expect(now).toContain('最新公告'); expect(now).not.toContain('較早公告');
    expect(now.indexOf('最新公告')).toBeLessThan(now.indexOf('aria-label="追蹤的隊伍"'));
    const info = announcementBoard('info');
    expect(info).toContain('最新公告'); expect(info).toContain('較早公告');
  });
  it.each(['now', 'info'])('hides announcements in preview or unpublished %s', (view) => {
    expect(announcementBoard(view, true)).not.toContain('賽事公告');
    expect(announcementBoard(view, false, true)).not.toContain('賽事公告');
  });
});

describe('finished matches on the public board (#196)', () => {
  const finishedView = view('done', {
    status: '完成',
    statusTone: 'success',
    court: 2,
    matchNo: 1,
    matchNoLabel: '場次 1',
    divisionName: '公開組',
    timing: 'early',
    actualClock: '12:22',
    timeLabel: '12:20',
    scoreEntry: { ...view('base').scoreEntry, teamAId: 'team-a', teamBId: 'team-b', status: 'done', scoreA: 13, scoreB: 7 },
  });

  it('drops the early-start badge once the match is over', () => {
    const html = renderToStaticMarkup(createElement(CompactFixture, { view: finishedView, status: 'done', score: true }));

    expect(html).not.toContain('提早開賽');
    expect(html).not.toContain('data-start-timing');
  });

  it('keeps the match information on one line: division, match number, time', () => {
    const html = renderToStaticMarkup(createElement(CompactFixture, { view: finishedView, status: 'done', score: true }));
    const info = html.match(/<span class="[^"]*compactInfo[^"]*">([^<]*)<\/span>/)?.[1];

    expect(info).toBe('公開組 · #1 · 12:22');
  });

  it('still shows the early-start badge while the match is being played', () => {
    const html = renderToStaticMarkup(createElement(CompactFixture, {
      view: { ...finishedView, scoreEntry: { ...finishedView.scoreEntry, status: 'playing', scoreA: 4, scoreB: 2 } },
      status: 'live',
      score: true,
    }));

    expect(html).toContain('提早開賽');
  });
});

it('prints the legacy division for a hand-written schedule selection', () => {
  const html = renderToStaticMarkup(createElement(BoardTabs, {
    basePath: '/p/sample', schedule,
    selection: { view: 'schedule', divisionId: 'division-b', divisionOrder: 2, dayIndex: null, dayOrder: null },
    nowPanel: null, schedulePanel: null, bracketPanel: null, standingsPanel: null, infoPanel: null,
  }));
  expect(html).toContain('賽程 · 進階組');
});
