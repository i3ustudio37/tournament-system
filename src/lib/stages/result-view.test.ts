import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { FinalPlacementsBlock } from '@/app/(app)/t/[id]/standings/FinalPlacementsBlock';
import { PublicStandings } from '@/app/p/[slug]/PublicStandings';
import type { EliminationPlacements, StageFormat } from '@/lib/engine';
import type { MatchRecord, StageRecord } from './types';
import { defaultStageConfig } from './config';

import {
  classifyResultView,
  pendingPlacementMatchLabels,
  resultViewLabel,
} from './result-view';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';

describe('result view semantics', () => {
  it.each([
    [['round_robin'], 'standings', '積分榜'],
    [['swiss'], 'standings', '積分榜'],
    [['single_elim'], 'placements', '最終名次'],
    [['double_elim'], 'placements', '最終名次'],
    [['group_double_elim'], 'placements', '最終名次'],
    [['round_robin', 'single_elim'], 'mixed', '比賽結果'],
  ] as const)('classifies %j as %s', (formats, kind, label) => {
    expect(classifyResultView(formats satisfies readonly StageFormat[])).toBe(kind);
    expect(resultViewLabel(kind)).toBe(label);
  });

  it('renders decided places and keeps every unresolved place explicitly pending', () => {
    const placements: EliminationPlacements = {
      scope: 4,
      complete: false,
      placements: [
        { rank: 1, teamId: 'alpha', decidedBy: 'se:r2:m1' },
        { rank: 2, teamId: 'beta', decidedBy: 'se:r2:m1' },
        { rank: 3, teamId: null, decidedBy: null },
        { rank: 4, teamId: null, decidedBy: null },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(FinalPlacementsBlock, {
        stageName: '決賽',
        stageId: 'final-stage',
        placements,
        scope: 4,
        teamNames: new Map([
          ['alpha', '紅隊'],
          ['beta', '藍隊'],
        ]),
        outstanding: 1,
        pendingMatchLabels: ['季軍賽'],
      }),
    );

    expect(html).toContain('決賽最終名次');
    expect(html).toContain('紅隊');
    expect(html).toContain('第 2 輪 第 1 場');
    expect(html).toContain('尚有 1 場比賽未完成');
    expect(html).toContain('仍需完成名次戰：季軍賽');
    expect(html.match(/>待定</g)).toHaveLength(2);
    expect(html.match(/background:var\(--accent-soft\)/g)).toHaveLength(1);
    expect(html).not.toContain('積分榜');
  });

  it('fails closed with pending rows when the authoritative placement graph is unavailable', () => {
    const html = renderToStaticMarkup(
      createElement(FinalPlacementsBlock, {
        stageName: '淘汰賽',
        stageId: 'elimination-stage',
        placements: null,
        scope: 2,
        teamNames: new Map(),
        outstanding: 2,
      }),
    );

    expect(html.match(/>待定</g)).toHaveLength(2);
    expect(html).toContain('名次資料尚待賽程圖確認');
  });

  it.each([
    ['double_elim', '3–4名賽'],
    ['single_elim', '季軍賽'],
  ] as const)('renders legacy placement sources using the %s label', (stageFormat, label) => {
    const props = {
      organizerStyle: true,
      stageName: '決賽',
      stageId: 'final-stage',
      stageFormat,
      placements: {
        scope: 4 as const,
        complete: true,
        placements: [
          { rank: 3 as const, teamId: 'alpha', decidedBy: 'pl:p3-4', group: 1 },
          { rank: 4 as const, teamId: 'beta', decidedBy: 'pl:p3-4', group: 1 },
        ],
      },
      scope: 4 as const,
      teamNames: new Map([['alpha', '紅隊'], ['beta', '藍隊']]),
      outstanding: 0,
    };

    const html = renderToStaticMarkup(createElement(FinalPlacementsBlock, props));
    const grouped = renderToStaticMarkup(createElement(FinalPlacementsBlock, { ...props, groupCount: 2 }));
    expect(html.split(`>${label}<`)).toHaveLength(3);
    expect(grouped.split(`>${label}<`)).toHaveLength(3);
  });

  it('keeps grouped final placement labels in a single rank element', () => {
    const html = renderToStaticMarkup(
      createElement(FinalPlacementsBlock, {
        stageName: '分組決賽',
        stageId: 'grouped-final-stage',
        placements: {
          scope: 2,
          complete: true,
          placements: [
            { group: 1, rank: 2, teamId: 'alpha', decidedBy: 'gde:g1:lb:r1:m1' },
            { group: 1, rank: 2, teamId: 'beta', decidedBy: 'gde:g1:lb:r1:m1' },
          ],
        },
        scope: 2,
        groupCount: 2,
        teamNames: new Map([
          ['alpha', '紅隊'],
          ['beta', '藍隊'],
        ]),
        outstanding: 0,
      }),
    );

    expect(html.match(/<span class="[^"]+">並列第 2 名<\/span>/g)).toHaveLength(2);
    expect(html).toContain('calc(var(--space-16) * 1.5)');
  });

  it('can reserve the public page accent for its live indicator', () => {
    const html = renderToStaticMarkup(
      createElement(FinalPlacementsBlock, {
        stageName: '決賽',
        stageId: 'final-stage',
        placements: {
          scope: 2,
          complete: true,
          placements: [
            { rank: 1, teamId: 'alpha', decidedBy: 'se:r1:m1' },
            { rank: 2, teamId: 'beta', decidedBy: 'se:r1:m1' },
          ],
        },
        scope: 2,
        teamNames: new Map([
          ['alpha', '紅隊'],
          ['beta', '藍隊'],
        ]),
        outstanding: 0,
        highlightLeader: false,
      }),
    );

    expect(html).toContain('紅隊');
    expect(html).not.toContain('background:var(--accent-soft)');
  });

  it('projects an elimination stage publicly as final places, never as a points table', () => {
    const stage: StageRecord = {
      id: 'final',
      divisionId: 'division',
      stageOrder: 1,
      name: '決賽',
      format: 'single_elim',
      status: 'active',
      config: {
        format: 'single_elim',
        pointsToWin: 13,
        placementScope: 2,
        advanceCount: null,
        time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
      },
    };
    const match = (
      id: string,
      matchKey: string,
      teamAId: string | null,
      teamBId: string | null,
    ): MatchRecord => ({
      id,
      stageId: stage.id,
      matchKey,
      roundNo: matchKey.includes(':r2:') ? 2 : 1,
      groupNo: null,
      teamAId,
      teamBId,
      scoreA: null,
      scoreB: null,
      matchNo: null,
      courtNo: 1,
      scheduledAt: '2026-09-21T09:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: 'pending',
    });

    const html = renderToStaticMarkup(
      createElement(PublicStandings, {
        stages: [stage],
        matches: [
          match('semi-1', 'se:r1:m1', 'a', 'd'),
          match('semi-2', 'se:r1:m2', 'b', 'c'),
          match('final', 'se:r2:m1', null, null),
        ],
        teams: [
          { id: 'a', divisionId: 'division', name: '甲隊', org: null, seed: 1, teamNo: 1, ...EMPTY_TEAM_STAFF },
          { id: 'b', divisionId: 'division', name: '乙隊', org: null, seed: 2, teamNo: 2, ...EMPTY_TEAM_STAFF },
          { id: 'c', divisionId: 'division', name: '丙隊', org: null, seed: 3, teamNo: 3, ...EMPTY_TEAM_STAFF },
          { id: 'd', divisionId: 'division', name: '丁隊', org: null, seed: 4, teamNo: 4, ...EMPTY_TEAM_STAFF },
        ],
        entries: [],
      }),
    );

    expect(html).toContain('最終名次');
    expect(html).toContain('待定');
    expect(html).not.toContain('積分榜');
    expect(html).toContain('最後階段');

    // #48: a knockout with a stage after it is not the last stage.
    const next: StageRecord = {
      ...stage,
      id: 'next',
      stageOrder: 2,
      name: '名次賽',
      format: 'round_robin',
      config: defaultStageConfig('round_robin'),
    };
    const withNext = renderToStaticMarkup(
      createElement(PublicStandings, {
        stages: [{ ...stage, config: { ...stage.config, advanceCount: 2 } }, next],
        matches: [
          match('semi-1', 'se:r1:m1', 'a', 'd'),
          match('semi-2', 'se:r1:m2', 'b', 'c'),
          match('final', 'se:r2:m1', null, null),
        ],
        teams: [
          { id: 'a', divisionId: 'division', name: '甲隊', org: null, seed: 1, teamNo: 1, ...EMPTY_TEAM_STAFF },
          { id: 'b', divisionId: 'division', name: '乙隊', org: null, seed: 2, teamNo: 2, ...EMPTY_TEAM_STAFF },
          { id: 'c', divisionId: 'division', name: '丙隊', org: null, seed: 3, teamNo: 3, ...EMPTY_TEAM_STAFF },
          { id: 'd', divisionId: 'division', name: '丁隊', org: null, seed: 4, teamNo: 4, ...EMPTY_TEAM_STAFF },
        ],
        entries: [],
      }),
    );
    expect(withNext).toContain('最終名次');
    expect(withNext).not.toContain('最後階段');
  });

  it('includes unresolved grouped double-elimination placement matches', () => {
    const match = (matchKey: string): MatchRecord => ({
      id: matchKey,
      stageId: 'stage',
      matchKey,
      roundNo: 1,
      groupNo: 1,
      teamAId: 'alpha',
      teamBId: 'beta',
      scoreA: null,
      scoreB: null,
      matchNo: 1,
      courtNo: 1,
      scheduledAt: '2026-09-21T09:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: 'pending',
    });

    expect(
      pendingPlacementMatchLabels(
        [match('gde:g1:pl:p3-4'), match('gde:g2:wb:r1:m1')],
        new Set(),
      ),
    ).toEqual(['場次 1 · A 組 3–4名賽']);
  });

  it('continues group letters in public standings after earlier round-robin groups', () => {
    const first: StageRecord = {
      id: 'first-groups', divisionId: 'division', stageOrder: 1, name: '預賽分組',
      format: 'round_robin', status: 'active',
      config: { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 4 },
    };
    const grouped: StageRecord = {
      id: 'grouped-final', divisionId: 'division', stageOrder: 2, name: '分組雙敗',
      format: 'group_double_elim', status: 'active',
      config: { ...defaultStageConfig('group_double_elim'), groupCount: 2, advanceCount: 2 },
    };
    const matches = [1, 2].map((groupNo): MatchRecord => ({
      id: `g${groupNo}`,
      stageId: grouped.id,
      matchKey: `gde:g${groupNo}:wb:r1:m1`,
      roundNo: 1,
      groupNo,
      teamAId: `team-${groupNo}-a`,
      teamBId: `team-${groupNo}-b`,
      scoreA: null,
      scoreB: null,
      matchNo: 30 + groupNo,
      courtNo: 1,
      scheduledAt: '2026-09-28T09:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: 'pending',
    }));
    const html = renderToStaticMarkup(createElement(PublicStandings, {
      stages: [first, grouped],
      matches,
      teams: [1, 2].flatMap((groupNo) => ['a', 'b'].map((side, index) => ({
        id: `team-${groupNo}-${side}`,
        divisionId: 'division',
        name: `第 ${groupNo} 組隊伍 ${index + 1}`,
        org: null,
        seed: groupNo * 2 + index,
        teamNo: groupNo * 2 + index,
        ...EMPTY_TEAM_STAFF,
      }))),
      entries: [],
    }));

    expect(html).toContain('E 組');
    expect(html).toContain('F 組');
  });
});
