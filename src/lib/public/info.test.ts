import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => null, useRouter: () => ({ push: () => {} }) }));

import { PublicInfo, type PublicInfoProps } from '@/app/p/[slug]/PublicInfo';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import { buildStageStandings } from '@/lib/stages/results';
import { defaultStageConfig } from '@/lib/stages/config';
import { NEW_SWISS_TIEBREAK_RULE } from '@/lib/engine';
import type { StageEntryRecord } from '@/lib/stages/repository';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { EMPTY_TEAM_STAFF, type TeamStaff } from '@/lib/teams/staff';

import { publicAdvancement, rosterStaffLines, searchRoster } from './info';

const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('publicAdvancement', () => {
  const base = { teamId: 'a', hasNext: true, nextEntryTeamIds: new Set<string>(), outstanding: 0 };

  it('shows nothing in the last stage', () => {
    expect(publicAdvancement({ ...base, hasNext: false, state: 'qualified' })).toBeNull();
  });

  it('is 已晉級 once the team is in the next stage, and 未晉級 for everyone else then', () => {
    const entered = new Set(['a', 'b']);
    expect(publicAdvancement({ ...base, nextEntryTeamIds: entered, state: 'out' })).toBe('advanced');
    expect(publicAdvancement({ ...base, teamId: 'c', nextEntryTeamIds: entered, state: 'qualified' })).toBe('out');
  });

  it('is 未晉級 only for a finished table with the team out of reach', () => {
    expect(publicAdvancement({ ...base, state: 'out' })).toBe('out');
    expect(publicAdvancement({ ...base, outstanding: 1, state: 'out' })).toBe('tbd');
  });

  it('keeps provisional rows pending while preserving recorded advancement and removal', () => {
    const provisional = { ...base, stageProvisional: true, state: 'out' as const };
    expect(publicAdvancement(provisional)).toBe('tbd');
    expect(publicAdvancement({ ...provisional, nextEntryTeamIds: new Set(['a']) })).toBe('advanced');
    expect(publicAdvancement({ ...provisional, nextEntryTeamIds: new Set(['b']) })).toBe('out');
    expect(publicAdvancement({ ...provisional, removed: true })).toBe('out');
  });

  it('is 待定 while a place awaits the director or the stage sets no places', () => {
    expect(publicAdvancement({ ...base, state: 'qualified' })).toBe('tbd');
    expect(publicAdvancement({ ...base, state: 'contending' })).toBe('tbd');
    expect(publicAdvancement({ ...base, state: undefined })).toBe('tbd');
  });
});

describe('rosterStaffLines', () => {
  it('leaves out every field nobody filled in', () => {
    expect(rosterStaffLines({ ...EMPTY_TEAM_STAFF, coach: '海藍君', member2: '海葉君', member4: '風竹君' })).toEqual([
      { label: '教練', value: '海藍君' },
      { label: '隊員', value: '海葉君、風竹君' },
    ]);
    expect(rosterStaffLines(EMPTY_TEAM_STAFF)).toEqual([]);
  });

  it('lists 領隊、管理、教練 before the members', () => {
    expect(rosterStaffLines({ ...EMPTY_TEAM_STAFF, member1: '風松君', manager: '風海君', leader: '風虹君' }).map((line) => line.label))
      .toEqual(['領隊', '管理', '隊員']);
  });
});

describe('searchRoster', () => {
  const team = (name: string, org: string | null, staff: Partial<TeamStaff> = {}) => ({ name, org, ...EMPTY_TEAM_STAFF, ...staff });
  const teams = [
    team('星谷 A', '雲羽滾球促進協會', { leader: '風虹君', member1: '風松君', member3: '海葉君' }),
    team('北市一隊', '海海市滾球委員會', { coach: '風青君' }),
    team('竹縣聯隊', null),
  ];

  it('keeps every team, closed, for an empty search', () => {
    expect(searchRoster(teams, '  ').map((hit) => [hit.team.name, hit.staffMatch]))
      .toEqual([['星谷 A', false], ['北市一隊', false], ['竹縣聯隊', false]]);
  });

  it('finds a team by name or organisation without opening it', () => {
    expect(searchRoster(teams, '竹縣').map((hit) => [hit.team.name, hit.staffMatch])).toEqual([['竹縣聯隊', false]]);
    expect(searchRoster(teams, '海海市').map((hit) => hit.team.name)).toEqual(['北市一隊']);
  });

  it('finds a team by any staff or member name and opens it', () => {
    expect(searchRoster(teams, '海葉君').map((hit) => [hit.team.name, hit.staffMatch])).toEqual([['星谷 A', true]]);
    expect(searchRoster(teams, ' 風青 ').map((hit) => [hit.team.name, hit.staffMatch])).toEqual([['北市一隊', true]]);
    expect(searchRoster(teams, '風虹君')).toHaveLength(1);
  });

  it('ignores case and finds nothing for an unknown name', () => {
    expect(searchRoster([team('Lions', null, { member1: 'Amy Chen' })], 'amy').map((hit) => hit.staffMatch)).toEqual([true]);
    expect(searchRoster(teams, '不存在')).toEqual([]);
  });
});

const DIVISION = 'division-b8';

function teamRecord(id: string, name: string, teamNo: number, staff: Partial<TeamStaff> = {}): TeamRecord {
  return { id, divisionId: DIVISION, name, org: null, seed: teamNo, teamNo, ...EMPTY_TEAM_STAFF, ...staff };
}

function rrMatch(id: string, groupNo: number, teamAId: string, teamBId: string, score: [number, number] | null): MatchRecord {
  return {
    id, stageId: 'rr', matchKey: `rr:g${groupNo}:${id}`, roundNo: 1, groupNo, teamAId, teamBId,
    scoreA: score?.[0] ?? null, scoreB: score?.[1] ?? null, matchNo: null, courtNo: 1,
    scheduledAt: '2026-10-10T09:00:00+08:00', exactTime: true, conditional: false,
    status: score === null ? 'pending' : 'done',
  };
}

describe('PublicStandings (B8)', () => {
  const rr: StageRecord = {
    id: 'rr', divisionId: DIVISION, stageOrder: 1, name: '預賽', format: 'round_robin', status: 'active',
    config: { ...defaultStageConfig('round_robin'), tiebreakRule: 'h2h-ratio-v1', groupCount: 2, advanceCount: 2 },
  };
  const ko: StageRecord = {
    id: 'ko', divisionId: DIVISION, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft',
    config: { ...defaultStageConfig('single_elim'), advanceCount: null },
  };
  const teams = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, index) => teamRecord(id, `隊${id.toUpperCase()}`, index + 1));
  const rrEntries: StageEntryRecord[] = teams.map((team, index) => ({
    stageId: 'rr', teamId: team.id, groupNo: index < 3 ? 1 : 2, seedInStage: index + 1,
  }));
  const matches = [
    rrMatch('m1', 1, 'a', 'b', [13, 5]),
    rrMatch('m2', 1, 'a', 'c', [13, 2]),
    rrMatch('m3', 1, 'b', 'c', [13, 9]),
    rrMatch('m4', 2, 'd', 'e', [13, 4]),
    rrMatch('m5', 2, 'd', 'f', null),
    rrMatch('m6', 2, 'e', 'f', null),
  ];
  const render = (entries: StageEntryRecord[]) => renderToStaticMarkup(createElement(PublicStandings, {
    stages: [rr, ko], matches, teams, entries,
  }));
  /** The mobile card row of one team: its name, then the badge right after it. */
  const badgeAfter = (html: string, teamId: string) => {
    const mobile = html.split('mobileStandingsCard')[1 + (['d', 'e', 'f'].includes(teamId) ? 1 : 0)] ?? '';
    const row = mobile.split(`data-team-id="${teamId}"`)[1]?.split('</summary>')[0] ?? '';
    return text(row);
  };

  it('leads with the final placements, every place 待定 before the knockout is drawn', () => {
    const html = render(rrEntries);
    const placements = html.indexOf('最終名次');
    expect(placements).toBeGreaterThan(-1);
    const intro = html.indexOf('積分榜排名依序比較');
    expect(placements).toBeLessThan(intro);
    const block = html.slice(placements, intro);
    expect(text(block)).toContain('待定');
    expect(text(block)).not.toMatch(/隊[A-F]/);
  });

  it('labels each card row 已晉級／未晉級／待定 from the next stage and the whole stage', () => {
    const before = render(rrEntries);
    expect(badgeAfter(before, 'a')).toContain('待定');
    expect(badgeAfter(before, 'c')).toContain('待定');
    expect(badgeAfter(before, 'd')).toContain('待定');
    expect(badgeAfter(before, 'f')).toContain('待定');
    expect(before).toContain('前 1 名晉級');

    const after = render([...rrEntries, { stageId: 'ko', teamId: 'a', groupNo: null, seedInStage: 1 }, { stageId: 'ko', teamId: 'd', groupNo: null, seedInStage: 2 }]);
    expect(badgeAfter(after, 'a')).toContain('已晉級');
    expect(badgeAfter(after, 'b')).toContain('未晉級');
    expect(badgeAfter(after, 'd')).toContain('已晉級');
    expect(badgeAfter(after, 'e')).toContain('未晉級');
  });

  it('keeps a finished RR group pending until the other group completes', () => {
    const built = buildStageStandings({ manualRankings: [], stage: rr, matches, teams, entries: rrEntries });
    expect(built.tables[0].outstanding).toBe(0);
    expect(built.tables[0].advancement.get('c')).toBe('out');
    expect(built.provisional).toBe(true);
    const pending = render(rrEntries);
    expect(badgeAfter(pending, 'c')).toContain('待定');
    for (const surface of ['desktopStandings', 'mobileFullTable']) {
      const rows = pending.split(surface)[1]?.split('</tbody>')[0] ?? '';
      expect(rows.match(/>待定</g) ?? []).toHaveLength(3);
      expect(rows).not.toContain('未晉級');
    }

    const completed = matches.map((match) => match.status === 'pending'
      ? { ...match, scoreA: 13, scoreB: 1, status: 'done' as const }
      : match);
    expect(buildStageStandings({ manualRankings: [], stage: rr, matches: completed, teams, entries: rrEntries }).provisional).toBe(false);
    const html = renderToStaticMarkup(createElement(PublicStandings, {
      stages: [rr, ko], matches: completed, teams, entries: rrEntries,
    }));
    expect(badgeAfter(html, 'c')).toContain('未晉級');
    for (const surface of ['desktopStandings', 'mobileFullTable']) {
      const rows = html.split(surface)[1]?.split('</tbody>')[0] ?? '';
      expect(rows.match(/>未晉級</g) ?? []).toHaveLength(2);
    }
  });

  it('keeps the 名次／隊伍／賽／勝／分差 columns and the my-team markers', () => {
    const html = render(rrEntries);
    expect(text(html)).toContain('名次隊伍賽勝分差');
    expect(html).toContain('data-my-team-row');
    expect(html).toContain('data-team-id="a"');
  });
});

describe('PublicInfo (B8)', () => {
  const props = (overrides: Partial<PublicInfoProps> = {}): PublicInfoProps => ({
    dateLabel: '2026 年 10 月 10 日',
    venue: '迎風河濱滾球場',
    teamCount: 2,
    divisionNames: [],
    summaries: [],
    units: {},
    rosterTeams: [
      { id: 'a', name: '星谷 A', org: '雲羽滾球促進協會', divisionName: null, ...EMPTY_TEAM_STAFF, leader: '風虹君', member1: '風松君', member3: '海葉君' },
      { id: 'b', name: '星谷 B', org: null, divisionName: null, ...EMPTY_TEAM_STAFF },
    ],
    rosterDivisionPills: [],
    rosterGroupByDivision: false,
    ...overrides,
  });

  it('shows 隊職員名單 first and 賽事資訊 behind the switch, without 競賽規程', () => {
    const html = renderToStaticMarkup(createElement(PublicInfo, props()));
    expect(html).toMatch(/aria-pressed="true"[^>]*>隊職員名單/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>賽事資訊/);
    expect(html).not.toContain('競賽規程');
  });

  it('lists each team closed, with only the filled staff fields in its card', () => {
    const html = renderToStaticMarkup(createElement(PublicInfo, props()));
    const first = html.split('data-team-id="a"')[1]?.split('data-my-team-row')[0] ?? '';
    expect(html).toMatch(/aria-expanded="false"/);
    expect(text(first)).toContain('領隊風虹君');
    expect(text(first)).toContain('隊員風松君、海葉君');
    expect(text(first)).not.toContain('管理');
    expect(text(first)).not.toContain('教練');
    const second = html.split('data-team-id="b"')[1] ?? '';
    expect(text(second)).toContain('尚未提供這一隊的隊職員名單');
    expect(html).toContain('共 2 隊');
  });

  it('lists the tournament units in display order and skips empty categories', () => {
    const html = renderToStaticMarkup(createElement(PublicInfo, props({
      units: { sponsor: ['甲公司', '乙公司'], host: ['海風滾球協會'], supervisor: ['體育署'] },
    })));
    const event = text((html.split('id="public-info-event"')[1] ?? '').split('賽制摘要')[0]);
    expect(event).toContain('地點迎風河濱滾球場');
    expect(event).toContain('贊助單位甲公司、乙公司');
    expect(event.indexOf('指導單位')).toBeLessThan(event.indexOf('主辦單位'));
    expect(event.indexOf('主辦單位')).toBeLessThan(event.indexOf('贊助單位'));
    expect(event).not.toContain('承辦單位');
    expect(event).not.toContain('協辦單位');

    const none = text((renderToStaticMarkup(createElement(PublicInfo, props())).split('id="public-info-event"')[1] ?? '').split('賽制摘要')[0]);
    expect(none).not.toContain('單位');
  });

  it('links each division pill and marks the selected one', () => {
    const html = renderToStaticMarkup(createElement(PublicInfo, props({
      rosterDivisionPills: [
        { label: '全部 2', href: '/p/x?view=info', active: false },
        { label: '公開組 2', href: '/p/x?view=info&d=1', active: true },
      ],
    })));
    const selected = html.match(/<a[^>]*aria-current="page"[^>]*>([^<]*)<\/a>/);
    expect(selected?.[1]).toBe('公開組 2');
    expect(selected?.[0]).toContain('href="/p/x?view=info&amp;d=1"');
    expect(html).toMatch(/<a[^>]*href="\/p\/x\?view=info"[^>]*>全部 2<\/a>/);
  });
});

describe('PublicStandings Swiss rounds', () => {
  const stage: StageRecord = {
    id: 'swiss', divisionId: DIVISION, stageOrder: 1, name: '瑞士制',
    format: 'swiss', status: 'active',
    config: { ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_TIEBREAK_RULE, roundCount: 3, advanceCount: 1 },
  };
  const next: StageRecord = {
    ...stage, id: 'final', stageOrder: 2, name: '決賽', format: 'single_elim',
    config: defaultStageConfig('single_elim'), status: 'draft',
  };
  const teams = ['a', 'b', 'c', 'd'].map((id, i) => teamRecord(id, `隊${id}`, i + 1));
  const matches: MatchRecord[] = [
    ['a', 'b'], ['c', 'd'], ['a', 'c'], ['b', 'd'], ['a', 'd'], ['b', 'c'],
  ].map(([teamAId, teamBId], i) => ({
    ...rrMatch(`sw-${i}`, 1, teamAId, teamBId, [13, i + 1]),
    stageId: stage.id, groupNo: null, roundNo: Math.floor(i / 2) + 1,
    matchKey: `swiss:r${Math.floor(i / 2) + 1}:m${i % 2 + 1}`,
  }));

  it.each([
    { rounds: 1, provisional: true, out: 0 },
    { rounds: 3, provisional: false, out: 3 },
  ])('keeps four-team three-round Swiss advancement correct after $rounds played rounds', ({ rounds, provisional, out }) => {
    const played = matches.slice(0, rounds * 2);
    const standings = buildStageStandings({ manualRankings: [], stage, matches: played, teams, entries: [] });
    expect(standings.provisional).toBe(provisional);
    expect(standings.tables[0].outstanding).toBe(0);
    expect([...standings.tables[0].advancement.values()]).toContain('out');
    const html = renderToStaticMarkup(createElement(PublicStandings, {
      stages: [stage, next], matches: played, teams, entries: [],
    }));
    const mobileRows = html.split('mobileStandingsCard')[1]?.split('</tbody>')[0] ?? '';
    expect(mobileRows.match(/>未晉級</g) ?? []).toHaveLength(out);
    expect(mobileRows.match(/>待定</g) ?? []).toHaveLength(4 - out);
  });
});
