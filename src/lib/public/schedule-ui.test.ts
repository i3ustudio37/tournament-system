import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { EventSchedule } from '@/lib/divisions/types';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const store = vi.hoisted(() => ({ team: null as string | null }));
vi.mock('@/app/p/[slug]/follow-store', () => ({
  useFollows: () => ({
    schemaVersion: 1,
    legacyMigrated: true,
    tournaments: store.team === null ? [] : [{ code: 'sample-code', name: '', teamIds: [store.team], addedAt: '' }],
  }),
  updateFollows: () => {},
}));
vi.mock('@/app/p/[slug]/LiveStatus', () => ({ LiveStatus: () => null }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null, useRouter: () => ({ push: () => {} }) }));
afterEach(() => { store.team = null; });

import { BoardTabs } from '@/app/p/[slug]/BoardTabs';
import { PublicBoard } from '@/app/p/[slug]/PublicBoard';
import { buildPublicScheduleData, PublicSchedule, type PublicScheduleProps } from '@/app/p/[slug]/PublicSchedule';
import { BoardFollowsProvider } from '@/app/p/[slug]/BoardFollows';
import { PublicScheduleProvider, PublicScheduleTools } from '@/app/p/[slug]/PublicScheduleView';
import { parsePublicBoardSelection } from './board';

const TEAM = {
  a: '11111111-1111-4111-8111-111111111111',
  b: '22222222-2222-4222-8222-222222222222',
  c: '33333333-3333-4333-8333-333333333333',
  d: '44444444-4444-4444-8444-444444444444',
};

const stage: StageRecord = {
  id: 'stage-b6',
  divisionId: 'division-b6',
  stageOrder: 1,
  name: '預賽',
  format: 'round_robin',
  config: {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    advanceCount: null,
  },
  status: 'active',
};

const teams: TeamRecord[] = Object.entries(TEAM).map(([key, id], index) => ({
  id, divisionId: stage.divisionId, name: `${key.toUpperCase()} 隊`, org: null, seed: index + 1, teamNo: index + 1, ...EMPTY_TEAM_STAFF,
}));

function match(no: number, court: number, clock: string, teamAId: string, teamBId: string, overrides: Partial<MatchRecord> = {}): MatchRecord {
  return {
    id: `match-${no}`, stageId: stage.id, matchKey: `rr:r1:m${no}`, roundNo: 1, groupNo: null,
    teamAId, teamBId, scoreA: null, scoreB: null, matchNo: no, courtNo: court,
    scheduledAt: `2026-10-10T${clock}:00+08:00`, exactTime: true, conditional: false, status: 'pending',
    ...overrides,
  };
}

const matches: MatchRecord[] = [
  match(1, 1, '09:00', TEAM.a, TEAM.b, { status: 'done', scoreA: 13, scoreB: 7 }),
  match(2, 2, '09:00', TEAM.c, TEAM.d, { status: 'done', scoreA: 11, scoreB: 13 }),
  match(3, 1, '09:55', TEAM.a, TEAM.c, { status: 'playing', scoreA: 4, scoreB: 2 }),
  match(4, 2, '09:55', TEAM.b, TEAM.d),
  match(5, 1, '10:50', TEAM.a, TEAM.d),
  match(6, 2, '10:50', TEAM.b, TEAM.c),
];

const schedule: EventSchedule = {
  days: [{ id: 'day-1', date: '2026-10-10', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }],
  courts: [],
  divisions: [{ id: stage.divisionId, divisionOrder: 1, name: '公開組', courtNos: [1, 2], dayIndexes: [0], dayWindows: [] }],
};

function scheduleMarkup(now: string | null = '2026-10-10T10:00:00+08:00') {
  return renderToStaticMarkup(createElement(PublicSchedule, {
    now: now === null ? null : new Date(now), stages: [stage], matches, teams,
    divisions: [{ id: stage.divisionId, divisionOrder: 1, name: '公開組' }],
    selectedDivisionId: null, selectedDayDate: '2026-10-10', courtCount: 2, eventDate: '2026-10-10',
  }));
}

function section(html: string, label: string): string {
  const start = html.indexOf(`aria-label="${label}"`);
  if (start === -1) return '';
  const open = html.lastIndexOf('<section', start);
  let depth = 0;
  const tags = /<\/?section\b[^>]*>/g;
  tags.lastIndex = open;
  for (let tag = tags.exec(html); tag !== null; tag = tags.exec(html)) {
    depth += tag[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(open, tag.index + tag[0].length);
  }
  return '';
}

const panelsCss = readFileSync(fileURLToPath(new URL('../../app/p/[slug]/panels.module.css', import.meta.url)), 'utf8');
const boardCss = readFileSync(fileURLToPath(new URL('../../app/p/[slug]/board.module.css', import.meta.url)), 'utf8');

/** The body of `@media query { … }` (one level of nested rules). */
function media(css: string, query: string): string {
  const escaped = query.replace(/[()]/g, '\\$&');
  return [...css.matchAll(new RegExp(`@media ${escaped} \\{((?:[^{}]*\\{[^{}]*\\})*[^{}]*)\\}`, 'g'))].map((found) => found[1]).join('\n');
}
function topLevel(css: string): string {
  return css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
}
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`(?:^|\\n|\\})\\s*${escaped} \\{([^}]*)\\}`))?.[1] ?? '';
}

describe('public schedule time slots', () => {
  it('renders one section per slot in time order, each with its heading, and marks 目前', () => {
    const timeline = section(scheduleMarkup(), '賽程時間軸');
    const slots = [...timeline.matchAll(/<section id="public-slot-(\d+)"[^>]*data-slot-state="(\w+)"/g)].map((found) => [found[1], found[2]]);

    expect(slots).toEqual([['540', 'done'], ['595', 'current'], ['650', 'upcoming']]);
    expect(timeline).toMatch(/<section id="public-slot-595"[^>]*data-scroll-target="true"/);
    expect(timeline.match(/data-scroll-target/g)).toHaveLength(1);
    expect(timeline.replace(/<[^>]+>/g, '')).toContain('09:55目前 · 第一個尚未全部結束的時段2 場 · 尚有未完成');
  });

  it('names no scroll target away from the match day', () => {
    expect(section(scheduleMarkup('2026-10-06T10:00:00+08:00'), '賽程時間軸')).not.toContain('data-scroll-target');
    expect(section(scheduleMarkup(null), '賽程時間軸')).not.toContain('data-scroll-target');
  });

  it('pins the slot heading to the top while its matches scroll', () => {
    const heading = rule(topLevel(panelsCss), '.slotHeading');

    expect(heading).toContain('position: sticky');
    expect(heading).toContain('top: 0');
    expect(heading).toMatch(/background: var\(--surface-2\)/);
    expect(rule(media(panelsCss, 'print'), '.slotHeading')).toContain('position: static');
  });

  it('gives each match a two-line phone row and the existing card, marked for my team', () => {
    const timeline = section(scheduleMarkup(), '賽程時間軸');
    const rows = [...timeline.matchAll(/<li[^>]*data-my-team-row="true"[^>]*>[\s\S]*?<\/li>/g)].map((found) => found[0]);

    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row).toContain('timelineCompact');
      expect(row).toContain('timelineCard');
    }
    const finished = rows[0].split('timelineCard')[0].replace(/<[^>]+>/g, '');
    expect(finished).toContain('場地 1');
    expect(finished).toContain('公開組 · #1 · 09:00');
    expect(finished).toContain('✓勝 A 隊13:7B 隊');
    expect(rows[0]).toMatch(new RegExp(`data-team-id="${TEAM.a}"[^>]*data-winner="true"`));
    expect(rows[0]).toMatch(new RegExp(`data-team-id="${TEAM.b}"[^>]*data-loser="true"`));
    const playing = rows[2].split('timelineCard')[0];
    expect(playing).toContain('aria-label="目前比分 4 比 2"');
    expect(playing).not.toContain('✓勝');
    const pending = rows[4].split('timelineCard')[0];
    expect(pending.replace(/<[^>]+>/g, '')).toContain('A 隊vsD 隊');
  });

  it('shows the phone rows below 40rem and the card from 40rem', () => {
    expect(rule(topLevel(panelsCss), '.timelineCard')).toContain('display: none');
    const tablet = media(panelsCss, '(min-width: 40rem)');
    expect(rule(tablet, '.timelineCompact')).toContain('display: none');
    expect(rule(tablet, '.timelineCard')).toContain('display: grid');
    expect(rule(media(panelsCss, 'print'), '.timelineCompact')).toContain('display: none');
  });
});

describe('場地 × 時間 (read-only grid)', () => {
  it('draws time down the side and courts across, with no scoring or adjusting controls', () => {
    const html = scheduleMarkup();
    const grid = section(html, '場地 × 時間');

    expect(grid).toContain('class="data-table schedule-grid');
    expect(grid).toMatch(/<th[^>]*>時間<\/th><th[^>]*>場地 1<\/th><th[^>]*>場地 2<\/th>/);
    expect(grid.replace(/<[^>]+>/g, '')).toContain('09:55目前');
    expect(grid).toContain(`data-team-id="${TEAM.a}"`);
    for (const control of ['<button', '<form', '<input', '<select', '<textarea', '<a ', 'role="button"', '記分', '調整', '輸入比分']) {
      expect(grid).not.toContain(control);
    }
    // Nothing on the schedule panel itself takes input.
    for (const control of ['<button', '<form', '<input', '<select', '<textarea']) {
      expect(html).not.toContain(control);
    }
  });

  it('shows only from 64rem, after switching to it, and never on paper', () => {
    expect(rule(topLevel(panelsCss), '.scheduleGridView')).toContain('display: none');
    const desktop = media(panelsCss, '(min-width: 64rem)');
    expect(rule(desktop, ".scheduleViews[data-layout='grid'] > .scheduleGridView")).toContain('display: grid');
    expect(rule(desktop, ".scheduleViews[data-layout='grid'] > .publicTimeline")).toContain('display: none');
    expect(section(scheduleMarkup(), '場地 × 時間')).toMatch(/^<section class="no-print /);
    expect(rule(media(panelsCss, 'print'), ".scheduleViews[data-layout='grid'] > .publicTimeline")).toContain('display: grid !important');
    expect(rule(topLevel(boardCss), '.layoutSwitch')).toContain('display: none');
    expect(rule(media(boardCss, '(min-width: 64rem)'), '.layoutSwitch')).toContain('display: block');
  });

  it('no longer repeats the grid at the bottom of the tab', () => {
    const html = scheduleMarkup();

    expect(html.match(/schedule-grid/g)).toHaveLength(1);
    expect(html).not.toContain('時間 × 場地</h3>');
    expect(html.indexOf('aria-label="場地 × 時間"')).toBeLessThan(html.indexOf('依階段查看'));
  });
});

describe('只看追蹤的隊伍 and the view switch', () => {
  const myTeamHref = '/p/sample#public-my-team';
  const tools = (teamIds: readonly string[] = Object.values(TEAM)) => renderToStaticMarkup(createElement(
    BoardFollowsProvider,
    { code: 'sample-code', name: '公開賽', teamIds },
    createElement(PublicScheduleProvider, null, createElement(PublicScheduleTools, { myTeamHref })),
  ));

  it('is disabled and says where to follow a team until one is followed', () => {
    const html = tools();
    const button = html.match(/<button[^>]*data-only-mine[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';

    expect(button).toContain('disabled=""');
    expect(button).toContain('aria-pressed="false"');
    const hintId = button.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(hintId).toBeTruthy();
    expect(html).toContain(`id="${hintId}"`);
    expect(html.replace(/<[^>]+>/g, '')).toContain('尚未追蹤隊伍。到「現在」追蹤後，就能只看追蹤的隊伍的場次。');
    expect(html).toContain(`href="${myTeamHref}"`);
  });

  it('is enabled once a team of this tournament is followed', () => {
    store.team = TEAM.b;
    const button = tools().match(/<button[^>]*data-only-mine[^>]*>/)?.[0] ?? '';

    expect(button).not.toContain('disabled');
    expect(button).not.toContain('aria-describedby');
    expect(button).toContain('aria-pressed="false"');
  });

  it('stays disabled for a stored id that is not one of this tournament\'s teams', () => {
    store.team = '55555555-5555-4555-8555-555555555555';
    expect(tools()).toMatch(/<button[^>]*disabled=""[^>]*data-only-mine/);
    store.team = 'team-a';
    expect(tools(['team-a'])).toMatch(/<button[^>]*disabled=""[^>]*data-only-mine/);
  });

  it('offers 列表 and 場地 × 時間, starting on 列表', () => {
    const html = tools();

    expect(html).toMatch(/role="group" aria-label="賽程檢視方式"/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>列表<\/button>/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>場地 × 時間<\/button>/);
  });

  it('sits in the schedule filter row after the day and the division', () => {
    const html = renderToStaticMarkup(createElement(BoardTabs, {
      basePath: '/p/sample',
      schedule,
      selection: parsePublicBoardSelection({ view: 'schedule' }, schedule),
      schedulePanel: '賽程',
      bracketPanel: '賽程圖',
      standingsPanel: '排名',
      scheduleTools: createElement('span', { 'data-tools': true }, 'TOOLS'),
    }));
    const filters = section(html, '賽程篩選');

    expect(filters.indexOf('aria-label="比賽日"')).toBeGreaterThan(-1);
    expect(filters.indexOf('aria-label="比賽日"')).toBeLessThan(filters.indexOf('aria-label="組別"'));
    expect(filters.indexOf('aria-label="組別"')).toBeLessThan(filters.indexOf('TOOLS'));
    expect(filters).toContain('全部組別');
    expect(filters).toContain('>第 1 天 10/10</option>');
  });

  it('is wired into the public board on the schedule tab', () => {
    const html = renderToStaticMarkup(createElement(PublicBoard, {
      basePath: '/p/sample', query: { view: 'schedule' }, now: new Date('2026-10-10T10:00:00+08:00'),
      board: {
        tournament: { id: 'tournament', name: '公開賽', venue: '河濱球場', publicSlug: 'sample', units: {} },
        stages: [stage], teams, matches, entries: [], schedule, readAt: '2026-10-10T10:00:00+08:00',
      },
    }));
    const filters = section(html, '賽程篩選');

    expect(filters).toContain('只看追蹤的隊伍');
    expect(filters).toContain('href="/p/sample#public-my-team"');
    expect(filters).toContain('aria-label="賽程檢視方式"');
    expect(html).toMatch(/<section id="public-slot-595"[^>]*data-scroll-target="true"/);
  });
});

describe('printed schedule divisions', () => {
  const divisions = ['甲組', '乙組', '丙組'].map((name, index) => ({
    ...schedule.divisions[0], id: 'div-' + (index + 1), divisionOrder: index + 1, name,
  }));
  const stages = divisions.map(({ id }) => ({ ...stage, divisionId: id, id: 'stage-' + id }));
  const entrants = divisions.flatMap(({ id, name }) => teams.slice(0, 2).map((team) => ({
    ...team, divisionId: id, id: id + team.id, name: name + team.name,
  })));
  const games = stages.map(({ id }, i) =>
    match(i + 1, 1, '0' + (7 + i) + ':00', entrants[2 * i].id, entrants[2 * i + 1].id, { stageId: id }));
  const props = {
    stages, teams: entrants, matches: games, divisions, selectedDivisionId: 'div-1',
    selectedDayDate: null, courtCount: 2, eventDate: '2026-10-10',
  };
  function cells(input: PublicScheduleProps) {
    return buildPublicScheduleData(input).gridRows.flatMap((row) => row.cells.flat());
  }

  it.each([
    { ids: [], labels: ['甲組', '乙組', '丙組'] },
    { ids: null, labels: ['甲組', '乙組', '丙組'] },
    { ids: ['div-1', 'div-3'], labels: ['甲組', '丙組'] },
    { ids: ['div-2'], labels: [null] },
  ])('uses $ids ahead of d for grid labels', ({ ids, labels }) => {
    const input = { ...props, selectedDivisionIds: ids };
    expect(cells(input).map((cell) => cell.divisionLabel)).toEqual(labels);
    const html = renderToStaticMarkup(createElement(PublicSchedule, input));
    for (const { id, name } of divisions) {
      expect(html.includes(name + 'A 隊')).toBe(!ids?.length || ids.includes(id));
    }
  });

  it('distinguishes an unscheduled division from the legacy empty day', () => {
    const input = { ...props, matches: [games[0]], selectedDivisionId: 'div-2' };
    expect(renderToStaticMarkup(createElement(PublicSchedule, input))).toContain('這一天目前沒有場次');
    expect(renderToStaticMarkup(createElement(PublicSchedule, { ...input, selectedDivisionIds: ['div-2'] })))
      .toContain('賽程尚未排定');
  });

  it.each([1, 2])('keeps the original grid for d=%i without sd', (d) => {
    const available = d === 1 ? divisions.slice(0, 1) : divisions;
    const selection = parsePublicBoardSelection({ view: 'schedule', d: String(d) }, { days: [], divisions: available });
    const selectedDivisionId = selection.divisionId;
    const original = cells({
      ...props, selectedDivisionId, divisions: available, stages: [stages[d - 1]],
      matches: [games[d - 1]], teams: entrants.filter((team) => team.divisionId === selectedDivisionId),
    });
    const actual = cells({
      ...props, selectedDivisionId, divisions: available, selectedDivisionIds: selection.scheduleDivisionIds,
      stages: stages.slice(0, available.length), matches: games.slice(0, available.length),
    });
    expect(actual).toEqual(original);
    expect(actual.map((cell) => cell.divisionLabel)).toEqual([null]);
  });

  it.each([
    { d: '1', sd: 'all', header: '全部組別', orders: [1, 2, 3] },
    { d: '2', sd: 'all', header: '全部組別', orders: [1, 2, 3] },
    { d: '1', sd: '1,3', header: '甲組、丙組', orders: [1, 3] },
    { d: '2', header: '乙組', orders: [2] },
    { d: '1', header: '甲組', orders: [1] },
  ])('prints the header and games for $d / $sd', ({ d, sd, header, orders }) => {
    const count = d === '1' && sd === undefined ? 1 : 3;
    const html = renderToStaticMarkup(createElement(PublicBoard, {
      basePath: '/p/sample', query: { view: 'schedule', d, sd }, now: null,
      board: {
        tournament: { id: 'tournament', name: '公開賽', venue: '河濱球場', publicSlug: 'sample', units: {} },
        stages: stages.slice(0, count), teams: entrants.slice(0, count * 2), matches: games.slice(0, count),
        entries: [], schedule: { ...schedule, divisions: divisions.slice(0, count) },
        readAt: '2026-10-10T10:00:00+08:00',
      },
    }));
    expect(html).toContain('賽程 · ' + header + ' · ');
    for (const { name, divisionOrder } of divisions) {
      expect(html.includes(name + 'A 隊')).toBe(orders.includes(divisionOrder));
    }
  });
});
