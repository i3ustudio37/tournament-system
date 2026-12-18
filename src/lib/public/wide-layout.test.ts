/** Legacy organizer preview defaults. Published viewer container rules are covered by viewer-layout.test.ts. */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/p/[slug]/LiveStatus', () => ({ LiveStatus: () => null }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));

import { PublicBoard } from '@/app/p/[slug]/PublicBoard';
import { PublicNowNext } from '@/app/p/[slug]/PublicNowNext';
import { PublicRoundRobinViews } from '@/app/p/[slug]/PublicRoundRobin';
import { PublicRoster, type PublicRosterTeam } from '@/app/p/[slug]/PublicRoster';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import type { EventSchedule } from '@/lib/divisions/types';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import { readRoundRobinView, resolveRoundRobinView, resolveRoundRobinWideView, writeRoundRobinView } from './bracket-view';

const boardCss = readFileSync(fileURLToPath(new URL('../../app/p/[slug]/board.module.css', import.meta.url)), 'utf8');
const panelsCss = readFileSync(fileURLToPath(new URL('../../app/p/[slug]/panels.module.css', import.meta.url)), 'utf8');

/** The body of every `@media query { … }` (one level of nested rules). */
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

const desktop = (css: string) => media(css, '(min-width: 64rem)');
const tablet = (css: string) => media(css, '(min-width: 40rem)');

const stage: StageRecord = {
  id: 'stage-rr', divisionId: 'division-a', stageOrder: 1, name: '預賽', format: 'round_robin',
  config: { format: 'round_robin', pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 10 }, advanceCount: null, groupCount: 2 },
  status: 'active',
} as StageRecord;
const teams: TeamRecord[] = ['甲', '乙', '丙', '丁'].map((name, index) => ({
  id: `team-${index + 1}`, divisionId: 'division-a', name: `${name}隊`, org: null, seed: index + 1, teamNo: index + 1, ...EMPTY_TEAM_STAFF,
}));
function match(id: string, groupNo: number, a: string, b: string, overrides: Partial<MatchRecord> = {}): MatchRecord {
  return {
    id, stageId: stage.id, matchKey: `rr:g${groupNo}:${id}`, roundNo: 1, groupNo, teamAId: a, teamBId: b,
    scoreA: 13, scoreB: 7, matchNo: Number(id.replace(/\D/g, '')), courtNo: 1,
    scheduledAt: '2026-09-24T09:00:00+08:00', exactTime: true, conditional: false, status: 'done',
    ...overrides,
  };
}
const entries = teams.map((team, index) => ({ stageId: stage.id, teamId: team.id, groupNo: index < 2 ? 1 : 2, seedInStage: index + 1 }));
const schedule: EventSchedule = {
  days: [{ id: 'day-1', date: '2026-09-24', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }],
  courts: [],
  divisions: [{ id: 'division-a', divisionOrder: 1, name: '公開組', courtNos: [], dayIndexes: [], dayWindows: [] }],
};

describe('B9 preview breakpoints', () => {
  it('switches the public board only at 40, 48 and 64rem, and the panels at 40 and 64rem', () => {
    const queries = (css: string) => [...new Set(css.match(/@media \(min-width: [\d.]+rem\)/g))].sort();
    expect(queries(boardCss)).toEqual(['@media (min-width: 40rem)', '@media (min-width: 48rem)', '@media (min-width: 64rem)']);
    expect(queries(panelsCss)).toEqual(['@media (min-width: 40rem)', '@media (min-width: 64rem)']);
  });
});

describe('現在 from 64rem', () => {
  it('stays one column below 64rem, with the match cards from 40rem', () => {
    expect(rule(topLevel(boardCss), '.nowLayout, .nowMine')).toContain('display: grid');
    expect(rule(topLevel(boardCss), '.nowLayout, .nowMine')).not.toContain('grid-template-columns');
    expect(rule(tablet(boardCss), '.nowItem > .matchCard')).toContain('display: grid');
    expect(rule(tablet(boardCss), '.nowItem > .compactFixture')).toContain('display: none');
  });

  it('puts 進行中 on the left and the my-team card over 下一輪 on the right', () => {
    const wide = desktop(boardCss);
    const layout = rule(wide, '.nowLayout');
    expect(layout).toContain('grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr)');
    expect(layout).toContain("grid-template-areas: 'live next' 'live mine'");
    expect(rule(wide, '.nowMine')).toContain('grid-area: mine');
    expect(rule(wide, '.nowLive')).toContain('grid-area: live');
    expect(rule(wide, '.nowNext')).toContain('grid-area: next');
    // The sections become the layout's own cells; an empty state takes the left one.
    expect(rule(wide, '.nowLayout > .nowSections')).toContain('display: contents');
    expect(rule(wide, '.nowLayout > .nowEmpty')).toContain('grid-area: live');
  });

  it('lists both columns as rows again, 進行中 one line per match', () => {
    const wide = desktop(boardCss);
    expect(rule(wide, '.nowLive .nowItem > .matchCard, .nowNext .nowItem > .matchCard')).toContain('display: none');
    expect(rule(wide, '.nowLive .nowItem > .compactFixture, .nowNext .nowItem > .compactFixture')).toContain('display: grid');
    expect(rule(wide, '.nowLive .compactMeta, .nowLive .compactTeams')).toContain('display: contents');
    for (const [part, column] of [['.nowLive .compactCourt', 1], ['.nowLive .compactInfo', 2], ['.nowLive .compactTeamA', 3], ['.nowLive .compactTeamB', 5], ['.nowLive .compactBadges', 6]] as const) {
      expect(rule(wide, part)).toContain(`grid-column: ${column}`);
    }
  });

  it('renders the my-team card and the two sections inside the layout, in that order', () => {
    const html = renderToStaticMarkup(createElement(PublicBoard, {
      basePath: '/p/sample', query: {}, preview: true, now: new Date('2026-09-24T09:10:00+08:00'),
      board: {
        tournament: { id: 'tournament', name: '公開賽', venue: null, publicSlug: 'sample', units: {} },
        stages: [stage], teams, matches: [match('m1', 1, 'team-1', 'team-2', { status: 'playing', scoreA: 4, scoreB: 2 }), match('m2', 2, 'team-3', 'team-4', { status: 'pending', scoreA: null, scoreB: null, scheduledAt: '2026-09-24T09:55:00+08:00' })],
        entries, schedule, readAt: '2026-09-24T09:10:00+08:00',
      },
    }));
    const panel = html.split('id="public-panel-now"')[1] ?? '';
    const layout = panel.indexOf('nowLayout');
    const mine = panel.indexOf('nowMine');
    const live = panel.indexOf('nowLive');
    const next = panel.indexOf('nowNext');
    expect(layout).toBeGreaterThan(-1);
    // Without a followed team, 進行中 and 下一輪 come before the follow prompt (#198).
    expect(layout).toBeLessThan(live);
    expect(live).toBeLessThan(next);
    expect(next).toBeLessThan(mine);
    expect(mine).toBeLessThan(panel.indexOf('aria-label="追蹤的隊伍"'));
  });

  it('marks the empty state so it takes the left column', () => {
    expect(renderToStaticMarkup(createElement(PublicNowNext, { now: [], next: [] }))).toMatch(/class="[^"]*nowSections[^"]*nowEmpty/);
  });
});

describe('賽程 from 40 and 64rem', () => {
  it('keeps the list (cards from 40rem) and offers 場地 × 時間 only from 64rem', () => {
    expect(rule(tablet(panelsCss), '.timelineCard')).toContain('display: grid');
    expect(rule(topLevel(boardCss), '.layoutSwitch')).toContain('display: none');
    expect(rule(desktop(boardCss), '.layoutSwitch')).toContain('display: block');
  });
});

describe('賽程圖 from 64rem', () => {
  function views(teamCount: number) {
    return renderToStaticMarkup(createElement(PublicRoundRobinViews, {
      basePath: '/p/sample', teamCount, ariaLabel: 'A 組檢視', diagram: '連線圖', table: '交叉表', list: '列表內容',
    }));
  }
  function wideSwitch(html: string) {
    const part = html.split('rrSwitchWide')[1] ?? '';
    return [...part.split('</div>')[0].matchAll(/aria-pressed="(true|false)"[^>]*>([^<]+)</g)].map((found) => `${found[2]}${found[1] === 'true' ? '*' : ''}`);
  }

  it('offers 圖＋表 on the desktop switch for a group with a 圖 (3–6 teams), and opens on it', () => {
    for (const count of [3, 4, 5, 6]) {
      const html = views(count);
      expect(html).toContain('data-wide-view="pair"');
      expect(wideSwitch(html)).toEqual(['圖＋表*', '圖', '表', '列表']);
    }
    const seven = views(7);
    expect(seven).toContain('data-wide-view="table"');
    expect(wideSwitch(seven)).toEqual(['表*', '列表']);
    expect(seven).not.toContain('連線圖');
  });

  it('remembers 圖＋表 like any view, and falls back to the default where it is not offered', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    expect(writeRoundRobinView(storage, 'k', 'pair')).toBe(true);
    expect(readRoundRobinView(storage, 'k')).toBe('pair');
    expect(resolveRoundRobinWideView('pair', 4)).toBe('pair');
    // Below 64rem there is no 圖＋表: the group opens on its default.
    expect(resolveRoundRobinView('pair', 4)).toBe('diagram');
    expect(resolveRoundRobinView('pair', 6)).toBe('table');
    // A 7-team group has no 圖, so no 圖＋表 either.
    expect(resolveRoundRobinWideView('pair', 7)).toBe('table');
    // A view chosen on either switch carries over to the other.
    expect(resolveRoundRobinWideView('list', 4)).toBe('list');
    expect(resolveRoundRobinWideView('diagram', 6)).toBe('diagram');
    expect(resolveRoundRobinWideView(null, 6)).toBe('pair');
    expect(resolveRoundRobinWideView('<script>', 5)).toBe('pair');
  });

  it('shows the desktop switch and the views it names only from 64rem', () => {
    expect(rule(topLevel(panelsCss), '.rrViews > [hidden], .rrSwitchWide')).toContain('display: none');
    const wide = desktop(panelsCss);
    expect(rule(wide, '.rrViews.rrViews > .rrSwitch')).toContain('display: none');
    expect(rule(wide, '.rrViews.rrViews > .rrSwitchWide')).toContain('display: block');
    expect(rule(wide, '.rrViews.rrViews > .rrDiagramView, .rrViews.rrViews > .rrTableView, .rrViews.rrViews > .rrListView')).toContain('display: none');
    expect(wide).toMatch(/\.rrViews\.rrViews\[data-wide-view='pair'\] > \.rrDiagramView, \.rrViews\.rrViews\[data-wide-view='pair'\] > \.rrTableView,\s*\.rrViews\.rrViews\[data-wide-view='diagram'\] > \.rrDiagramView, \.rrViews\.rrViews\[data-wide-view='table'\] > \.rrTableView,\s*\.rrViews\.rrViews\[data-wide-view='list'\] > \.rrListView \{ display: block; \}/);
    expect(rule(wide, ".rrViews[data-wide-view='pair']")).toContain('grid-template-columns: minmax(0, calc(var(--space-32) * 3.2)) minmax(0, 1fr)');
    expect(rule(wide, ".rrViews[data-wide-view='pair'] > .rrDiagramView figure")).toContain('grid-template-columns: minmax(0, 1fr)');
  });

  it('shows the full knockout draw from 40rem, inside its own scroller', () => {
    expect(rule(media(panelsCss, '(max-width: 40rem)'), '.desktopBracket, .desktopCrossTable, .desktopStandings')).toContain('display: none');
    expect(rule(topLevel(panelsCss), '.mobileBracket, .mobileCrossTable')).toContain('display: none');
    // Positioned, so absolutely placed screen-reader text cannot widen the page.
    expect(topLevel(panelsCss)).toContain('.wideContent { position: relative; overflow-x: auto;');
  });

  it('keeps the phone table header opaque while the rows scroll under it', () => {
    expect(rule(topLevel(panelsCss), '.phoneCrossScroll thead th:first-child')).toContain('background: var(--surface-2)');
  });
});

describe('排名 from 40rem', () => {
  function standings() {
    return renderToStaticMarkup(createElement(PublicStandings, {
      stages: [stage],
      matches: [match('m1', 1, 'team-1', 'team-2'), match('m2', 2, 'team-3', 'team-4')],
      teams,
      entries,
    }));
  }

  it('shows the full table, one group at a time, with no width floor so nothing scrolls sideways', () => {
    const html = standings();
    expect(html.match(/role="tabpanel"/g)).toHaveLength(2);
    expect(html.match(/role="tabpanel"[^>]*hidden=""/g)).toHaveLength(1);
    const tables = [...html.matchAll(/<table style="([^"]*)"/g)].map((found) => found[1]);
    // The tablet and desktop table first, then the phone card, then the phone's expandable full table.
    expect(tables[0]).toContain('min-width:0');
    expect(tables.some((style) => style.includes('min-width:calc(var(--space-32) * 6)'))).toBe(true);
  });

  it('switches from the phone card to the full table at 40rem, and prints the full table', () => {
    expect(rule(topLevel(panelsCss), '.mobileStandings')).toContain('display: none');
    expect(rule(media(panelsCss, '(max-width: 40rem)'), '.mobileStandings')).toContain('display: block');
    expect(rule(media(panelsCss, 'print'), '.desktopBracket, .desktopCrossTable, .desktopStandings')).toContain('display: block');
  });
});

describe('資訊 from 64rem', () => {
  const rosterTeams: PublicRosterTeam[] = [
    { id: 'team-1', name: '甲隊', org: '甲協會', divisionName: '公開組', ...EMPTY_TEAM_STAFF, leader: '風杏君', member1: '張一', member2: '李二' },
    { id: 'team-2', name: '乙隊', org: null, divisionName: '公開組', ...EMPTY_TEAM_STAFF },
    { id: 'team-3', name: '丙隊', org: null, divisionName: '女子組', ...EMPTY_TEAM_STAFF, coach: '風藍君' },
  ];

  function roster(groupByDivision = true) {
    return renderToStaticMarkup(createElement(PublicRoster, { teams: rosterTeams, divisionPills: [], groupByDivision }));
  }
  function rows(html: string) {
    const body = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? '';
    return [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((found) => [...found[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((cell) => cell[1].replace(/<[^>]+>/g, '')));
  }

  it('renders the roster as one table too: every column, — for a name not given', () => {
    const html = roster();
    const head = html.match(/<thead>([\s\S]*?)<\/thead>/)?.[1].replace(/<[^>]+>/g, '');
    expect(head).toBe('單位隊伍名稱領隊管理教練隊員');
    expect(rows(html)).toEqual([
      ['公開組'],
      ['甲協會', '甲隊', '風杏君', '—', '—', '張一、李二'],
      ['—', '乙隊', '—', '—', '—', '—'],
      ['女子組'],
      ['—', '丙隊', '—', '—', '風藍君', '—'],
    ]);
    expect(rows(roster(false))).toHaveLength(3);
  });

  it('marks the visitor\'s team in the table like the cards', () => {
    const body = roster().match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? '';
    expect(body.match(/<tr data-my-team-row[=">]/g)).toHaveLength(3);
    expect(body).toContain('<th scope="row"><span data-team-id="team-1">甲隊</span></th>');
  });

  it('shows the cards below 64rem and the table from 64rem, and the table on paper', () => {
    expect(rule(topLevel(boardCss), '.rosterTableWrap')).toContain('display: none');
    const wide = desktop(boardCss);
    expect(rule(wide, '.rosterTableWrap')).toContain('display: block');
    expect(rule(wide, '.rosterList')).toContain('display: none');
    expect(rule(media(boardCss, 'print'), '.rosterList')).toContain('display: none');
    expect(rule(media(boardCss, 'print'), '.rosterTableWrap')).toContain('display: block');
  });

  it('lists the sections down the left from 64rem, with search and division pills on one row', () => {
    const wide = desktop(boardCss);
    expect(rule(wide, '.infoPanel')).toContain('grid-template-columns: calc(var(--space-32) * 1.6) minmax(0, 1fr)');
    expect(rule(wide, ".infoSwitch [role='group']")).toContain('flex-direction: column');
    expect(rule(wide, '.infoSection')).toContain('grid-column: 2');
    expect(rule(wide, '.roster > .rosterSearch')).toContain('grid-column: 1');
    expect(rule(wide, '.roster > .rosterDivisions')).toContain('grid-column: 2');
    expect(rule(topLevel(boardCss), '.infoPanel')).not.toContain('grid-template-columns');
  });
});
