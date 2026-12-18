import { describe, expect, it, vi } from 'vitest';

import { fixtureSchedule } from '@/lib/divisions/fixtures';
import {
  generateGroupDoubleElimination,
  generateRoundRobin,
  generateSingleElimination,
  type EliminationPlacements,
  type StageConfig,
  type Team,
} from '@/lib/engine';

import { reconcileDownstreamPairing, pairingUi } from '@/app/(app)/t/[id]/stages/stage-pairing-ui';

import {
  planAdvancement,
  planEliminationAdvancement,
  planNextStageDraw,
  resolveAdvancement,
} from './advance';
import { acceptsNewPairing, defaultPairingRule, validateStageInput } from './config';
import { generateTournamentSchedule } from './generate';
import { buildStageStandings, splitAdvancement, splitAdvancementByGroup } from './results';
import { parseStagePlanDraft } from './stage-plan';
import { drawnGroupSizes } from './setup-draw';
import type { MatchRecord, StageRecord } from './types';
import { placeholderEntrants } from './types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

function rrConfig(
  groupCount: number,
  advanceCount: number,
  groupAdvanceCounts?: number[],
): StageConfig {
  return {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    groupCount,
    advanceCount,
    ...(groupAdvanceCounts === undefined ? {} : { groupAdvanceCounts }),
  };
}

function stageOf(id: string, order: number, config: StageConfig, name = '預賽'): StageRecord {
  return {
    id,
    stageOrder: order,
    name,
    format: config.format,
    config,
    divisionId: 'div-1',
    status: 'active',
  };
}

function elim(pairingRule?: StageConfig['pairingRule'], byeRule?: StageConfig['byeRule']): StageRecord {
  return stageOf('stage-2', 2, {
    format: 'single_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 5 },
    placementScope: 2,
    advanceCount: null,
    ...(pairingRule === undefined ? {} : { pairingRule }),
    ...(byeRule === undefined ? {} : { byeRule }),
  }, '決賽');
}

/** Lower team number always wins, so every group finishes in team-number order. */
function playedRoundRobin(stage: StageRecord, field: Team[]): MatchRecord[] {
  const bracket = generateRoundRobin([...field], stage.config);
  return bracket.matches.map((match, index) => {
    const a = match.a.kind === 'team' ? match.a.teamId : null;
    const b = match.b.kind === 'team' ? match.b.teamId : null;
    const aWins = a !== null && b !== null && Number(a.slice(1)) < Number(b.slice(1));
    return {
      id: `q${index + 1}`,
      stageId: stage.id,
      matchKey: match.key,
      roundNo: match.round,
      groupNo: match.group ?? null,
      teamAId: a,
      teamBId: b,
      scoreA: aWins ? 13 : 7,
      scoreB: aWins ? 7 : 13,
      matchNo: index + 1,
      courtNo: 1,
      scheduledAt: '2026-08-01T09:00:00+08:00',
      exactTime: true,
      conditional: false,
      status: 'done',
    } satisfies MatchRecord;
  });
}

function standingsOf(stage: StageRecord, field: Team[], matches: MatchRecord[]) {
  return buildStageStandings({ manualRankings: [],
    stage,
    matches,
    teams: field,
    entries: matches.flatMap((match) =>
      [match.teamAId, match.teamBId].flatMap((teamId) =>
        teamId === null ? [] : [{ teamId, groupNo: match.groupNo }],
      ),
    ),
  });
}

function drawnTarget(stage: StageRecord, count: number): MatchRecord[] {
  const bracket = generateSingleElimination(placeholderEntrants(count), stage.config);
  return bracket.matches.map((match, index) => ({
    id: `f${index + 1}`,
    stageId: stage.id,
    matchKey: match.key,
    roundNo: match.round,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: 1,
    courtNo: 1,
    scheduledAt: '2026-08-01T14:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
  }));
}

describe('splitAdvancementByGroup', () => {
  it('gives each group its own fixed slots and no contested place', () => {
    expect(splitAdvancementByGroup(7, 3, [3, 2, 2])).toEqual([
      { guaranteed: 3, contested: 0 },
      { guaranteed: 2, contested: 0 },
      { guaranteed: 2, contested: 0 },
    ]);
  });

  it('falls back to the even split, remainder contested, without the key', () => {
    expect(splitAdvancementByGroup(7, 3)).toEqual(
      Array.from({ length: 3 }, () => splitAdvancement(7, 3)),
    );
    expect(splitAdvancementByGroup(7, 3)[0]).toEqual({ guaranteed: 2, contested: 1 });
  });
});

describe('round robin with 3/2/2', () => {
  const field = teams(7);
  const stage = stageOf('stage-1', 1, rrConfig(3, 7, [3, 2, 2]));
  const matches = playedRoundRobin(stage, field);

  it('has fixed per-group slots and nothing to pick', () => {
    const standings = standingsOf(stage, field, matches);
    expect(standings.tables.map((table) => table.slots)).toEqual([
      { guaranteed: 3, contested: 0 },
      { guaranteed: 2, contested: 0 },
      { guaranteed: 2, contested: 0 },
    ]);
    const plan = planAdvancement(standings);
    expect(plan.blockedReason).toBeNull();
    expect(plan.openPlaces).toBe(0);
    expect(plan.contenders).toEqual([]);
    expect(plan.qualified).toHaveLength(7);
  });

  it('keeps the even-split behaviour (a contested place) without the key', () => {
    const plain = stageOf('stage-1', 1, rrConfig(3, 7));
    const standings = standingsOf(plain, field, playedRoundRobin(plain, field));
    expect(standings.tables.map((table) => table.slots)).toEqual(
      Array.from({ length: 3 }, () => ({ guaranteed: 2, contested: 1 })),
    );
  });

  it('seeds the next stage by finishing order with avoid-v1 only', () => {
    const plan = planAdvancement(standingsOf(stage, field, matches));
    const resolved = resolveAdvancement(plan, []);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const target = elim('avoid-v1');
    const names = new Map(field.map((team) => [team.id, team.name]));
    const base = {
      tournamentId: 'tour-1',
      stage: target,
      matches: drawnTarget(target, 7),
      order: resolved.order,
      qualifiers: resolved.qualifiers,
      sourceGroupCount: 3,
      sourceGroupAdvanceCounts: [3, 2, 2],
      teamNames: names,
    };
    const ok = planNextStageDraw(base);
    expect(ok.ok).toBe(true);

    for (const rule of ['crossover-v1', 'draw-v1'] as const) {
      const rejected = planNextStageDraw({ ...base, stage: elim(rule) });
      expect(rejected.ok).toBe(false);
    }
    expect(planNextStageDraw({ ...base, stage: elim('draw-v1', 'draw') }).ok).toBe(false);
  });

  it('blocks when a group is smaller than its count (round robin sizes are only known here)', () => {
    // groups of 3, 2, 2 but the counts ask 2/2/3: group C only has 2 teams.
    const wrong = stageOf('stage-1', 1, rrConfig(3, 7, [2, 2, 3]));
    const standings = standingsOf(wrong, field, playedRoundRobin(wrong, field));
    const plan = planAdvancement(standings);
    expect(plan.blockedReason).toContain('C 組只有 2 隊');
    expect(plan.blockedReason).toContain('3 隊');
  });
});

describe('unequal qualifiers into grouped next stages (avoid-v1)', () => {
  const field = teams(7);
  const stage = stageOf('stage-1', 1, rrConfig(3, 7, [3, 2, 2]));
  const plan = planAdvancement(standingsOf(stage, field, playedRoundRobin(stage, field)));
  const resolved = resolveAdvancement(plan, []);

  it.each(['round_robin', 'group_double_elim'] as const)('fills a %s stage without crashing', (format) => {
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const config: StageConfig = format === 'round_robin'
      ? { ...rrConfig(2, 4), advanceCount: null, pairingRule: 'avoid-v1', groupMethod: 'random', sameUnit: 'separate' }
      : {
          format, pointsToWin: 13, time: { mode: 'timed', minutes: 30, bufferMinutes: 5 }, groupCount: 2,
          groupMethod: 'random', sameUnit: 'separate', placementRule: 'band', placementScope: 2,
          tieMode: 'playoff', advanceCount: null, pairingRule: 'avoid-v1',
        };
    const target = stageOf('stage-2', 2, config, '複賽');
    const bracket = format === 'round_robin'
      ? generateRoundRobin(placeholderEntrants(7), config)
      : generateGroupDoubleElimination(placeholderEntrants(7), config);
    const matches = bracket.matches.map((match, index) => ({
      id: `n${index}`, stageId: target.id, matchKey: match.key, roundNo: match.round, groupNo: match.group ?? null,
      teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: 1, courtNo: 1,
      scheduledAt: '2026-08-01T14:00:00+08:00', exactTime: true, conditional: false, status: 'pending',
    } satisfies MatchRecord));
    const result = planNextStageDraw({
      tournamentId: 'tour-1', stage: target, matches, order: resolved.order, qualifiers: resolved.qualifiers,
      sourceGroupCount: 3, sourceGroupAdvanceCounts: [3, 2, 2],
      teamNames: new Map(field.map((team) => [team.id, team.name])),
    });
    expect(result.ok, result.ok ? '' : result.error).toBe(true);
  });
});

describe('pairing options', () => {
  const source = rrConfig(3, 7, [3, 2, 2]);

  it('offers no new pairing and defaults to avoid-v1 when counts are unequal', () => {
    const context = { entrantCount: 7, isLastStage: true, sourceConfig: source, sourceEntrantCount: 9 };
    expect(acceptsNewPairing('single_elim', context)).toBe(false);
    expect(defaultPairingRule('single_elim', context)).toBe('avoid-v1');
    const evenContext = { ...context, sourceConfig: rrConfig(3, 6, [2, 2, 2]), entrantCount: 6 };
    expect(acceptsNewPairing('single_elim', evenContext)).toBe(true);
  });

  it('explains the fixed seeding in the pairing UI model', () => {
    const context = { entrantCount: 7, isLastStage: true, sourceConfig: source, sourceEntrantCount: 9 };
    const model = pairingUi('single_elim', context, {}, false, false);
    expect(model.visible).toBe(false);
    expect(model.unequalSource).toBe(true);

  });

  it('turns a new stage back to avoid-v1 once the source goes unequal, but keeps stored stages', () => {
    const first = { clientKey: 'a', existingStageId: null, name: '預賽', config: source };
    const crossing = (existingStageId: string | null) => ({
      clientKey: 'b',
      existingStageId,
      name: '決賽',
      config: { ...elim('draw-v1', 'draw').config },
    });
    const fixed = reconcileDownstreamPairing([first, crossing(null)])[1]!;
    expect(fixed.config.pairingRule).toBe('avoid-v1');
    expect(fixed.config.byeRule).toBeUndefined();
    const stored = reconcileDownstreamPairing([first, crossing('6b8e1a3c-0000-4000-8000-000000000001')])[1]!;
    expect(stored.config.pairingRule).toBe('draw-v1');
  });
});

describe('validateStageInput with form values', () => {
  const raw = {
    name: '預賽',
    format: 'round_robin',
    pointsToWin: '13',
    groupCount: '3',
    groupAdvanceCounts: ['3', '2', '2'],
    roundCount: '3',
    grandFinal: '',
    advanceCount: '7',
    timeMode: 'timed',
    minutes: '30',
    endsLimit: '',
    minutesPerEnd: '',
    bufferMinutes: '5',
  };

  it('reads one numeric string per group', () => {
    const result = validateStageInput(raw, { entrantCount: 7, isLastStage: false });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.config.groupAdvanceCounts).toEqual([3, 2, 2]);
  });

  it('refuses a sum that does not match, a wrong length and a non-integer', () => {
    const context = { entrantCount: 7, isLastStage: false };
    expect(validateStageInput({ ...raw, advanceCount: '6' }, context).ok).toBe(false);
    expect(validateStageInput({ ...raw, groupAdvanceCounts: ['3', '4'] }, context).ok).toBe(false);
    expect(validateStageInput({ ...raw, groupAdvanceCounts: ['3', '2.5', '1.5'] }, context).ok).toBe(false);
    expect(validateStageInput({ ...raw, groupAdvanceCounts: ['3', '', '2'] }, context).ok).toBe(false);
  });

  it('refuses the key on a last stage and on an ungrouped round robin', () => {
    expect(validateStageInput(raw, { entrantCount: 7, isLastStage: true }).ok).toBe(false);
    expect(
      validateStageInput({ ...raw, groupCount: '1', groupAdvanceCounts: ['7'] }, {
        entrantCount: 7,
        isLastStage: false,
      }).ok,
    ).toBe(false);
  });

  it('refuses a count above the biggest possible group, whichever group it is', () => {
    const result = validateStageInput(
      { ...raw, groupAdvanceCounts: ['4', '2', '1'] },
      { entrantCount: 7, isLastStage: false },
    );
    expect(result.ok).toBe(false);
  });

  it('accepts group double elimination 2/1 with an even-split-free total', () => {
    const result = validateStageInput(
      {
        ...raw,
        format: 'group_double_elim',
        groupCount: '2',
        groupMethod: 'random',
        sameUnit: 'separate',
        placementScope: '2',
        placementRule: 'band',
        tieMode: 'playoff',
        groupAdvanceCounts: ['2', '1'],
        advanceCount: '3',
      },
      { entrantCount: 8, isLastStage: false },
    );
    expect(result.ok, result.ok ? '' : result.error).toBe(true);
  });
});

describe('grouped elimination advancement with unequal counts', () => {
  const placements: EliminationPlacements = {
    scope: 2,
    placements: [
      ...[1, 2].map((rank) => ({ rank: rank as 1 | 2, teamId: `a${rank}`, decidedBy: `a${rank}`, group: 1 })),
      ...[1, 2].map((rank) => ({ rank: rank as 1 | 2, teamId: `b${rank}`, decidedBy: `b${rank}`, group: 2 })),
    ],
    complete: true,
  };

  it('takes 2 from the first group and 1 from the second', () => {
    const plan = planEliminationAdvancement({
      stageName: '分組雙敗',
      advanceCount: 3,
      placements,
      outstanding: 0,
      grouped: true,
      groupCount: 2,
      groupAdvanceCounts: [2, 1],
    });
    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified.map(({ teamId, group, rank }) => [teamId, group, rank])).toEqual([
      ['a1', 1, 1], ['b1', 2, 1], ['a2', 1, 2],
    ]);
  });

  it('refuses counts that do not add up and unfinished stages', () => {
    const wrongSum = planEliminationAdvancement({
      stageName: '分組雙敗', advanceCount: 4, placements, outstanding: 0,
      grouped: true, groupCount: 2, groupAdvanceCounts: [2, 1],
    });
    expect(wrongSum.blockedReason).toContain('各組晉級數設定不正確');
    const unfinished = planEliminationAdvancement({
      stageName: '分組雙敗', advanceCount: 3, placements, outstanding: 2,
      grouped: true, groupCount: 2, groupAdvanceCounts: [2, 1],
    });
    expect(unfinished.blockedReason).toContain('還有 2 場沒有結束');
  });

  it('reads a whole group (above the placement scope) from the full ranking', () => {
    const plan = planEliminationAdvancement({
      stageName: '分組雙敗',
      advanceCount: 5,
      placements,
      outstanding: 0,
      grouped: true,
      groupCount: 2,
      groupAdvanceCounts: [4, 1],
      entrantCount: 8,
      ranking: [
        ...[1, 2, 3, 4].map((order) => ({
          teamId: `a${order}`, order, eliminatedRound: null, placementRank: order <= 2 ? order : null,
          group: 1, groupOrder: order,
        })),
        ...[1, 2, 3, 4].map((order) => ({
          teamId: `b${order}`, order: order + 4, eliminatedRound: null, placementRank: order <= 2 ? order : null,
          group: 2, groupOrder: order,
        })),
      ],
    });
    expect(plan.blockedReason).toBeNull();
    expect(plan.qualified.map((candidate) => candidate.teamId)).toEqual(['a1', 'b1', 'a2', 'a3', 'a4']);
  });
});

describe('schedule generation preflight', () => {
  function generate(config: StageConfig, roster: Team[]) {
    const first = stageOf('stage-1', 1, config);
    const second = elim('avoid-v1');
    const schedule = fixtureSchedule();
    return generateTournamentSchedule({
      tournamentId: 'tour-1',
      resources: schedule,
      divisions: schedule.divisions.map((division) => ({
        division,
        stages: [first, second],
        roster,
      })),
    });
  }

  it('says which drawn group is too small, before anything is written', () => {
    // 7 teams in 3 groups are drawn as 3/2/2 (legacy round robin groups the first group larger).
    const result = generate(rrConfig(3, 7, [2, 2, 3]), teams(7));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('各組晉級數和抽籤後的分組人數不符');
    expect(result.error).toContain('C 組只有 2 隊');
    expect(result.error).toContain('賽制頁');
  });

  it('passes when every count fits its drawn group', () => {
    const result = generate(rrConfig(3, 7, [3, 2, 2]), teams(7));
    expect(result.ok, result.ok ? '' : result.error).toBe(true);
  });
});

describe('persisted shapes', () => {
  it('parses the key in a stage plan draft and rejects it on other formats', () => {
    const draft = (config: Record<string, unknown>) => JSON.stringify({
      divisionId: '20000000-0000-4000-8000-000000000001',
      expectedRevision: 1,
      stages: [{ clientKey: 'a', existingStageId: null, name: '預賽', config }],
    });
    const rr = {
      format: 'round_robin', pointsToWin: 13, time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
      advanceCount: 7, groupCount: 3, groupAdvanceCounts: [3, 2, 2],
    };
    const parsed = parseStagePlanDraft(draft(rr));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.stages[0]!.config.groupAdvanceCounts).toEqual([3, 2, 2]);
    expect(parseStagePlanDraft(draft({ ...rr, groupAdvanceCounts: 'x' })).ok).toBe(false);
    expect(parseStagePlanDraft(draft({
      format: 'swiss', pointsToWin: 13, time: rr.time, advanceCount: 4, roundCount: 3, groupAdvanceCounts: [2, 2],
    })).ok).toBe(false);
  });

  it('reads the sizes of a drawn grouping', () => {
    expect(drawnGroupSizes(null)).toBeNull();
    expect(drawnGroupSizes({
      version: 1, kind: 'groups', method: 'random', sameUnit: 'allow', groupCount: 2,
      inputTeamIds: ['a', 'b', 'c'], groups: [['a', 'b'], ['c']],
    } as never)).toEqual([2, 1]);
  });
});
