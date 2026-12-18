import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  buildStageSections,
  championshipSourceKey,
} from '@/app/(app)/t/[id]/bracket/model';
import { BracketTree, type BracketMatchNode } from '@/components/BracketTree';
import { GroupDoubleElimView } from '@/app/(app)/t/[id]/bracket/GroupDoubleElimView';
import { PublicBracket } from '@/app/p/[slug]/PublicBracket';
import { PrintBracketSheets } from '@/app/(app)/t/[id]/bracket/PrintBracketSheets';
import { buildMatchViews } from '@/app/(app)/t/[id]/schedule/model';
import { inOverdueWindow, overdueWindow } from '@/lib/ui/start-timing';
import { defaultStageConfig } from './config';
import type { MatchRecord, StageRecord } from './types';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

describe('bracket waiting status', () => {
  it('keeps unpaired Swiss reservation rows pending in private, public, and print brackets', () => {
    const swiss: StageRecord = {
      id: 'swiss-stage', divisionId: 'division-1', stageOrder: 1, name: '瑞士制',
      format: 'swiss', status: 'active',
      config: {
        format: 'swiss', pointsToWin: 13, roundCount: 3, advanceCount: null,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      },
    };
    const rows: MatchRecord[] = [
      {
        id: 'r1', stageId: swiss.id, matchKey: 'swiss:r1:m1', roundNo: 1, groupNo: null,
        teamAId: 'team-1', teamBId: 'team-2', scoreA: null, scoreB: null, matchNo: 1,
        courtNo: 1, scheduledAt: '2026-08-15T09:00:00+08:00', exactTime: true,
        conditional: false, status: 'pending',
      },
      ...[2, 3].map((roundNo) => ({
        id: `reserved-r${roundNo}`, stageId: swiss.id, matchKey: `swiss:r${roundNo}:m1`,
        roundNo, groupNo: null, teamAId: null, teamBId: null, scoreA: null, scoreB: null,
        matchNo: roundNo, courtNo: 1,
        scheduledAt: `2026-08-15T${roundNo === 2 ? '09:35' : '10:10'}:00+08:00`,
        exactTime: true, conditional: false, status: 'pending' as const,
      })),
    ];
    const sections = buildStageSections({
      stages: [swiss],
      matches: rows,
      teamNames: new Map([['team-1', '甲隊'], ['team-2', '乙隊']]),
      teamOrder: ['team-1', 'team-2'],
    });
    const section = sections[0];
    if (section?.kind !== 'swiss') throw new Error('expected a Swiss section');

    expect(section.rounds.map((round) => [round.pending, round.pairings.length])).toEqual([
      [false, 1], [true, 0], [true, 0],
    ]);

    const publicHtml = renderToStaticMarkup(createElement(PublicBracket, { basePath: '/p/sample',
      stages: [swiss], matches: rows, teams: [], entries: [],
    }));
    expect(publicHtml).toContain('等待前一輪結果後配對');
    expect(publicHtml).not.toContain('待定 vs 待定');

    const printHtml = renderToStaticMarkup(createElement(PrintBracketSheets, {
      sections,
      matches: rows,
      teams: [{ id: 'team-1', name: '甲隊' }, { id: 'team-2', name: '乙隊' }],
      tournamentName: '賽事',
      divisionName: '公開組',
      venue: null,
      eventDates: ['2026-08-15'],
    }));
    expect(printHtml).toContain('等待前一輪結果後配對');
    expect(printHtml).not.toContain('待定 vs 待定');
  });

  it('carries the same direct prerequisite explanation as result entry', () => {
    const stage: StageRecord = {
      id: 'stage-1', divisionId: 'division-1', stageOrder: 1, name: '決賽',
      format: 'single_elim', status: 'active',
      config: {
        format: 'single_elim', pointsToWin: 13,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 }, advanceCount: null,
      },
    };
    const match = (
      id: string,
      matchKey: string,
      teamAId: string | null,
      teamBId: string | null,
    ): MatchRecord => ({
      id, stageId: stage.id, matchKey,
      roundNo: matchKey.includes(':r2:') ? 2 : 1, groupNo: null,
      teamAId, teamBId, scoreA: null, scoreB: null,
      matchNo: null,
      courtNo: 1, scheduledAt: '2026-08-15T09:00:00+08:00', exactTime: true,
      conditional: false, status: 'pending',
    });
    const sections = buildStageSections({
      stages: [stage],
      matches: [
        { ...match('semi-1', 'se:r1:m1', 'team-1', 'team-2'), matchNo: 12 },
        { ...match('semi-2', 'se:r1:m2', 'team-3', 'team-4'), matchNo: 13 },
        match('final', 'se:r2:m1', null, null),
      ],
      teamNames: new Map([
        ['team-1', 'A'], ['team-2', 'B'], ['team-3', 'C'], ['team-4', 'D'],
      ]),
      teamOrder: ['team-1', 'team-2', 'team-3', 'team-4'],
    });

    expect(sections[0].kind).toBe('elimination');
    const final = sections[0].kind === 'elimination'
      ? sections[0].nodes.find((node) => node.key === 'se:r2:m1')
      : undefined;
    expect(final?.a.name).toBe('#12勝隊');
    expect(final?.b.name).toBe('#13勝隊');
    expect(final).not.toHaveProperty('waitingReason');
    if (sections[0].kind !== 'elimination') throw new Error('expected elimination section');
    const html = renderToStaticMarkup(createElement(BracketTree, {
      matches: sections[0].nodes,
      caption: '決賽賽程圖',
    }));
    expect(html).toContain('#12勝隊');
    expect(html).toContain('#13勝隊');
    expect(html).not.toContain('等待前置結果');

    // My-team backdrop: a concrete team carries its id, a placeholder does not.
    const semi = sections[0].nodes.find((node) => node.key === 'se:r1:m1');
    expect(semi?.a.teamId).toBe('team-1');
    expect(semi?.b.teamId).toBe('team-2');
    expect(final?.a).not.toHaveProperty('teamId');
    expect(html).toMatch(/<rect data-team-id="team-1"[^>]*fill="none"[^>]*aria-hidden="true"/);
    expect(html.match(/<rect data-team-id=/g)).toHaveLength(4);
  });

  it('names unfinished matches from the preceding qualifier stage', () => {
    const qualifying: StageRecord = {
      id: 'qualifying', divisionId: 'division-1', stageOrder: 1, name: '預賽',
      format: 'round_robin', status: 'active',
      config: {
        format: 'round_robin', pointsToWin: 13, groupCount: 1, advanceCount: 2,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      },
    };
    const final: StageRecord = {
      id: 'final', divisionId: 'division-1', stageOrder: 2, name: '決賽',
      format: 'single_elim', status: 'draft',
      config: {
        format: 'single_elim', pointsToWin: 13, advanceCount: null,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      },
    };
    const base: Omit<MatchRecord, 'id' | 'stageId' | 'matchKey' | 'groupNo'> = {
      roundNo: 1, teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: null,
      courtNo: 1, scheduledAt: '2026-08-15T09:00:00+08:00', exactTime: true,
      conditional: false, status: 'pending',
    };
    const prior: MatchRecord = {
      ...base, id: 'prior', stageId: qualifying.id, matchKey: 'rr:g1:r1:m1',
      groupNo: 1, teamAId: 'team-1', teamBId: 'team-2',
    };
    const target: MatchRecord = {
      ...base, id: 'target', stageId: final.id, matchKey: 'se:r1:m1', groupNo: null,
    };
    const sections = buildStageSections({
      stages: [qualifying, final],
      matches: [prior, target],
      teamNames: new Map([['team-1', 'A'], ['team-2', 'B']]),
      teamOrder: ['team-1', 'team-2'],
    });
    const finalSection = sections.find((section) => section.stage.id === final.id);
    const node = finalSection?.kind === 'elimination' ? finalSection.nodes[0] : undefined;

    expect(node?.a.name).toBe('「預賽」第 1 名');
  });
});

describe('group double-elimination bracket model', () => {
  it('keeps each group bracket and its placements independent', () => {
    const stage: StageRecord = {
      id: 'gde-stage',
      divisionId: 'division-1',
      stageOrder: 2,
      name: '分組雙敗',
      format: 'group_double_elim',
      status: 'active',
      config: {
        format: 'group_double_elim',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
        groupCount: 2,
        groupMethod: 'seed',
        sameUnit: 'separate',
        placementRule: 'band',
        placementScope: 2,
        tieMode: 'playoff',
        advanceCount: 2,
      },
    };
    const firstStage: StageRecord = {
      id: 'first-groups',
      divisionId: stage.divisionId,
      stageOrder: 1,
      name: '預賽分組',
      format: 'round_robin',
      config: { ...defaultStageConfig('round_robin'), groupCount: 4 },
      status: 'active',
    };
    const finalStage: StageRecord = {
      id: 'final-stage',
      divisionId: stage.divisionId,
      stageOrder: 3,
      name: '單敗決賽',
      format: 'single_elim',
      config: defaultStageConfig('single_elim'),
      status: 'draft',
    };
    const match = (groupNo: number, teamAId: string, teamBId: string, scoreA: number | null): MatchRecord => ({
      id: `g${groupNo}-match`,
      stageId: stage.id,
      matchKey: `gde:g${groupNo}:wb:r1:m1`,
      roundNo: 1,
      groupNo,
      teamAId,
      teamBId,
      scoreA,
      scoreB: scoreA === null ? null : scoreA === 13 ? 5 : 13,
      matchNo: groupNo,
      courtNo: groupNo,
      scheduledAt: '2026-09-27T09:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: scoreA === null ? 'pending' : 'done',
    });
    const seeds = [
      { teamId: 'a1', seedInStage: 1, teamNo: 1, group: 1 },
      { teamId: 'a2', seedInStage: 2, teamNo: 2, group: 1 },
      { teamId: 'b1', seedInStage: 3, teamNo: 3, group: 2 },
      { teamId: 'b2', seedInStage: 4, teamNo: 4, group: 2 },
    ];
    const matches = [match(1, 'a1', 'a2', 13), match(2, 'b1', 'b2', null)];
    const teams = [
      { id: 'a1', divisionId: 'division-1', name: 'A 隊', org: null, seed: 1, teamNo: 1, ...EMPTY_TEAM_STAFF },
      { id: 'a2', divisionId: 'division-1', name: 'B 隊', org: null, seed: 2, teamNo: 2, ...EMPTY_TEAM_STAFF },
      { id: 'b1', divisionId: 'division-1', name: 'C 隊', org: null, seed: 3, teamNo: 3, ...EMPTY_TEAM_STAFF },
      { id: 'b2', divisionId: 'division-1', name: 'D 隊', org: null, seed: 4, teamNo: 4, ...EMPTY_TEAM_STAFF },
    ];
    const entries = seeds.map((seed) => ({
      stageId: stage.id,
      teamId: seed.teamId,
      groupNo: seed.group,
      seedInStage: seed.seedInStage,
    }));
    const sections = buildStageSections({
      stages: [firstStage, stage, finalStage],
      matches,
      teamNames: new Map([['a1', 'A 隊'], ['a2', 'B 隊'], ['b1', 'C 隊'], ['b2', 'D 隊']]),
      teamOrder: ['a1', 'a2', 'b1', 'b2'],
      placementSeedsByStage: new Map([[stage.id, seeds]]),
    });

    const groupedSection = sections.find((section) => section.stage.id === stage.id);
    expect(groupedSection?.kind).toBe('group_double_elim');
    if (groupedSection?.kind !== 'group_double_elim') throw new Error('expected grouped brackets');

    expect(groupedSection.groups).toHaveLength(2);
    expect(groupedSection.groups.map((group) => group.nodes.map((node) => node.key))).toEqual([
      ['gde:g1:wb:r1:m1'],
      ['gde:g2:wb:r1:m1'],
    ]);
    expect(groupedSection.groups[0]).toMatchObject({
      label: 'E',
      entrantCount: 2,
      advanceCount: 1,
      placements: [
        { rank: 1, team: { id: 'a1', name: 'A 隊' }, source: '勝部冠軍', advances: true },
        { rank: 2, team: { id: 'a2', name: 'B 隊' }, source: '敗部冠軍', advances: false },
      ],
    });
    expect(groupedSection.groups[1]?.placements.every((placement) => placement.team === null)).toBe(true);

    const html = renderToStaticMarkup(createElement(GroupDoubleElimView, {
      stageId: stage.id,
      groups: groupedSection.groups,
      stageName: stage.name,
    }));
    expect(html).toContain('組內名次');
    expect(html).toContain('沒有冠軍賽');
    expect(html).toContain('分組冠軍列第 1 名、分組亞軍列第 2 名');
    expect(html).toContain('A 隊');
    expect(html).toContain('待定');
    // The phone cards carry the team id so the public board can mark "my team".
    expect(html).toMatch(/<div class="[^"]*mobileMatch[^"]*" data-my-team-row="true">/);
    expect(html).toContain('<span data-team-id="a1">A 隊</span>');

    const publicHtml = renderToStaticMarkup(createElement(PublicBracket, { basePath: '/p/sample',
      stages: [firstStage, stage, finalStage],
      matches,
      teams,
      entries,
    }));
    expect(publicHtml).toContain('E 組');
    expect(publicHtml).toContain('F 組');
    expect(publicHtml).toContain('組內名次');
    expect(publicHtml).toContain('A 隊');
    expect(publicHtml).toContain('依輪次排列的對戰');
    expect(publicHtml).toContain('分組冠軍列第 1 名、分組亞軍列第 2 名');

    const printHtml = renderToStaticMarkup(createElement(PrintBracketSheets, {
      sections: [groupedSection],
      matches,
      teams,
      tournamentName: '秋季公開賽',
      divisionName: '公開組',
      venue: '天母運動公園',
      eventDates: ['2026-09-27'],
    }));
    expect(printHtml.match(/data-print-page=""/g)).toHaveLength(1);
    expect(printHtml).toContain('data-columns="2"');
    expect(printHtml).toContain('E 組');
    expect(printHtml).toContain('#1 · 09:00 · 場地 1');
    expect(printHtml).toContain('#2 · 09:00 · 場地 2');
    expect(printHtml).toContain('分組冠軍');
    expect(printHtml).toContain('分組亞軍');
    expect(printHtml).toContain('不打冠軍賽');
    expect(printHtml).toContain('F 組');
  });
});

describe('bracket champion terminal', () => {
  const stage: StageRecord = {
    id: 'stage-1', divisionId: 'division-1', stageOrder: 1, name: '決賽',
    format: 'single_elim', status: 'active',
    config: {
      format: 'single_elim', pointsToWin: 13, placementScope: 2,
      time: { mode: 'timed', minutes: 30, bufferMinutes: 5 }, advanceCount: null,
    },
  };

  const match = (
    id: string,
    matchKey: string,
    teamAId: string | null,
    teamBId: string | null,
    scoreA: number | null = null,
    scoreB: number | null = null,
  ): MatchRecord => ({
    id, stageId: stage.id, matchKey,
    roundNo: matchKey.includes(':r2:') ? 2 : 1, groupNo: null,
    teamAId, teamBId, scoreA, scoreB,
    matchNo: null,
    courtNo: 1, scheduledAt: '2026-08-15T09:00:00+08:00', exactTime: true,
    conditional: false, status: scoreA === null ? 'pending' : 'done',
  });

  const teamNames = new Map([
    ['team-1', '甲隊'], ['team-2', '乙隊'], ['team-3', '丙隊'], ['team-4', '丁隊'],
  ]);

  it('renders 冠軍／待定 as a real endpoint while the final is unresolved', () => {
    const sections = buildStageSections({
      stages: [stage],
      matches: [
        match('semi-1', 'se:r1:m1', 'team-1', 'team-4'),
        match('semi-2', 'se:r1:m2', 'team-2', 'team-3'),
        match('final', 'se:r2:m1', null, null),
      ],
      teamNames,
      teamOrder: [...teamNames.keys()],
    });
    const section = sections[0];
    if (section.kind !== 'elimination') throw new Error('expected elimination section');

    expect(section.champion).toBeNull();
    expect(section.championSourceKey).toBe('se:r2:m1');

    const html = renderToStaticMarkup(createElement(BracketTree, {
      matches: section.nodes,
      caption: '決賽賽程圖',
      champion: { sourceKey: section.championSourceKey!, name: null },
    }));

    expect(html).toContain('bracket-champion-connector');
    expect(html).toContain('冠軍');
    expect(html).not.toContain('第一名');
    expect(html).toContain('待定');
    expect(html).toContain('aria-label="決賽賽程圖，冠軍：待定"');
  });

  it('uses authoritative rank 1 for the completed champion endpoint', () => {
    const sections = buildStageSections({
      stages: [stage],
      matches: [
        match('semi-1', 'se:r1:m1', 'team-1', 'team-4', 13, 5),
        match('semi-2', 'se:r1:m2', 'team-2', 'team-3', 13, 7),
        match('final', 'se:r2:m1', 'team-1', 'team-2', 13, 9),
      ],
      teamNames,
      teamOrder: [...teamNames.keys()],
    });
    const section = sections[0];
    if (section.kind !== 'elimination') throw new Error('expected elimination section');

    expect(section.champion).toEqual({ id: 'team-1', name: '甲隊' });
    expect(section.championSourceKey).toBe('se:r2:m1');
    if (section.champion === null) throw new Error('expected champion');

    const html = renderToStaticMarkup(createElement(BracketTree, {
      matches: section.nodes,
      caption: '決賽賽程圖',
      champion: { sourceKey: section.championSourceKey!, name: section.champion.name },
    }));

    expect(html).toContain('bracket-champion--decided');
    expect(html).toContain('甲隊');
    expect(html).toContain('aria-label="決賽賽程圖，冠軍：甲隊"');
  });

  it('anchors reset brackets to GF2 until it is void, then to the deciding GF1', () => {
    const keys = ['de:wb:r2:m1', 'de:lb:r2:m1', 'de:gf:1', 'de:gf:2'];

    expect(championshipSourceKey(keys, new Set(), null)).toBe('de:gf:2');
    expect(championshipSourceKey(keys, new Set(['de:gf:2']), 'de:gf:1')).toBe('de:gf:1');
    expect(
      championshipSourceKey(['de:wb:r1:m1'], new Set(), 'de:wb:r1:m1'),
    ).toBe('de:wb:r1:m1');
  });

  it('keeps the highlighted route on authoritative rank 1 after a placement match', () => {
    const placementStage: StageRecord = {
      ...stage,
      config: { ...stage.config, placementScope: 4 },
    };
    const placement = {
      ...match('third-place', 'pl:p3-4', 'team-4', 'team-3', 7, 13),
      roundNo: 2,
    };
    const sections = buildStageSections({
      stages: [placementStage],
      matches: [
        match('semi-1', 'se:r1:m1', 'team-1', 'team-4', 13, 5),
        match('semi-2', 'se:r1:m2', 'team-2', 'team-3', 13, 7),
        placement,
        match('final', 'se:r2:m1', 'team-1', 'team-2', 13, 9),
      ],
      teamNames,
      teamOrder: [...teamNames.keys()],
    });
    const section = sections[0];
    if (section.kind !== 'elimination') throw new Error('expected elimination section');

    expect(section.champion?.id).toBe('team-1');
    expect(
      section.nodes.filter((node) => node.highlighted).map((node) => node.key),
    ).toEqual(['se:r1:m1', 'se:r2:m1']);
  });
});


describe('bracket start timing markup', () => {
  const node: BracketMatchNode = {
    key: 'se:r1:m1', matchNo: 1,
    a: { name: '甲隊', score: null, won: false, empty: false },
    b: { name: '乙隊', score: null, won: false, empty: false },
    highlighted: false, conditional: true, status: 'live',
    time: '10:00', court: '場地 2', actualClock: '10:06', timing: 'late',
  };
  function renderNode(overrides: Partial<BracketMatchNode> = {}) {
    return renderToStaticMarkup(createElement(BracketTree, { caption: '決賽', matches: [{ ...node, ...overrides }] }));
  }

  it('keeps scheduled meta and node title alongside isolated actual meta without resizing', () => {
    const html = renderNode();
    expect(html).toContain('<title>10:00 · 場地 2</title>');
    expect(html).toMatch(/<text[^>]*data-start-timing-scheduled="hidden"[^>]*>(?:<title>[^<]*<\/title>)?10:00 · 場地 2<\/text>/);
    expect(html).toMatch(/<text[^>]*data-start-timing="true"[^>]*>(?:<title>[^<]*<\/title>)?實際 10:06 · 場地 2<\/text>/);
    expect(html).toMatch(/<foreignObject[^>]*width="216" height="24">/);
    const status = html.slice(html.indexOf('class="bracket-node-status"'));
    expect(status.indexOf('進行中')).toBeLessThan(status.indexOf('延遲開賽'));
    expect(status.indexOf('延遲開賽')).toBeLessThan(status.indexOf('條件場次'));
    expect(status).toMatch(/<span data-start-timing="true"><span/);
    expect(html).not.toContain('lucide-play');
  });

  it.each([null, undefined])('keeps scheduled meta visible without an actual clock (%s)', (actualClock) => {
    const html = renderNode({ actualClock, timing: null });
    expect(html).toContain('data-start-timing-scheduled="visible"');
    expect(html).not.toContain('data-start-timing="true"');
    expect(html).not.toContain('實際');
  });

  it('shows approximate scheduled and actual clocks without a timing label', () => {
    const html = renderNode({ time: '約 10:00', timing: null });
    expect(html).toContain('<title>約 10:00 · 場地 2</title>');
    expect(html).toContain('實際 10:06 · 場地 2');
    expect(html).not.toContain('延遲開賽');
  });

  it('truncates both SVG meta lines and confines the status row to one line', () => {
    const court = '非常長的場地名稱'.repeat(10);
    const html = renderNode({ court });
    expect(html).toContain(`<title>10:00 · ${court}</title>`);
    expect(html).toMatch(/data-start-timing-scheduled="hidden"[^>]*>(?:<title>[^<]*<\/title>)?10:00 · [^<]*…<\/text>/);
    expect(html).toMatch(/data-start-timing="true"[^>]*>(?:<title>[^<]*<\/title>)?實際 10:06 · [^<]*…<\/text>/);
    const css = readFileSync(new URL('../../components/BracketTree.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.bracket-node-status \{[^}]*overflow: hidden;[^}]*white-space: nowrap;/);
    expect(css).toContain('text-overflow: ellipsis');
    expect(html).toContain('條件場次');
  });

  it.each([
    ['early', '提早開賽'], ['late', '延遲開賽'], ['overdue', '已過預定時間'],
  ] as const)('renders %s on the group SVG and mobile card from node props', (timing, label) => {
    const groupNode = { ...node, key: 'gde:g1:wb:r1:m1', timing };
    const render = (actualClock: string | null, startTiming: typeof timing | null) => renderToStaticMarkup(createElement(GroupDoubleElimView, {
      stageId: 'group-stage', stageName: '分組雙敗',
      groups: [{ groupNo: 1, label: 'A', entrantCount: 2, advanceCount: 1, champion: null, placements: [], nodes: [{ ...groupNode, actualClock, timing: startTiming }] }],
    }));
    const html = render('10:06', timing);
    expect(html.match(new RegExp(label, 'g'))).toHaveLength(2);
    expect(html).toContain('實際 10:06 · 場地 2');
    expect(html).toMatch(/<span data-start-timing="true"[^>]*> · <svg[^>]*width="12"[^>]*height="12"[^>]*class="[^"]*lucide-play/);
    const mobile = html.slice(html.indexOf('依輪次排列的對戰'));
    expect(mobile.indexOf('進行中')).toBeLessThan(mobile.indexOf(label));
    expect(mobile.indexOf(label)).toBeLessThan(mobile.indexOf('若需要才打'));
    expect(mobile).toMatch(/<span data-start-timing="true"><span/);
    const absent = render(null, null);
    expect(absent).not.toContain('data-start-timing="true"');
    expect(absent).not.toContain('實際');
    const approximate = render('10:06', null);
    expect(approximate).toContain('實際 10:06');
    expect(approximate).not.toContain(label);
  });
});

describe('P4 bracket overdue intervals', () => {
  const formats = [
    ['single_elim', 'se:r1:m1'], ['double_elim', 'de:wb:r1:m1'],
    ['group_double_elim', 'gde:g1:wb:r1:m1'], ['round_robin', 'rr:g1:r1:m1'],
    ['swiss', 'swiss:r1:m1'],
  ] as const;
  it.each(formats)('%s carries the same mandatory interval as schedule across both boundaries', (format, key) => {
    const stage: StageRecord = { id: 'interval-stage', divisionId: 'division-1', stageOrder: 1,
      name: '時間區間', format, config: defaultStageConfig(format), status: 'active' };
    const target: MatchRecord = { id: 'interval-match', stageId: stage.id, matchKey: key, roundNo: 1,
      groupNo: 1, teamAId: 'a', teamBId: 'b', scoreA: null, scoreB: null, matchNo: 1,
      courtNo: 1, scheduledAt: '2026-10-03T23:58:00+08:00', exactTime: true,
      conditional: false, status: 'pending' };
    const teamNames = new Map([['a', '甲隊'], ['b', '乙隊']]);
    for (const timestamp of ['2026-10-03T23:57:59.999+08:00', '2026-10-03T23:58:00+08:00',
      '2026-10-03T23:58:00.001+08:00', '2026-10-03T23:59:59.999+08:00', '2026-10-04T00:00:00+08:00']) {
      const now = new Date(timestamp);
      const [schedule] = buildMatchViews({ stages: [stage], matches: [target], teamNames,
        eventDate: '2026-10-03', conflictRefs: new Set() }, now);
      const [section] = buildStageSections({ stages: [stage], matches: [target], teamNames,
        teamOrder: ['a', 'b'] }, now);
      const displays = section.kind === 'elimination' ? section.nodes
        : section.kind === 'group_double_elim' ? section.groups.flatMap((group) => group.nodes)
          : section.kind === 'swiss' ? section.rounds.flatMap((round) => round.pairings)
            : section.kind === 'round_robin' ? section.tables.flatMap((table) =>
              [...table.cells.values()].flatMap((cells) => [...cells.values()])) : [];
      expect(displays.length).toBe(format === 'round_robin' ? 2 : 1);
      const window = overdueWindow({ ...target, actualStartedAt: null,
        startable: schedule.availability.kind === 'ready', now });
      expect(window).not.toBeNull();
      expect(schedule.overdueWindow).toEqual(window);
      for (const display of displays) {
        expect(display.overdueWindow).toEqual(schedule.overdueWindow);
        expect(display.timing).toBe(schedule.timing);
        expect(inOverdueWindow(display.overdueWindow ?? null, now.getTime())).toBe(display.timing === 'overdue');
      }
    }
  });
});

describe('BracketTree drawing rules (issue 188, issue 189, issue 193)', () => {
  const won: BracketMatchNode = {
    key: 'se:r1:m1', matchNo: 1,
    a: { name: '甲隊', score: 13, won: true, empty: false },
    b: { name: '乙隊', score: 7, won: false, empty: false },
    highlighted: false, conditional: false, status: 'done',
  };

  it('marks the loser of a decided match and leaves the winner plain', () => {
    const html = renderToStaticMarkup(createElement(BracketTree, { caption: '決賽', matches: [won] }));
    expect(html).toMatch(/<text[^>]*class="bracket-node-name bracket-node-name--winner"[^>]*>甲隊/);
    expect(html).toMatch(/<text[^>]*class="bracket-node-name bracket-node-name--loser"[^>]*>乙隊/);
    expect(html).not.toMatch(/line-through/);
  });

  it('takes the round headings and region names from the caller', () => {
    const html = renderToStaticMarkup(createElement(BracketTree, {
      caption: '小組賽',
      matches: [won],
      roundHeading: () => '8 強',
      regionNames: { winners: '勝部', losers: '敗部' },
    }));
    expect(html).toContain('>8 強<');
    expect(html).toContain('>勝部<');
    expect(html).not.toContain('冠軍路徑');
    expect(html).not.toContain('第 1 輪');
  });

  it('keeps the footnote out of the scrolling container so it is never clipped', () => {
    const html = renderToStaticMarkup(createElement(BracketTree, { caption: '決賽', matches: [won], footnote: '說明文字' }));
    const scroll = html.match(/<div[^>]*bracket-scroll[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
    expect(scroll).toContain('<svg');
    expect(scroll).not.toContain('說明文字');
    expect(html).toContain('說明文字');
  });

  it('names the top endpoint 冠軍 in the accessible name and the title', () => {
    const html = renderToStaticMarkup(createElement(BracketTree, {
      caption: '決賽賽程圖', matches: [won], champion: { sourceKey: 'se:r1:m1', name: '甲隊' },
    }));
    expect(html).toContain('aria-label="決賽賽程圖，冠軍：甲隊"');
    expect(html).toContain('<title>冠軍：甲隊</title>');
  });
});

