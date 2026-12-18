import { describe, expect, it } from 'vitest';

import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  type GeneratedBracket,
  type StageConfig,
  type Team,
} from '@/lib/engine';
import { previewEliminationPlacements } from '@/lib/engine/elimination';

import { defaultStageConfig } from './config';
import { deriveOverallPlacements } from './overall';
import { planStagePropagation, resolveStagePlacements, resolveStageRanking } from './propagate';
import { stageRankingPreview } from './ranking-preview';
import { countOutstanding } from './results';
import { matchRef } from './schedule';
import type { MatchRecord, StageRecord } from './types';

function teamsFor(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `team-${index + 1}`, name: `隊伍 ${index + 1}`, seed: index + 1, teamNo: index + 1,
  }));
}

function play(config: StageConfig, teams: Team[], order = 1) {
  const stage: StageRecord = {
    id: `stage-${order}`, stageOrder: order, divisionId: 'division',
    name: `階段 ${order}`, format: config.format, config, status: 'active',
  };
  const generator = {
    single_elim: generateSingleElimination,
    double_elim: generateDoubleElimination,
    group_double_elim: generateGroupDoubleElimination,
  } as const;
  if (config.format !== 'single_elim' && config.format !== 'double_elim' && config.format !== 'group_double_elim') {
    throw new Error('Expected elimination fixture');
  }
  const bracket: GeneratedBracket = generator[config.format](teams, config);
  const entries = bracket.placementSeeds!.map(({ teamId, group, seedInStage }) => ({
    stageId: stage.id, teamId, groupNo: group ?? null, seedInStage,
  }));
  let matches = bracket.matches.map((match, index): MatchRecord => {
    const bye = match.a.kind === 'bye' || match.b.kind === 'bye';
    return {
      id: `${stage.id}:${match.key}`, stageId: stage.id, matchKey: match.key,
      roundNo: match.round, groupNo: match.group ?? null,
      teamAId: match.a.kind === 'team' ? match.a.teamId : null,
      teamBId: match.b.kind === 'team' ? match.b.teamId : null,
      scoreA: null, scoreB: null, status: 'pending', exactTime: false,
      matchNo: bye ? null : index + 1, courtNo: bye ? null : 1,
      scheduledAt: bye ? null : '2026-12-12T08:00:00+08:00', conditional: match.conditional ?? false,
    };
  });
  for (let pass = 0; pass <= bracket.matches.length; pass += 1) {
    const { voided, updates, blocked } = planStagePropagation(stage, matches, bracket.placementSeeds);
    expect(blocked).toEqual([]);
    const byId = new Map(updates.map((update) => [update.matchId, update]));
    matches = matches.map((match) => {
      const update = byId.get(match.id);
      return update ? { ...match, teamAId: update.teamAId, teamBId: update.teamBId } : match;
    });
    const next = matches.find((match) => match.status !== 'done' &&
      match.teamAId !== null && match.teamBId !== null &&
      !voided.includes(matchRef(stage.id, match.matchKey)));
    if (!next) {
      expect(countOutstanding(matches, new Set(voided))).toBe(0);
      return { bracket, stage, matches, entries };
    }
    // Deterministic, with some lower seeds winning so the fixture depends on scores.
    const aWins = (pass + next.roundNo) % 3 !== 0;
    next.scoreA = aWins ? 13 : 7;
    next.scoreB = aWins ? 7 : 13;
    next.status = 'done';
  }
  throw new Error('Schedule did not finish');
}

const starfield = { ...defaultStageConfig('single_elim'), placementScope: 4 as const };

describe('目前的名次說明', () => {
  it('uses all four approved Starfield Cup sentences verbatim', () => {
    expect(stageRankingPreview(starfield, 16, 16)).toEqual({
      tieMode: '目前：4 強輸的 2 隊打季軍賽，分出第 3、4 名。',
      finalRankingRule: '目前：8 強輸的 4 隊並列第 5，16 強輸的 8 隊並列第 9。',
    });
    expect(stageRankingPreview({ ...starfield, tieMode: 'tie', finalRankingRule: 'scope-only' }, 16, 16)).toEqual({
      tieMode: '目前：4 強輸的 2 隊並列第 3，下一名是第 5。',
      finalRankingRule: '目前：只公布第 1–4 名，其他隊伍沒有名次。',
    });
  });

  it('omits a projection for unknown entrant counts, invalid fields and standings-based stages', () => {
    expect(stageRankingPreview(starfield, null, 0)).toEqual({});
    expect(stageRankingPreview(starfield, 3, 3)).toEqual({});
    expect(stageRankingPreview(defaultStageConfig('round_robin'), 16, 16)).toEqual({});
    expect(stageRankingPreview(defaultStageConfig('swiss'), 16, 16)).toEqual({});
  });

  it('covers a seven-team field with byes, a partial placement playoff and no outside teams', () => {
    const teams = teamsFor(7);
    const config = { ...starfield, placementScope: 7 as const };
    const { bracket, stage, matches, entries } = play(config, teams);
    const official = resolveStagePlacements(stage, matches, bracket.placementSeeds)!;
    expect(official.complete).toBe(true);
    expect(official.placements.map(({ rank }) => rank)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(deriveOverallPlacements({ stages: [stage], matches, entries, teams })?.complete).toBe(true);
    expect(stageRankingPreview(config, 7, 7)).toEqual({
      tieMode: '目前：4 強輸的 2 隊打季軍賽，分出第 3、4 名；8 強輸的 3 隊打名次戰，分出第 5–7 名。',
      finalRankingRule: '目前：所有隊伍都在名次範圍內。',
    });
  });

  it('covers the runner-up outside scope 1 and a one-team elimination band', () => {
    const teams = teamsFor(3);
    const config = { ...starfield, placementScope: 1 as const };
    const { stage, matches, entries } = play(config, teams);
    expect(deriveOverallPlacements({ stages: [stage], matches, entries, teams })?.places
      .map(({ place }) => place)).toEqual([1, 2, 3]);
    expect(stageRankingPreview(config, 3, 3).finalRankingRule)
      .toBe('目前：亞軍排第 2 名，4 強輸的 1 隊排第 3 名。');
  });

  const cases = (['single_elim', 'double_elim', 'group_double_elim'] as const).flatMap((format) =>
    ([2, 4, 8] as const).flatMap((placementScope) =>
      (['playoff', 'tie'] as const).flatMap((tieMode) =>
        (['bands-v1', 'scope-only'] as const).map((finalRankingRule) => ({
          format, placementScope, tieMode, finalRankingRule,
        })),
      ),
    ),
  );

  it.each(cases)('$format / $placementScope / $tieMode / $finalRankingRule matches completed rankings', (options) => {
    const grouped = options.format === 'group_double_elim';
    const teams = teamsFor(grouped ? 32 : 16);
    const config = {
      ...defaultStageConfig(options.format),
      ...options,
      ...(grouped ? { advanceCount: 4, groupCount: 2 } : {}),
    };
    const { bracket, stage, matches, entries } = play(config, teams);
    const plans = previewEliminationPlacements(bracket, options.placementScope);
    const actual = resolveStagePlacements(stage, matches, bracket.placementSeeds)!;
    expect(actual.complete).toBe(true);
    const copy = stageRankingPreview(config, teams.length, teams.length);
    expect(copy.tieMode).toMatch(/^目前：/);
    for (const plan of plans) {
      const ranks = actual.placements.filter(({ group }) => (group ?? null) === plan.group)
        .map(({ rank }) => rank).sort((a, b) => a - b);
      expect(plan.officialRanks).toEqual(ranks);
      for (const decision of plan.decisions.filter(({ teams }) => teams > 1)) {
        const [first] = decision.ranks;
        if (decision.playoff) {
          const last = decision.ranks.at(-1)!;
          if (config.format === 'single_elim' && first === 3 && last === 4) {
            expect(copy.tieMode).toContain('分出第 3、4 名');
          } else {
            expect(copy.tieMode).toContain(`分出第 ${first}–${last} 名`);
          }
        } else {
          expect(copy.tieMode).toContain(`並列第 ${first}，下一名是第 ${first + ranks.filter((rank) => rank === first).length}`);
        }
      }
    }

    if (grouped) {
      // Grouped double elimination is a qualifying stage. Its per-group
      // placements feed the final, where the division-wide rule applies.
      const qualifiers = resolveStageRanking(stage, matches, bracket.placementSeeds)!
        .filter(({ groupOrder }) => groupOrder! <= 2);
      const final = play({ ...starfield, finalRankingRule: config.finalRankingRule },
        qualifiers.map(({ teamId }, index) => ({
          ...teams.find(({ id }) => id === teamId)!, seed: index + 1,
        })), 2);
      const overall = deriveOverallPlacements({
        stages: [stage, final.stage], matches: [...matches, ...final.matches],
        entries: [...entries, ...final.entries], teams,
      });
      expect(copy.finalRankingRule).toBeUndefined();
      const finalText = stageRankingPreview(final.stage.config, qualifiers.length, teams.length).finalRankingRule;
      if (config.finalRankingRule === 'scope-only') {
        expect(overall).toBeNull();
        expect(finalText).toBe('目前：只公布第 1–4 名，其他隊伍沒有名次。');
      } else {
        const firstEliminated = overall!.places.find(({ teamId }) => !qualifiers.some((team) => team.teamId === teamId))!;
        expect(overall).toMatchObject({ complete: true });
        expect(overall!.places).toHaveLength(teams.length);
        expect(finalText).toBe(`目前：前面階段未晉級的 28 隊從第 ${firstEliminated.place} 名起排名。`);
      }
      return;
    }

    const overall = deriveOverallPlacements({ stages: [stage], matches, entries, teams });
    if (config.finalRankingRule === 'scope-only') {
      expect(overall).toBeNull();
      expect(copy.finalRankingRule).toBe(`目前：只公布第 1–${actual.placements.length} 名，其他隊伍沒有名次。`);
      return;
    }

    expect(overall).toMatchObject({ complete: true });
    expect(overall!.places).toHaveLength(teams.length);
    const official = new Set(actual.placements.map(({ teamId }) => teamId));
    const outside = overall!.places.filter(({ teamId }) => !official.has(teamId));
    const bands = [...new Map(outside.map(({ place, bandEnd }) => [place, bandEnd])).entries()];
    expect(plans[0].outside.map(({ teams }) => teams))
      .toEqual(bands.map(([place, bandEnd]) => (bandEnd ?? place) - place + 1));
    for (const [place, end] of bands) {
      expect(copy.finalRankingRule).toContain(end ? `並列第 ${place}` : `排第 ${place} 名`);
    }
  });
});
