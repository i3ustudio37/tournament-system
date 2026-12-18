import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BracketMatchNode } from '@/components/BracketTree';
import type { EventSchedule } from '@/lib/divisions/types';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

const remembered = vi.hoisted(() => ({ view: null as string | null }));
vi.mock('@/app/p/[slug]/rr-view-store', () => ({
  useStoredRoundRobinView: () => remembered.view,
  writeStoredRoundRobinView: () => {},
}));
vi.mock('@/app/p/[slug]/LiveStatus', () => ({ LiveStatus: () => null }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
afterEach(() => { remembered.view = null; });

import { BoardTabs } from '@/app/p/[slug]/BoardTabs';
import { PublicBracket } from '@/app/p/[slug]/PublicBracket';
import { parsePublicBoardSelection } from './board';
import {
  compactCrossCellText,
  defaultRoundRobinView,
  initialKnockoutRound,
  knockoutRoundLabel,
  knockoutRoundTabs,
  publicRoundRobinViewStorageKey,
  readRoundRobinView,
  resolveRoundRobinView,
  roundRobinViewOptions,
  writeRoundRobinView,
  type ViewStorage,
} from './bracket-view';

const DIVISION = 'division-b7';

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function teamsOf(count: number, offset = 0): TeamRecord[] {
  return Array.from({ length: count }, (_, index) => ({
    id: uuid(offset + index + 1), divisionId: DIVISION, name: `隊伍${offset + index + 1}`, org: null,
    seed: offset + index + 1, teamNo: offset + index + 1, ...EMPTY_TEAM_STAFF,
  }));
}

function rrStage(id = 'rr-stage', name = '預賽', stageOrder = 1): StageRecord {
  return {
    id, divisionId: DIVISION, stageOrder, name, format: 'round_robin', status: 'active',
    config: { format: 'round_robin', pointsToWin: 13, time: { mode: 'timed', minutes: 45, bufferMinutes: 10 }, advanceCount: null },
  };
}

function seStage(id = 'se-stage', name = '決賽', stageOrder = 2): StageRecord {
  return {
    id, divisionId: DIVISION, stageOrder, name, format: 'single_elim', status: 'active',
    config: { format: 'single_elim', pointsToWin: 11, time: { mode: 'timed', minutes: 30, bufferMinutes: 5 }, advanceCount: null },
  };
}

let serial = 0;
function match(stage: StageRecord, matchKey: string, teamAId: string | null, teamBId: string | null, overrides: Partial<MatchRecord> = {}): MatchRecord {
  serial += 1;
  return {
    id: `m-${serial}`, stageId: stage.id, matchKey, roundNo: 1, groupNo: null,
    teamAId, teamBId, scoreA: null, scoreB: null, matchNo: serial, courtNo: 1,
    scheduledAt: '2026-10-10T09:00:00+08:00', exactTime: true, conditional: false, status: 'pending',
    ...overrides,
  };
}

/** Every pairing of `teams` in group `groupNo`; the first one finished 13:7. */
function roundRobin(stage: StageRecord, teams: readonly TeamRecord[], groupNo = 1): MatchRecord[] {
  const rows: MatchRecord[] = [];
  teams.forEach((a, i) => teams.slice(i + 1).forEach((b) => {
    const first = rows.length === 0;
    rows.push(match(stage, `rr:g${groupNo}:r1:m${rows.length + 1}`, a.id, b.id, {
      groupNo,
      ...(first ? { scoreA: 13, scoreB: 7, status: 'done' as const } : {}),
    }));
  }));
  return rows;
}

function bracketHtml(stages: StageRecord[], matches: MatchRecord[], teams: TeamRecord[]): string {
  return renderToStaticMarkup(createElement(PublicBracket, {
    now: new Date('2026-10-10T09:10:00+08:00'), basePath: '/p/b7', stages, matches, teams, entries: [],
  }));
}

function oneGroup(count: number): string {
  const stage = rrStage();
  const teams = teamsOf(count);
  return bracketHtml([stage], roundRobin(stage, teams), teams);
}

/** The pressed segment's text in a group's 圖／表／列表 switch. */
function pressed(html: string): string | undefined {
  return html.match(/aria-pressed="true"[^>]*>([^<]+)</)?.[1];
}

/** Whether the view wrapper with `className` carries `hidden`. */
function isHidden(html: string, className: string): boolean | undefined {
  const tag = html.match(new RegExp(`<div class="[^"]*${className}[^"]*"[^>]*>`))?.[0];
  return tag === undefined ? undefined : tag.includes('hidden');
}

describe('賽程圖 three layers (#6)', () => {
  const schedule: EventSchedule = {
    days: [{ id: 'day-1', date: '2026-10-10', dayOrder: 1, startMinute: 540, endMinute: 1080, breaks: [] }],
    courts: [],
    divisions: [
      { id: DIVISION, divisionOrder: 1, name: '公開組', courtNos: [], dayIndexes: [], dayWindows: [] },
      { id: 'division-other', divisionOrder: 2, name: '樂活組', courtNos: [], dayIndexes: [], dayWindows: [] },
    ],
  };

  it('keeps 組別 as the board filter on the bracket tab', () => {
    const html = renderToStaticMarkup(createElement(BoardTabs, {
      basePath: '/p/b7', schedule, selection: parsePublicBoardSelection({ view: 'bracket' }, schedule),
      schedulePanel: null, bracketPanel: '圖', standingsPanel: null,
    }));
    expect(html).toContain('aria-label="賽程圖篩選"');
    expect(html).toContain('全部組別');
    expect(html).toContain('樂活組');
  });

  it('puts stages in the organizer stage control with the open stage holding its group pills', () => {
    const first = rrStage();
    const final = seStage();
    const teams = teamsOf(8);
    const html = bracketHtml([first, final], [
      ...roundRobin(first, teams.slice(0, 4), 1),
      ...roundRobin(first, teams.slice(4), 2),
      match(final, 'se:r1:m1', teams[0].id, teams[4].id),
    ], teams);

    expect(html).toContain('role="tablist" aria-label="階段"');
    const stageTabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*aria-controls="[^"]*-panel-\d"[^>]*>([^<]+)<\/button>/g)].map((found) => found[1]);
    expect(stageTabs.slice(0, 2)).toEqual(['預賽 · 分組循環', '決賽 · 單敗淘汰']);
    expect(html).toContain('aria-label="預賽 · 分組循環小組"');
    expect(html).toContain('aria-label="全部小組"');
    expect(html).toContain('aria-label="A 組"');
    expect(html).toContain('aria-label="B 組"');
    // The groups are the nav's now: no second, underline tab bar inside the stage.
    expect(html).not.toContain('預賽各組對戰表');
    // One panel per stage; the first is open.
    expect(html.match(/role="tabpanel"[^>]*hidden=""/g)).toHaveLength(1);
  });

  it('shows no stage control for a single stage with a single group', () => {
    expect(oneGroup(4)).not.toContain('aria-label="階段"');
  });
});

describe('round-robin views: 圖／表／列表', () => {
  it.each([
    [2, 'table'], [3, 'diagram'], [4, 'diagram'], [5, 'diagram'], [6, 'table'], [7, 'table'], [8, 'table'],
  ] as const)('opens a %i-team group on %s', (count, view) => {
    expect(defaultRoundRobinView(count)).toBe(view);
  });

  it('offers the diagram for 3 to 6 teams only', () => {
    expect(roundRobinViewOptions(2).map((option) => option.label)).toEqual(['表', '列表']);
    expect(roundRobinViewOptions(3).map((option) => option.label)).toEqual(['圖', '表', '列表']);
    expect(roundRobinViewOptions(6).map((option) => option.label)).toEqual(['圖', '表', '列表']);
    expect(roundRobinViewOptions(7).map((option) => option.label)).toEqual(['表', '列表']);
  });

  it('draws a 4-team group as the diagram, with the table and list ready but hidden', () => {
    const html = oneGroup(4);
    expect(pressed(html)).toBe('圖');
    expect(isHidden(html, 'rrDiagramView')).toBe(false);
    expect(isHidden(html, 'rrTableView')).toBe(true);
    expect(isHidden(html, 'rrListView')).toBe(true);
    expect(html).toContain('循環賽連線圖，4 隊 6 場');
  });

  it('opens 5 teams on the diagram too', () => {
    expect(pressed(oneGroup(5))).toBe('圖');
  });

  it('opens 6 teams on the table, keeping the diagram one tap away', () => {
    const html = oneGroup(6);
    expect(pressed(html)).toBe('表');
    expect(html).toMatch(/aria-pressed="false"[^>]*>圖</);
    expect(isHidden(html, 'rrDiagramView')).toBe(true);
    expect(isHidden(html, 'rrTableView')).toBe(false);
    expect(html).toContain('循環賽連線圖，6 隊 15 場');
  });

  it('gives 7 teams no diagram at all', () => {
    const html = oneGroup(7);
    expect(pressed(html)).toBe('表');
    expect(html).not.toMatch(/aria-pressed="[^"]*"[^>]*>圖</);
    expect(isHidden(html, 'rrDiagramView')).toBeUndefined();
    expect(html).not.toContain('循環賽連線圖');
  });

  it('uses neutral segmented buttons named for the group', () => {
    expect(oneGroup(4)).toContain('role="group" aria-label="預賽 A 組循環賽檢視"');
  });
});

describe('remembering the view', () => {
  const key = publicRoundRobinViewStorageKey('/p/b7');
  const memory = (): ViewStorage & { values: Map<string, string> } => {
    const values = new Map<string, string>();
    return { values, getItem: (name) => values.get(name) ?? null, setItem: (name, value) => { values.set(name, value); } };
  };
  const broken: ViewStorage = {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
  };

  it('keys the choice by board', () => {
    expect(key).toBe('public-rr-view:/p/b7');
  });

  it('reads back what was written', () => {
    const storage = memory();
    expect(writeRoundRobinView(storage, key, 'list')).toBe(true);
    expect(readRoundRobinView(storage, key)).toBe('list');
  });

  it('falls back to the default when storage cannot be read', () => {
    expect(readRoundRobinView(broken, key)).toBeNull();
    expect(readRoundRobinView(null, key)).toBeNull();
    expect(resolveRoundRobinView(readRoundRobinView(broken, key), 4)).toBe('diagram');
    expect(resolveRoundRobinView(readRoundRobinView(broken, key), 6)).toBe('table');
  });

  it('reports a refused write without throwing, and the next read is the default', () => {
    expect(writeRoundRobinView(broken, key, 'list')).toBe(false);
    expect(writeRoundRobinView(null, key, 'list')).toBe(false);
    expect(resolveRoundRobinView(readRoundRobinView(broken, key), 5)).toBe('diagram');
  });

  it('ignores a stored value that is not a view', () => {
    const storage = memory();
    storage.values.set(key, '<script>');
    expect(readRoundRobinView(storage, key)).toBeNull();
    expect(resolveRoundRobinView('<script>', 4)).toBe('diagram');
  });

  it('keeps a remembered 圖 off groups that cannot draw one', () => {
    expect(resolveRoundRobinView('diagram', 6)).toBe('diagram');
    expect(resolveRoundRobinView('diagram', 7)).toBe('table');
    expect(resolveRoundRobinView('diagram', 2)).toBe('table');
    expect(resolveRoundRobinView('list', 7)).toBe('list');
  });

  it('opens every group on the remembered view', () => {
    remembered.view = 'list';
    const html = oneGroup(4);
    expect(pressed(html)).toBe('列表');
    expect(isHidden(html, 'rrListView')).toBe(false);
    expect(isHidden(html, 'rrDiagramView')).toBe(true);
  });
});

describe('phone cross table', () => {
  it('shows only the score in a cell, from the row team, and — for unplayed', () => {
    expect(compactCrossCellText({ text: '13 : 7', status: 'done', outcome: 'win' })).toBe('13:7');
    expect(compactCrossCellText({ text: '9 : 7', status: 'live', outcome: 'draw' })).toBe('9:7');
    expect(compactCrossCellText({ text: '—', status: 'sched', outcome: 'pending' })).toBe('—');
    expect(compactCrossCellText({ text: '輪空', status: 'nop', outcome: 'walkover' })).toBe('輪空');
  });

  it('heads columns with team numbers, pins team names in rows, and keeps details out of the cells', () => {
    const html = oneGroup(6);
    const table = html.split('phoneCrossTable')[1]?.split('</table>')[0] ?? '';
    expect(table).toMatch(/<th scope="col" aria-label="1 隊伍1">1<\/th>/);
    expect(table).toMatch(/<th scope="col" aria-label="6 隊伍6">6<\/th>/);
    // The team column clamps a name to two lines; the whole name stays in the row's title.
    expect(table).toMatch(new RegExp(`<th scope="row" title="隊伍1">.*<span class="[^"]*phoneCrossName[^"]*" data-team-id="${uuid(1)}">隊伍1</span>`));
    expect(table).toContain('data-my-team-row');
    const cells = [...table.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((found) => found[1]);
    expect(cells).toHaveLength(30);
    expect(cells).toContain('13:7');
    expect(cells).toContain('7:13');
    expect(cells.every((text) => /^(\d+:\d+|—|輪空)$/.test(text))).toBe(true);
    expect(table).not.toContain('場次');
    expect(table).not.toContain('場地');
    expect(table).toContain('查看比賽細節');
  });

  it('keeps the existing cross table for tablets and up', () => {
    const html = oneGroup(6);
    expect(html).toContain('desktopCrossTable');
    expect(html).toContain('A 組交叉表');
  });

  it('keeps the existing per-team list as 列表', () => {
    const html = oneGroup(4);
    const list = html.split('crossTeamList')[1] ?? '';
    expect(list).toContain('查看對戰');
    expect(list).toContain('<details');
  });
});

describe('single elimination on phones: one round at a time', () => {
  const side = (name: string, won = false, empty = false) => ({ name, score: null, won, empty });
  const node = (key: string, decided = false): BracketMatchNode => ({
    key, matchNo: null, a: side('甲', decided), b: side('乙'), conditional: false, highlighted: false,
  });
  const eight = ['se:r1:m1', 'se:r1:m2', 'se:r1:m3', 'se:r1:m4', 'se:r2:m1', 'se:r2:m2', 'se:r3:m1'];

  it('names rounds by the teams left in them', () => {
    expect(knockoutRoundLabel(1, 3)).toBe('8 強');
    expect(knockoutRoundLabel(2, 3)).toBe('4 強');
    expect(knockoutRoundLabel(3, 3)).toBe('冠軍賽');
    expect(knockoutRoundLabel(1, 4)).toBe('16 強');
    expect(knockoutRoundLabel(1, 1)).toBe('冠軍賽');
  });

  it('cuts an 8-team draw into 8 強／4 強／冠軍賽 and gathers placement matches in 名次賽', () => {
    const tabs = knockoutRoundTabs([...eight.map((key) => node(key)), node('pl:p3-4'), node('pl:p5-8:s1')]);
    expect(tabs.map((tab) => tab.label)).toEqual(['8 強', '4 強', '冠軍賽', '名次賽']);
    expect(tabs.map((tab) => tab.nodes.length)).toEqual([4, 2, 1, 2]);
    expect(tabs[0].nodes.map((entry) => entry.key)).toEqual(['se:r1:m1', 'se:r1:m2', 'se:r1:m3', 'se:r1:m4']);
  });

  it('opens on the first round still being played, or the last when all are decided', () => {
    const playing = knockoutRoundTabs(eight.map((key) => node(key, key.startsWith('se:r1'))));
    expect(initialKnockoutRound(playing)).toBe(1);
    const fresh = knockoutRoundTabs(eight.map((key) => node(key)));
    expect(initialKnockoutRound(fresh)).toBe(0);
    const done = knockoutRoundTabs(eight.map((key) => node(key, true)));
    expect(initialKnockoutRound(done)).toBe(2);
  });

  it('draws round pills and one swipeable panel per round below 40rem, and the full tree above', () => {
    const stage = seStage();
    const teams = teamsOf(8);
    const rows = [
      match(stage, 'se:r1:m1', teams[0].id, teams[7].id, { scoreA: 13, scoreB: 5, status: 'done' }),
      match(stage, 'se:r1:m2', teams[3].id, teams[4].id),
      match(stage, 'se:r1:m3', teams[2].id, teams[5].id),
      match(stage, 'se:r1:m4', teams[1].id, teams[6].id),
      match(stage, 'se:r2:m1', null, null),
      match(stage, 'se:r2:m2', null, null),
      match(stage, 'se:r3:m1', null, null),
    ];
    const html = bracketHtml([stage], rows, teams);
    const mobile = html.split('依輪次排列的對戰')[1] ?? '';
    const pills = [...mobile.matchAll(/role="tab"[^>]*>([^<]+)<\/button>/g)].map((found) => found[1]);
    expect(pills).toEqual(['8 強', '4 強', '冠軍賽']);
    expect(mobile).toMatch(/aria-selected="true"[^>]*>8 強</);
    expect(mobile).toContain('data-round-track');
    expect(mobile.match(/role="tabpanel"/g)).toHaveLength(3);
    expect(mobile).toContain('8 強 · 4 場');
    // The final card names its round the way the tab does (#188).
    expect(mobile).toContain('冠軍賽 第 1 場');
    expect(mobile).not.toContain('第 3 輪 第 1 場');
    expect(mobile).toContain('左右滑動換輪');
    expect(html).toContain('desktopBracket');
    expect(html).toContain('決賽 賽程圖');
  });

  it('keeps double elimination on its existing stacked rounds', () => {
    const stage: StageRecord = { ...seStage(), format: 'double_elim', config: { ...seStage().config, format: 'double_elim' } as StageRecord['config'] };
    const teams = teamsOf(4);
    const html = bracketHtml([stage], [match(stage, 'de:wb:r1:m1', teams[0].id, teams[3].id), match(stage, 'de:wb:r1:m2', teams[1].id, teams[2].id)], teams);
    const mobile = html.split('依輪次排列的對戰')[1] ?? '';
    expect(mobile).not.toContain('data-round-track');
    expect(mobile).toContain('第 1 輪');
  });
});
