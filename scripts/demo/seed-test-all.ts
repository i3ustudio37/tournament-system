#!/usr/bin/env npx tsx

/**
 * Build the permanent test-all fixture as a replayable PostgreSQL script.
 * This file never connects to Supabase or Docker; all schedules and pairing
 * payloads are made with the same pure TypeScript code used by the app.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import {
  drawBracketOrder,
  drawSwissOrder,
  drawGroupDoubleElimination,
  drawGroups,
  swapInSnapshot,
  NEW_SWISS_TIEBREAK_RULE,
  type DrawSnapshot,
  type Team,
} from '@/lib/engine';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import {
  applyAdvancementOverrides,
  type AdvancementOverride,
  planAdvancement,
  planNextStageDraw,
  resolveAdvancement,
  type AdvancementCandidate,
} from '@/lib/stages/advance';
import { buildAdvancementPayload } from '@/lib/stages/advancement-payload';
import {
  bracketFieldSizeForAdvancement,
  defaultStageConfig,
  validateStagePlanConfig,
} from '@/lib/stages/config';
import { generateTournamentSchedule, type GeneratedStage } from '@/lib/stages/generate';
import { planStagePropagation, placementSeedsForStageData } from '@/lib/stages/propagate';
import { buildStageStandings, type ScoredMatchRecord } from '@/lib/stages/results';
import { planSwissNextRound } from '@/lib/stages/swiss';
import type { StagePlanDraft } from '@/lib/stages/stage-plan';
import type { EventResources, MatchRecord, StageRecord } from '@/lib/stages/types';

type StageFormat = StageRecord['format'];
type StageConfig = StageRecord['config'];
type MatchStatus = MatchRecord['status'];

interface StageSpec {
  name: string;
  format: StageFormat;
  config: StageConfig;
}

interface DivisionSpec {
  name: string;
  teamPrefix: string;
  teamCount: number;
  stages: StageSpec[];
}

interface ScoreDirective {
  divisionOrder: number;
  stageOrder: number;
  roundNo?: number;
  count?: number;
  doneCount?: number;
  playingCount?: number;
  resultModel: 'rating' | 'random-side';
}

interface AdvancementPlan {
  divisionOrder: number;
  targetStageOrder: number;
  entries: { team_id: string; group_no: number | null; seed_in_stage: number | null }[];
  fills: { match_id: string; team_a_id: string | null; team_b_id: string | null }[];
  snapshot: unknown;
}

interface ScenarioSpec {
  number: number;
  size: 'small' | 'medium' | 'large';
  teamCount: number;
  dayCount: 1 | 2 | 3;
  divisions: DivisionSpec[];
  published: boolean;
  scores: ScoreDirective[];
  advanceAfter?: { divisionOrder: number; sourceStageOrder: number };
  manualAdjustment?: boolean;
  swissNextRound?: boolean;
}

interface FixtureDivision {
  spec: DivisionSpec;
  order: number;
  id: string;
  teams: Team[];
  stages: StageRecord[];
  entries: { teamId: string; groupNo: number | null }[];
}

interface LogicalIdRow {
  id: string;
  kind: 'tournament' | 'division' | 'team' | 'stage' | 'match';
  divisionOrder: number | null;
  stageOrder: number | null;
  teamNo: number | null;
  matchKey: string | null;
}

interface FixtureBuild {
  actions?: string[];
  scenario: ScenarioSpec;
  slug: string;
  tournamentId: string;
  startDate: string;
  resources: EventResources;
  divisions: FixtureDivision[];
  draws: Record<string, DrawSnapshot>;
  generated: GeneratedStage[];
  initialSchedulePayload: unknown;
  adjustedSchedulePayload?: unknown;
  manualSnapshot?: DrawSnapshot;
  scorePlans: Map<string, Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>>;
  advancement?: AdvancementPlan;
  swissPayload?: unknown;
  ids: LogicalIdRow[];
  matchCount: number;
  lastStartMinute: number;
}

interface RepoHelpers {
  buildAtomicSchedulePayload(stages: readonly GeneratedStage[]): unknown;
  buildStagePlanWritePayload(draft: StagePlanDraft): unknown;
  buildSwissRoundPayload(rows: readonly Record<string, unknown>[]): unknown;
}

const UNIT_NAMES = [
  '雲雲石球推廣協會', '雲星球類協會', '雲海運動聯盟', '雲風競技協會',
  '海雪體育推廣會', '雲松休閒協會', '海月球友聯會', '海光運動交流會',
  '雲杉全民體育會', '海羽運動協進會', '海泉競技推廣會', '雲雪球類協會',
];
const TEAM_PREFIXES = ['潮汐', '山嵐', '青禾', '溪光', '星港', '稻浪', '晴川', '松林', '田野', '藍灣'];

function timed(minutes: number, bufferMinutes = 5): StageConfig['time'] {
  return { mode: 'timed', minutes, bufferMinutes };
}

function config(format: StageFormat, overrides: Partial<StageConfig> = {}): StageConfig {
  const base = defaultStageConfig(format);
  if (format === 'round_robin') base.tiebreakRule = 'h2h-ratio-v1';
  if (format === 'swiss') base.tiebreakRule = NEW_SWISS_TIEBREAK_RULE;
  delete base.pairingRule;
  return { ...base, pointsToWin: 13, ...overrides };
}

function se(
  name: string,
  advanceCount: number | null,
  options: Partial<StageConfig> = {},
): StageSpec {
  return {
    name,
    format: 'single_elim',
    config: config('single_elim', { advanceCount, time: timed(45, 5), ...options }),
  };
}

function rr(
  name: string,
  groupCount: number,
  advanceCount: number,
  options: Partial<StageConfig> = {},
): StageSpec {
  return {
    name,
    format: 'round_robin',
    config: config('round_robin', {
      groupCount,
      groupMethod: 'random',
      sameUnit: 'allow',
      advanceCount,
      time: timed(35, 5),
      ...options,
    }),
  };
}

function gde(
  name: string,
  groupCount: number,
  advanceCount: number,
  placementScope: number,
  options: Partial<StageConfig> = {},
): StageSpec {
  return {
    name,
    format: 'group_double_elim',
    config: config('group_double_elim', {
      groupCount,
      groupMethod: 'random',
      sameUnit: 'separate',
      placementRule: 'band',
      placementScope: placementScope as StageConfig['placementScope'],
      tieMode: 'tie',
      advanceCount,
      time: timed(40, 5),
      ...options,
    }),
  };
}

function swiss(name: string, roundCount: number, advanceCount: number): StageSpec {
  return {
    name,
    format: 'swiss',
    config: config('swiss', {
      roundCount, advanceCount, time: timed(35, 5), tiebreakRule: 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full',
    }),
  };
}

const SCENARIOS: ScenarioSpec[] = [{
  number: 1, size: 'large', teamCount: 122, dayCount: 3, published: true,
  divisions: [
    { name: '分組循環', teamPrefix: '循', teamCount: 32, stages: [rr('預賽', 8, 24), se('決賽與名次賽', null, { placementScope: 4, tieMode: 'playoff', pairingRule: 'draw-v1', byeRule: 'draw' })] },
    { name: '分組雙敗', teamPrefix: '雙', teamCount: 16, stages: [gde('預賽', 4, 8, 2), se('決賽', null, { pairingRule: 'draw-v1' })] },
    { name: '瑞士制', teamPrefix: '瑞', teamCount: 24, stages: [swiss('積分賽', 5, 0)] },
    { name: '單組循環', teamPrefix: '單', teamCount: 6, stages: [rr('循環賽', 1, 0, { allowDraws: true, time: { ...timed(20, 0), extraEnds: 1 } })] },
    { name: '兩階段循環', teamPrefix: '階', teamCount: 12, stages: [rr('第一階段', 4, 8), rr('第二階段', 2, 0)] },
    { name: '大組循環', teamPrefix: '大', teamCount: 24, stages: [rr('循環賽', 2, 0, { allowDraws: true, time: timed(20, 0) })] },
    { name: '單敗淘汰', teamPrefix: '淘', teamCount: 8, stages: [se('淘汰賽', null, { placementScope: 4, tieMode: 'playoff' })] },
  ], scores: [],
}];
let today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function uuid(eventNo: number, kind: number, divisionNo = 0, stageNo = 0, itemNo = 0): string {
  const packed = eventNo * 1_000_000_000 + kind * 100_000_000 + divisionNo * 10_000_000
    + stageNo * 1_000_000 + itemNo;
  return `00000000-0000-4000-8000-${packed.toString(16).padStart(12, '0')}`;
}

function rngFor(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function integer(rng: () => number, min: number, maxInclusive: number): number {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function shuffled<T>(values: readonly T[], rng: () => number): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = integer(rng, 0, i);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

function dateFromOffset(offset: number): string {
  const date = new Date(Date.parse(today + 'T00:00:00Z') + (offset - 1) * 86400000);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function teamName(divisionName: string, teamNo: number): string {
  const prefix = TEAM_PREFIXES[(teamNo - 1) % TEAM_PREFIXES.length]!;
  return teamNo === 1 ? `${divisionName}虛構超級長隊名專供版面顯示測試之隊伍` : teamNo === 2 ? `${divisionName} Test 混合隊` : `${divisionName}・${prefix}${String(teamNo).padStart(2, '0')}隊`;
}

let injectedRepository: RepoHelpers | null = null;

/** Lets a runner that can resolve `@/` imports (vitest) hand in the repository module. */
export function injectRepository(repository: RepoHelpers): void {
  injectedRepository = repository;
}

function repositoryHelpers(): RepoHelpers {
  if (injectedRepository !== null) return injectedRepository;
  // repository.ts exports pure payload builders beside server-only functions.
  // Mock only the server markers/runtime import; none of its I/O is called here.
  const requireFromProject = createRequire(resolve(process.cwd(), 'scripts/demo/seed-test-all.ts'));
  const nodeModule = requireFromProject('node:module') as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const originalLoad = nodeModule._load;
  nodeModule._load = function loadForPureRepository(request, parent, isMain) {
    if (request === 'server-only') return {};
    if (request === 'next/headers') return { cookies: async () => { throw new Error('DB runtime is disabled'); } };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return requireFromProject('../../src/lib/stages/repository.ts') as RepoHelpers;
  } finally {
    nodeModule._load = originalLoad;
  }
}

function makeRoster(eventNo: number, divisionOrder: number, spec: DivisionSpec): Team[] {
  return Array.from({ length: spec.teamCount }, (_unused, index) => {
    const teamNo = index + 1;
    return {
      id: uuid(eventNo, 3, divisionOrder, 0, teamNo),
      name: teamName(spec.teamPrefix, teamNo),
      org: UNIT_NAMES[(teamNo - 1) % UNIT_NAMES.length]!,
      seed: teamNo,
      teamNo,
    };
  });
}

function buildResources(eventNo: number, startDate: string, dayCount: 1 | 2 | 3): {
  resources: EventResources;
  days: EventDay[];
  courts: Court[];
} {
  const days: EventDay[] = Array.from({ length: dayCount }, (_unused, index) => ({
    id: uuid(eventNo, 6, 0, 0, index + 1),
    date: dateFromOffset((eventNo - 1) * 3 + index),
    dayOrder: index + 1,
    startMinute: 8 * 60,
    endMinute: index === 0 ? 10 * 60 : 23 * 60,
    breaks: [],
  }));
  if (days[0]?.date !== startDate) throw new Error(`event ${eventNo}: date construction mismatch`);
  const courts: Court[] = Array.from({ length: 12 }, (_unused, index) => ({
    id: uuid(eventNo, 7, 0, 0, index + 1),
    courtNo: index + 1,
    name: `測試場地 ${index + 1}`,
  }));
  return { resources: { days, courts }, days, courts };
}

function stageContext(
  division: FixtureDivision,
  stageIndex: number,
): { entrantCount: number; isLastStage: boolean; sourceConfig?: StageConfig; sourceEntrantCount?: number } {
  if (stageIndex === 0) return { entrantCount: division.teams.length, isLastStage: division.stages.length === 1 };
  const previous = division.stages[stageIndex - 1]!;
  const previousEntrants = stageIndex === 1
    ? division.teams.length
    : bracketFieldSizeForAdvancement(
        division.stages[stageIndex - 2]!.config.advanceCount!,
        previous.config.byeRule,
      );
  return {
    entrantCount: previous.config.advanceCount!,
    isLastStage: stageIndex === division.stages.length - 1,
    sourceConfig: previous.config,
    sourceEntrantCount: previousEntrants,
  };
}

function logicalIdsFor(
  eventNo: number,
  slug: string,
  divisions: readonly FixtureDivision[],
  generated: readonly GeneratedStage[],
): LogicalIdRow[] {
  const rows: LogicalIdRow[] = [{
    id: uuid(eventNo, 1), kind: 'tournament', divisionOrder: null, stageOrder: null, teamNo: null, matchKey: null,
  }];
  for (const division of divisions) {
    rows.push({
      id: division.id, kind: 'division', divisionOrder: division.order,
      stageOrder: null, teamNo: null, matchKey: null,
    });
    for (const team of division.teams) {
      rows.push({
        id: team.id, kind: 'team', divisionOrder: division.order, stageOrder: null,
        teamNo: team.teamNo ?? null, matchKey: null,
      });
    }
    for (const stage of division.stages) {
      rows.push({
        id: stage.id, kind: 'stage', divisionOrder: division.order, stageOrder: stage.stageOrder,
        teamNo: null, matchKey: null,
      });
    }
  }
  for (const entry of generated) {
    const division = divisions.find((candidate) => candidate.id === entry.stage.divisionId);
    if (!division) throw new Error(`unknown generated division for ${entry.stage.name}`);
    entry.rows.forEach((row, index) => rows.push({
      id: uuid(eventNo, 5, division.order, entry.stage.stageOrder, index + 1),
      kind: 'match', divisionOrder: division.order, stageOrder: entry.stage.stageOrder,
      teamNo: null, matchKey: row.match_key,
    }));
  }
  if (new Set(rows.map((row) => row.id)).size !== rows.length) {
    throw new Error(`event ${eventNo}: logical id collision for ${slug}`);
  }
  return rows;
}

function assertTournamentMatchNumbers(
  scenario: ScenarioSpec,
  divisions: readonly FixtureDivision[],
  generated: readonly GeneratedStage[],
): void {
  const seen = new Map<number, number>();
  const divisionsWithNumbers = new Set<number>();
  for (const entry of generated) {
    const division = divisions.find((candidate) => candidate.id === entry.stage.divisionId);
    if (division === undefined) throw new Error(`unknown division for ${entry.stage.name}`);
    for (const row of entry.rows) {
      if (row.match_no === null || row.match_no === undefined) continue;
      if (!Number.isSafeInteger(row.match_no) || row.match_no < 1) {
        throw new Error(`第 ${scenario.number} 場出現無效場次號碼 ${row.match_no}`);
      }
      const previousDivision = seen.get(row.match_no);
      if (previousDivision !== undefined) {
        throw new Error(
          `第 ${scenario.number} 場場次號碼 ${row.match_no} 重複（組別 ${previousDivision}、${division.order}）`,
        );
      }
      seen.set(row.match_no, division.order);
      divisionsWithNumbers.add(division.order);
    }
  }
  if (scenario.number === 6 && divisionsWithNumbers.size !== 2) {
    throw new Error('第 6 場兩個組別必須共用同一賽事的場次號碼序列');
  }
}

function makeMatchRecords(
  eventNo: number,
  divisions: readonly FixtureDivision[],
  generated: readonly GeneratedStage[],
  scores: Map<string, Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>>,
): MatchRecord[] {
  return generated.flatMap((entry) => {
    const division = divisions.find((candidate) => candidate.id === entry.stage.divisionId)!;
    const scorePlan = scores.get(`${division.order}:${entry.stage.stageOrder}`);
    return entry.rows.map((row, index) => {
      const result = scorePlan?.get(row.match_key);
      return {
        id: uuid(eventNo, 5, division.order, entry.stage.stageOrder, index + 1),
        stageId: entry.stage.id,
        matchKey: row.match_key,
        roundNo: row.round_no,
        groupNo: row.group_no ?? null,
        teamAId: row.team_a_id ?? null,
        teamBId: row.team_b_id ?? null,
        scoreA: result?.scoreA ?? null,
        scoreB: result?.scoreB ?? null,
        matchNo: row.match_no ?? null,
        courtNo: row.court_no ?? null,
        scheduledAt: row.scheduled_at ?? null,
        exactTime: row.exact_time ?? false,
        conditional: row.conditional ?? false,
        status: result?.status ?? 'pending',
      } satisfies MatchRecord;
    });
  });
}

function stagePlacementSeeds(
  division: FixtureDivision,
  generatedStage: GeneratedStage,
  advancementEntriesByStage: ReadonlyMap<string, AdvancementPlan['entries']>,
) {
  const entries = advancementEntriesByStage.get(generatedStage.stage.id)
    ?? generatedStage.entryRows.map((row) => ({
      team_id: row.team_id,
      group_no: row.group_no ?? null,
      seed_in_stage: row.seed_in_stage ?? null,
    }));
  return placementSeedsForStageData(
    entries.map((entry) => ({
      stageId: generatedStage.stage.id,
      teamId: entry.team_id,
      seedInStage: entry.seed_in_stage,
      groupNo: entry.group_no,
    })),
    division.teams.map((team) => ({ id: team.id, teamNo: team.teamNo ?? 0 })),
  ).get(generatedStage.stage.id) ?? [];
}

function applyStagePropagation(
  eventNo: number,
  division: FixtureDivision,
  generated: readonly GeneratedStage[],
  scores: Map<string, Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>>,
  advancementEntriesByStage: ReadonlyMap<string, AdvancementPlan['entries']>,
): void {
  const matches = makeMatchRecords(
    eventNo,
    [division],
    generated.filter((entry) => entry.stage.divisionId === division.id),
    scores,
  );
  for (const generatedStage of generated.filter((entry) => entry.stage.divisionId === division.id)) {
    const propagation = planStagePropagation(
      generatedStage.stage,
      matches,
      stagePlacementSeeds(division, generatedStage, advancementEntriesByStage),
    );
    if (propagation.blocked.length > 0) {
      throw new Error(
        `第 ${eventNo} 場「${generatedStage.stage.name}」傳遞比分後配對受阻：${propagation.blocked.map((item) => item.matchKey).join('、')}`,
      );
    }
    for (const update of propagation.updates) {
      const row = generatedStage.rows.find((candidate) => candidate.match_key === update.matchKey);
      if (row === undefined) throw new Error(`第 ${eventNo} 場找不到待更新場次 ${update.matchKey}`);
      row.team_a_id = update.teamAId;
      row.team_b_id = update.teamBId;
    }
  }
}

function planScoresForDirective(
  scenario: ScenarioSpec,
  directive: ScoreDirective,
  division: FixtureDivision,
  generated: readonly GeneratedStage[],
  scores: Map<string, Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>>,
  advancementEntriesByStage: ReadonlyMap<string, AdvancementPlan['entries']>,
): void {
  const generatedStage = generated.find((candidate) =>
    candidate.stage.divisionId === division.id && candidate.stage.stageOrder === directive.stageOrder,
  );
  if (generatedStage === undefined) throw new Error(`第 ${scenario.number} 場找不到第 ${directive.stageOrder} 階段`);

  const rng = rngFor(scenario.number * 91_337 + directive.divisionOrder * 7_919 + directive.stageOrder * 1_009);
  const ordered = generatedStage.rows
    .filter((row) => row.court_no !== null && row.scheduled_at !== null)
    .filter((row) => directive.roundNo === undefined || row.round_no === directive.roundNo)
    .sort((left, right) => {
      const timeDiff = Date.parse(left.scheduled_at!) - Date.parse(right.scheduled_at!);
      return timeDiff || (left.court_no! - right.court_no!) || (left.match_no! - right.match_no!);
    });
  const ratingOrder = shuffled(division.teams.map((team) => team.id), rng);
  const rating = new Map(ratingOrder.map((id, index) => [id, ratingOrder.length - index]));
  const plan = directive.roundNo === undefined ? new Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>() : new Map(scores.get(`${directive.divisionOrder}:${directive.stageOrder}`));
  const scoreKey = `${directive.divisionOrder}:${directive.stageOrder}`;
  scores.set(scoreKey, plan);
  const doneCount = directive.doneCount ?? directive.count ?? Number.POSITIVE_INFINITY;
  const playingCount = directive.playingCount ?? 0;

  for (const row of ordered) {
    if (directive.count !== undefined && plan.size >= directive.count) break;

    applyStagePropagation(scenario.number, division, generated, scores, advancementEntriesByStage);
    if (row.team_a_id === null || row.team_a_id === undefined
      || row.team_b_id === null || row.team_b_id === undefined) continue;

    const aWins = directive.resultModel === 'rating'
      ? (rating.get(row.team_a_id) ?? 0) > (rating.get(row.team_b_id) ?? 0)
      : rng() < 0.5;
    const winner = 13;
    const loser = division.order === 7 && plan.size === 0 ? 0 : integer(rng, 0, 12);
    const index = plan.size;
    plan.set(row.match_key, {
      scoreA: aWins ? winner : loser,
      scoreB: aWins ? loser : winner,
      status: index < doneCount ? 'done' : index < doneCount + playingCount ? 'playing' : 'done',
    });
    applyStagePropagation(scenario.number, division, generated, scores, advancementEntriesByStage);
  }

  if (directive.count !== undefined && plan.size !== directive.count) {
    throw new Error(
      `第 ${scenario.number} 場「${generatedStage.stage.name}」要求計分 ${directive.count} 場，` +
      `但依已確定隊伍只能計分 ${plan.size} 場`,
    );
  }
}

function assertPlanConfigs(divisions: FixtureDivision[]): void {
  for (const division of divisions) {
    for (const [index, stage] of division.stages.entries()) {
      const result = validateStagePlanConfig(stage.name, stage.config, stageContext(division, index), false);
      if (!result.ok) {
        throw new Error(
          `第 ${division.order} 組「${stage.name}」設定不合法（${result.field}）：${result.error}`,
        );
      }
      stage.config = result.value.config;
      if (stage.config.format !== stage.format) throw new Error(`stage format mismatch: ${stage.name}`);
    }
  }
}

function generateDraws(eventNo: number, divisions: readonly FixtureDivision[]): Record<string, DrawSnapshot> {
  const draws: Record<string, DrawSnapshot> = {};
  for (const division of divisions) {
    const first = division.stages[0]!;
    const rng = rngFor(eventNo * 313_337 + division.order * 17_171);
    if (first.format === 'round_robin') {
      draws[first.id] = drawGroups(division.teams, {
        method: first.config.groupMethod ?? 'random',
        sameUnit: first.config.sameUnit ?? 'allow',
        groupCount: first.config.groupCount ?? 1,
      }, rng);
    } else if (first.format === 'group_double_elim') {
      draws[first.id] = drawGroupDoubleElimination(division.teams, {
        method: first.config.groupMethod ?? 'random',
        sameUnit: first.config.sameUnit ?? 'separate',
        groupCount: first.config.groupCount ?? 2,
      }, rng);
    } else if (first.format === 'swiss') {
      draws[first.id] = drawSwissOrder(division.teams, rng);
    } else if (first.format === 'single_elim' || first.format === 'double_elim') {
      draws[first.id] = drawBracketOrder(division.teams, rng);
    }
  }
  return draws;
}

function generationInput(
  eventNo: number,
  tournamentId: string,
  resources: EventResources,
  divisions: readonly FixtureDivision[],
  draws: Readonly<Record<string, DrawSnapshot>>,
) {
  return {
    tournamentId,
    resources,
    divisions: divisions.map((division): Parameters<typeof generateTournamentSchedule>[0]['divisions'][number] => ({
      division: {
        id: division.id,
        divisionOrder: division.order,
        name: division.spec.name,
        courtNos: resources.courts.map((court) => court.courtNo),
        dayIndexes: resources.days.map((_day, index) => index),
        dayWindows: resources.days.map((day) => ({
          eventDayId: day.id, startMinute: day.startMinute, endMinute: day.endMinute,
        })),
      } satisfies Division,
      stages: division.stages,
      roster: division.teams,
    })),
    drawSnapshots: draws,
  };
}

function makeSourceStandings(
  sourceStage: StageRecord,
  sourceGenerated: GeneratedStage,
  division: FixtureDivision,
  allMatches: MatchRecord[],
): { plan: ReturnType<typeof planAdvancement>; standings: AdvancementCandidate[] } {
  const standings = buildStageStandings({ manualRankings: [],
    stage: sourceStage,
    matches: allMatches.filter((match) => match.stageId === sourceStage.id),
    teams: division.teams,
    entries: sourceGenerated.entryRows.map((entry) => ({
      teamId: entry.team_id,
      groupNo: entry.group_no ?? null,
    })),
  });
  const candidates = standings.tables.flatMap((table) => table.standings.map((standing) => ({
    teamId: standing.teamId,
    group: table.group,
    rank: standing.rank,
    ranking: { won: standing.won, pointsDiff: standing.pointsDiff, pointsFor: standing.pointsFor },
  })));
  return { plan: planAdvancement(standings), standings: candidates };
}

function planAdvancementPayload(
  eventNo: number,
  division: FixtureDivision,
  sourceStage: StageRecord,
  targetStage: StageRecord,
  generated: readonly GeneratedStage[],
  scores: Map<string, Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>>,
  overrides: AdvancementOverride[] = [],
): AdvancementPlan {
  const matches = makeMatchRecords(eventNo, [division], generated.filter((entry) => entry.stage.divisionId === division.id), scores);
  const sourceGenerated = generated.find((entry) => entry.stage.id === sourceStage.id)!;
  const { plan, standings } = makeSourceStandings(sourceStage, sourceGenerated, division, matches);
  if (plan.blockedReason !== null) throw new Error(`第 ${eventNo} 場晉級規劃受阻：${plan.blockedReason}`);
  const resolved = resolveAdvancement(plan, []);
  if (!resolved.ok) throw new Error(`第 ${eventNo} 場無法決定晉級名單：${resolved.error}`);
  const applied = applyAdvancementOverrides(resolved, overrides);
  if (applied.blockedReason) throw new Error(applied.blockedReason);
  const draw = planNextStageDraw({
    tournamentId: uuid(eventNo, 1),
    stage: targetStage,
    matches,
    order: applied.order,
    qualifiers: applied.qualifiers,
    sourceGroupCount: sourceStage.config.groupCount ?? 1,
    sourceStandings: standings,
    rng: rngFor(eventNo * 777_777 + division.order * 8_191),
    savedAdvancementSnapshot: null,
    teamNames: new Map(division.teams.map((team) => [team.id, team.name])),
  });
  if (!draw.ok) throw new Error(`第 ${eventNo} 場晉級抽籤失敗：${draw.error}`);

  const direct = new Map(draw.value.fills.map((fill) => [fill.matchId, fill]));
  const nextMatches = matches.map((match) => {
    const fill = direct.get(match.id);
    return fill === undefined ? match : { ...match, teamAId: fill.teamAId, teamBId: fill.teamBId };
  });
  const seeds = placementSeedsForStageData(
    draw.value.entryRows.map((entry) => ({
      stageId: targetStage.id,
      teamId: entry.team_id,
      seedInStage: entry.seed_in_stage ?? null,
      groupNo: entry.group_no ?? null,
    })),
    division.teams.map((team) => ({ id: team.id, teamNo: team.teamNo ?? 0 })),
  ).get(targetStage.id) ?? [];
  const propagation = planStagePropagation(targetStage, nextMatches, seeds);
  if (propagation.blocked.length > 0) {
    throw new Error(`第 ${eventNo} 場晉級後續配對受阻：${propagation.blocked.map((item) => item.matchKey).join(', ')}`);
  }
  const payload = buildAdvancementPayload(draw.value.entryRows, draw.value.fills, propagation.updates);
  return {
    divisionOrder: division.order,
    targetStageOrder: targetStage.stageOrder,
    entries: payload.entries,
    fills: payload.fills,
    snapshot: draw.value.advancementSnapshot ?? null,
  };
}

function applyAdvancementToSchedule(
  eventNo: number,
  division: FixtureDivision,
  generated: readonly GeneratedStage[],
  advancement: AdvancementPlan,
  advancementEntriesByStage: Map<string, AdvancementPlan['entries']>,
): void {
  const target = generated.find((entry) =>
    entry.stage.divisionId === division.id && entry.stage.stageOrder === advancement.targetStageOrder,
  );
  if (target === undefined) throw new Error(`第 ${eventNo} 場晉級目標階段不存在`);

  const rowById = new Map(target.rows.map((row, index) => [
    uuid(eventNo, 5, division.order, advancement.targetStageOrder, index + 1),
    row,
  ]));
  for (const fill of advancement.fills) {
    const row = rowById.get(fill.match_id);
    if (row === undefined) throw new Error(`第 ${eventNo} 場晉級 payload 指向未知場次 ${fill.match_id}`);
    row.team_a_id = fill.team_a_id;
    row.team_b_id = fill.team_b_id;
  }
  advancementEntriesByStage.set(target.stage.id, advancement.entries);
}

function planSwissRound(
  eventNo: number,
  division: FixtureDivision,
  resources: EventResources,
  generated: readonly GeneratedStage[],
  scores: Map<string, Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>>,
  buildSwissPayload: RepoHelpers['buildSwissRoundPayload'],
): unknown {
  const matches = makeMatchRecords(eventNo, [division], generated.filter((entry) => entry.stage.divisionId === division.id), scores)
    .map((match) => ({ ...match, endScores: null })) satisfies ScoredMatchRecord[];
  const swissStage = division.stages[0]!;
  if (process.env.SEED_DEBUG === '1') {
    for (const m of matches.filter((x) => x.stageId === swissStage.id && x.roundNo >= 2).slice(0, 3)) console.error('DBG', JSON.stringify(m));
  }
  const result = planSwissNextRound({
    tournamentId: uuid(eventNo, 1),
    stage: swissStage,
    stages: division.stages,
    matches,
    teams: division.teams,
    division: {
      id: division.id,
      divisionOrder: division.order,
      name: division.spec.name,
      courtNos: resources.courts.map((court) => court.courtNo),
      dayIndexes: resources.days.map((_day, index) => index),
      dayWindows: resources.days.map((day) => ({
        eventDayId: day.id, startMinute: day.startMinute, endMinute: day.endMinute,
      })),
    },
    resources,
  });
  if (!result.ok) throw new Error(`第 ${eventNo} 場瑞士制配對失敗：${result.error}`);
  return buildSwissPayload(result.value.rows as unknown as Record<string, unknown>[]);
}

function buildFixture(scenario: ScenarioSpec, repo: RepoHelpers): FixtureBuild {
  const slug = 'test-all';
  const tournamentId = uuid(scenario.number, 1);
  const startDate = dateFromOffset((scenario.number - 1) * 3);
  const { resources } = buildResources(scenario.number, startDate, scenario.dayCount);
  const divisions: FixtureDivision[] = scenario.divisions.map((spec, index) => {
    const order = index + 1;
    const divisionId = uuid(scenario.number, 2, order);
    const teams = makeRoster(scenario.number, order, spec);
    const stages = spec.stages.map((stageSpec, stageIndex): StageRecord => ({
      id: uuid(scenario.number, 4, order, stageIndex + 1),
      divisionId,
      stageOrder: stageIndex + 1,
      name: stageSpec.name,
      format: stageSpec.format,
      config: { ...stageSpec.config },
      status: 'draft',
    }));
    return {
      spec, order, id: divisionId, teams, stages,
      entries: [],
    };
  });

  assertPlanConfigs(divisions);
  const draws = generateDraws(scenario.number, divisions);
  const initial = generateTournamentSchedule(
    generationInput(scenario.number, tournamentId, resources, divisions, draws),
  );
  if (!initial.ok) throw new Error(`第 ${scenario.number} 場產生賽程失敗：${initial.error}`);

  let generated = initial.stages;
  const initialSchedulePayload = repo.buildAtomicSchedulePayload(generated);
  let adjustedSchedulePayload: unknown;
  let manualSnapshot: DrawSnapshot | undefined;
  if (scenario.manualAdjustment) {
    const stage = divisions[0]!.stages[0]!;
    const current = draws[stage.id];
    if (current?.kind !== 'group_double_elim' || current.groups.length < 2) {
      throw new Error('第 2 場找不到可交換的分組雙敗抽籤快照');
    }
    const first = current.groups[0]?.[0];
    const second = current.groups[1]?.[0];
    if (!first || !second) throw new Error('第 2 場分組雙敗快照不足兩隊');
    manualSnapshot = swapInSnapshot(current, first, second);
    const adjustedDraws = { ...draws, [stage.id]: manualSnapshot };
    const adjusted = generateTournamentSchedule(
      generationInput(scenario.number, tournamentId, resources, divisions, adjustedDraws),
    );
    if (!adjusted.ok) throw new Error(`第 2 場套用手動快照後產生賽程失敗：${adjusted.error}`);
    generated = adjusted.stages;
    adjustedSchedulePayload = repo.buildAtomicSchedulePayload(generated);
  }

  assertTournamentMatchNumbers(scenario, divisions, generated);
  const scorePlans = new Map<string, Map<string, { scoreA: number; scoreB: number; status: MatchStatus }>>();
  const advancementEntriesByStage = new Map<string, AdvancementPlan['entries']>();
  let advancement: AdvancementPlan | undefined;
  const actions: string[] = [];
  const temporaryFixture = (): FixtureBuild => ({ scenario, slug, tournamentId, startDate, resources,
    divisions, draws, generated, initialSchedulePayload, scorePlans, ids: [], matchCount: 0, lastStartMinute: 0 });
  for (const division of divisions) {
    const score = (stageOrder: number, count?: number, playingCount = 0, roundNo?: number) => {
      const directive: ScoreDirective = { divisionOrder: division.order, stageOrder, resultModel: 'rating',
        ...(count === undefined ? {} : { count, doneCount: count - playingCount, playingCount }),
        ...(roundNo === undefined ? {} : { roundNo }) };
      planScoresForDirective(scenario, directive, division, generated, scorePlans, advancementEntriesByStage);
      if (division.order === 4) {
        const plan = scorePlans.get(`${division.order}:${stageOrder}`)!;
        for (const value of plan.values()) { value.scoreA = 10; value.scoreB = 10; }
      }
      if (division.order === 6) {
        // Tie prompts support clusters of 2–8 teams, not an entire 12-team group.
        // Group 1 has two equal leaders; every other position is strictly ordered.
        const stage = generated.find(g => g.stage.id === division.stages[stageOrder - 1]!.id)!;
        const plan = scorePlans.get(`${division.order}:${stageOrder}`)!;
        for (const row of stage.rows) {
          const groupTeams = stage.entryRows.filter(e => e.group_no === row.group_no).map(e => e.team_id).sort();
          const rankA = groupTeams.indexOf(row.team_a_id!);
          const rankB = groupTeams.indexOf(row.team_b_id!);
          const tiedLeaders = row.group_no === 1 && rankA < 2 && rankB < 2;
          const value = plan.get(row.match_key)!;
          value.scoreA = tiedLeaders ? 10 : rankA < rankB ? 13 : 5;
          value.scoreB = tiedLeaders ? 10 : rankA < rankB ? 5 : 13;
        }
      }
      actions.push('set local role authenticated;', buildScoreDo(temporaryFixture(), directive));
    };
    score(1);
    if ([1, 2, 5].includes(division.order)) {
      advancement = planAdvancementPayload(scenario.number, division, division.stages[0]!, division.stages[1]!, generated, scorePlans);
      appendAdvancementSql(actions, { ...temporaryFixture(), advancement });
      applyAdvancementToSchedule(scenario.number, division, generated, advancement, advancementEntriesByStage);
      if (division.order === 2) {
        const source = generated.find(g => g.stage.id === division.stages[0]!.id)!;
        const removed = advancement.entries[0]!.team_id;
        const group = source.entryRows.find(e => e.team_id === removed)!.group_no;
        const replacement = source.entryRows.find(e => e.group_no === group && !advancement!.entries.some(a => a.team_id === e.team_id))!.team_id;
        const override: AdvancementOverride = { stageId: source.stage.id, teamId: removed, replacementTeamId: replacement, kind: 'disqualified', createdAt: today + 'T00:00:00Z' };
        const adjusted = planAdvancementPayload(scenario.number, division, division.stages[0]!, division.stages[1]!, generated, scorePlans, [override]);
        actions.push(callRpc(`public.override_advancement_v1(${tournamentLookup(slug)}, ${revisionLookup(slug)}, ${stageLookup(slug, 2, 2)}, pg_temp.resolve_logical_id(${sqlString(removed)}::uuid), 'disqualified', '虛構測試：取消資格並遞補', pg_temp.resolve_logical_id(${sqlString(replacement)}::uuid), pg_temp.remap_json_ids(${jsonSql(adjusted.entries, 'override_entries')}), pg_temp.remap_json_ids(${jsonSql(adjusted.fills, 'override_fills')}), pg_temp.remap_json_ids(${jsonSql(adjusted.snapshot, 'override_snapshot')}))`, 'override_advancement_v1'));
        applyAdvancementToSchedule(scenario.number, division, generated, adjusted, advancementEntriesByStage);
      }
      if (division.order !== 2) score(2, 3, 1);
    }
    if (division.order === 3) {
      for (let round = 2; round <= 3; round++) {
        const payload = planSwissRound(scenario.number, division, resources, generated, scorePlans, repo.buildSwissRoundPayload);
        actions.push(callRpc(`public.persist_swiss_round_v1(${tournamentLookup(slug)}, ${divisionLookup(slug, division.order)}, ${stageLookup(slug, division.order, 1)}, ${revisionLookup(slug)}, pg_temp.remap_json_ids(${jsonSql(payload, `swiss_${round}`)}))`, `persist_swiss_round_v1 round ${round}`));
        const rows = payload as Record<string, unknown>[];
        const target = generated.find(g => g.stage.id === division.stages[0]!.id)!;
        for (const row of rows) {
          const existing = target.rows.find(r => r.match_key === row.match_key);
          if (existing) Object.assign(existing, row);
        }
        score(1, undefined, 0, round);
      }
    }
  }
  const allRows = generated.flatMap((entry) => entry.rows);
  const placed = allRows.filter((row) => row.scheduled_at !== null);
  const lastStartMinute = placed.reduce((max, row) => {
    const time = row.scheduled_at!.slice(11, 16);
    const [hour, minute] = time.split(':').map(Number);
    return Math.max(max, hour! * 60 + minute!);
  }, 0);
  if (lastStartMinute > 24 * 60) {
    throw new Error(`第 ${scenario.number} 場最後開賽時間超過 19:00（${Math.floor(lastStartMinute / 60)}:${String(lastStartMinute % 60).padStart(2, '0')}）`);
  }

  const ids = logicalIdsFor(scenario.number, slug, divisions, generated);
  const swissPayload = scenario.swissNextRound
    ? planSwissRound(scenario.number, divisions[0]!, resources, generated, scorePlans, repo.buildSwissRoundPayload)
    : undefined;

  // Generated SQL uses the actual config returned by validation. Keep the
  // same values in every later product function invocation.
  const matchCount = generated.reduce((total, entry) => total + entry.rows.length, 0);
  return {
    actions,
    scenario,
    slug,
    tournamentId,
    startDate,
    resources,
    divisions,
    draws,
    generated,
    initialSchedulePayload,
    ...(adjustedSchedulePayload === undefined ? {} : { adjustedSchedulePayload }),
    ...(manualSnapshot === undefined ? {} : { manualSnapshot }),
    scorePlans,
    ...(advancement === undefined ? {} : { advancement }),
    ...(swissPayload === undefined ? {} : { swissPayload }),
    ids,
    matchCount,
    lastStartMinute,
  };
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function dollarQuote(value: string, base: string): string {
  let tag = base;
  let suffix = 0;
  while (value.includes(`$${tag}$`)) tag = `${base}_${++suffix}`;
  return `$${tag}$${value}$${tag}$`;
}

function jsonSql(value: unknown, tag: string): string {
  return `${dollarQuote(JSON.stringify(value), tag)}::jsonb`;
}

function mapRowsSql(rows: readonly LogicalIdRow[]): string {
  const values = rows.map((row) => `(${[
    sqlString(row.id),
    sqlString(row.kind),
    row.divisionOrder === null ? 'null' : String(row.divisionOrder),
    row.stageOrder === null ? 'null' : String(row.stageOrder),
    row.teamNo === null ? 'null' : String(row.teamNo),
    row.matchKey === null ? 'null' : sqlString(row.matchKey),
  ].join(', ')})`);
  return `insert into pg_temp.acceptance_id_map (
  logical_id, entity_kind, division_order, stage_order, team_no, match_key
) values\n  ${values.join(',\n  ')};`;
}

function callRpc(sql: string, label: string): string {
  return [
    'set local role authenticated;',
    'select pg_temp.begin_request();',
    `select pg_temp.assert_rpc_result(${sql}, ${sqlString(label)});`,
    'reset role;',
  ].join('\n');
}

function stageLookup(slug: string, divisionOrder: number, stageOrder: number): string {
  return `(select stage.id from public.stages as stage
  join public.divisions as division on division.id = stage.division_id
  join public.tournaments as tournament on tournament.id = division.tournament_id
  where tournament.public_slug = ${sqlString(slug)}
    and division.division_order = ${divisionOrder}
    and stage.stage_order = ${stageOrder})`;
}

function divisionLookup(slug: string, divisionOrder: number): string {
  return `(select division.id from public.divisions as division
  join public.tournaments as tournament on tournament.id = division.tournament_id
  where tournament.public_slug = ${sqlString(slug)}
    and division.division_order = ${divisionOrder})`;
}

function tournamentLookup(slug: string): string {
  return `(select tournament.id from public.tournaments as tournament
  where tournament.public_slug = ${sqlString(slug)})`;
}

function revisionLookup(slug: string): string {
  return `(select tournament.schedule_revision from public.tournaments as tournament
  where tournament.public_slug = ${sqlString(slug)})`;
}

function buildScoreDo(fixture: FixtureBuild, directive: ScoreDirective): string {
  const plan = fixture.scorePlans.get(`${directive.divisionOrder}:${directive.stageOrder}`);
  if (!plan || plan.size === 0) return '';
  const generatedStage = fixture.generated.find((entry) =>
    entry.stage.divisionId === fixture.divisions[directive.divisionOrder - 1]!.id
      && entry.stage.stageOrder === directive.stageOrder,
  )!;
  const sorted = generatedStage.rows
    .filter((row) => (directive.roundNo === undefined || row.round_no === directive.roundNo) && plan.has(row.match_key)
      && row.team_a_id !== null && row.team_a_id !== undefined
      && row.team_b_id !== null && row.team_b_id !== undefined)
    .sort((left, right) => {
      const timeDiff = Date.parse(left.scheduled_at!) - Date.parse(right.scheduled_at!);
      return timeDiff || left.court_no! - right.court_no! || left.match_no! - right.match_no!;
    });
  if (directive.roundNo === undefined && sorted.length !== plan.size) {
    throw new Error(`第 ${fixture.scenario.number} 場「${generatedStage.stage.name}」比分計畫包含未確定隊伍的場次`);
  }
  const tuples = sorted.map((row, index) => {
    const score = plan.get(row.match_key)!;
    return `(${sqlString(row.match_key)}, ${score.scoreA}, ${score.scoreB}, ${sqlString(score.status)}, ${index + 1})`;
  }).join(',\n      ');
  return `do $score$
declare
  planned record;
  current_match public.matches%rowtype;
  response jsonb;
  score_payload jsonb;
begin
  for planned in
    select values_row.match_key, values_row.score_a, values_row.score_b,
      values_row.next_status, values_row.sequence_no
    from (values
      ${tuples}
    ) as values_row(match_key, score_a, score_b, next_status, sequence_no)
    order by values_row.sequence_no
  loop
    select match_row.* into current_match
    from public.matches as match_row
    join public.stages as stage on stage.id = match_row.stage_id
    where match_row.tournament_id = ${tournamentLookup(fixture.slug)}
      and stage.division_id = ${divisionLookup(fixture.slug, directive.divisionOrder)}
      and stage.stage_order = ${directive.stageOrder}
      and match_row.match_key = planned.match_key;

    if not found
       or current_match.court_no is null
       or current_match.scheduled_at is null
       or current_match.team_a_id is null
       or current_match.team_b_id is null then
      raise exception 'score target missing or unplaced: %', planned.match_key;
    end if;

    perform pg_temp.begin_request();
    score_payload := pg_catalog.jsonb_build_object(
        'version', 1,
        'target', pg_catalog.jsonb_build_object(
          'expected', pg_catalog.jsonb_build_object(
            'id', current_match.id,
            'tournament_id', current_match.tournament_id,
            'division_id', current_match.division_id,
            'stage_id', current_match.stage_id,
            'match_key', current_match.match_key,
            'team_a_id', current_match.team_a_id,
            'team_b_id', current_match.team_b_id,
            'score_a', current_match.score_a,
            'score_b', current_match.score_b,
            'end_scores', current_match.end_scores,
            'status', current_match.status
          ),
          'next', pg_catalog.jsonb_build_object(
            'score_a', planned.score_a,
            'score_b', planned.score_b,
            'end_scores', null,
            'status', planned.next_status
          )
        )
      );
    ${directive.divisionOrder === 7 ? `if planned.sequence_no = 1 then
      score_payload := jsonb_set(score_payload, '{target,expected,actual_started_at}', coalesce(to_jsonb(current_match.actual_started_at), 'null'::jsonb), true);
      response := public.forfeit_match_v1(${tournamentLookup(fixture.slug)}, score_payload, case when planned.score_a = 0 then 'a' else 'b' end);
    else` : ''}
      response := public.correct_match_score_v1(${tournamentLookup(fixture.slug)}, ${revisionLookup(fixture.slug)}, score_payload);
    ${directive.divisionOrder === 7 ? 'end if;' : ''}
    perform pg_temp.assert_rpc_result(response, 'correct_match_score_v1 ' || planned.match_key);
  end loop;
end;
$score$;
  reset role;`;
}

function appendAdvancementSql(out: string[], fixture: FixtureBuild): void {
  const advancement = fixture.advancement;
  if (advancement === undefined) return;
  const { slug, scenario } = fixture;
  out.push(callRpc(
    `public.apply_advancement_v1(
  ${tournamentLookup(slug)},
  ${stageLookup(slug, advancement.divisionOrder, advancement.targetStageOrder)},
  ${revisionLookup(slug)},
  pg_temp.remap_json_ids(${jsonSql(advancement.entries, `adv_entries_${scenario.number}`)}),
  pg_temp.remap_json_ids(${jsonSql(advancement.fills, `adv_fills_${scenario.number}`)}),
  ${advancement.snapshot == null ? 'null' : `pg_temp.remap_json_ids(${jsonSql(advancement.snapshot, `adv_snapshot_${scenario.number}`)})`}
)`,
    'apply_advancement_v1',
  ));
}

function buildSql(fixture: FixtureBuild, ownerEmail: string, repo: RepoHelpers): string {
  const { scenario, slug } = fixture;
  const out: string[] = [
    'begin;',
    '\\set ON_ERROR_STOP on',
    'set local role postgres;',
    `do $guard$ declare owner_uuid uuid; begin
      select id into owner_uuid from auth.users where email = ${sqlString(ownerEmail)};
      if owner_uuid is null then raise exception 'owner email not found'; end if;
      if exists(select 1 from public.tournaments where public_slug = 'test-all' and owner_id <> owner_uuid) then raise exception 'test-all owner mismatch'; end if;
      if exists(select 1 from private.retired_slugs where slug = 'test-all') then raise exception 'test-all retired slug'; end if;
      perform set_config('request.jwt.claim.sub', owner_uuid::text, true);
      perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_uuid, 'role', 'authenticated')::text, true);
    end $guard$;`,
    `update public.tournaments set is_public = false, published_at = null where public_slug = 'test-all' and owner_id = current_setting('request.jwt.claim.sub')::uuid;`,
    `delete from private.slug_rename_attempts where tournament_id = (select id from public.tournaments where public_slug = 'test-all' and owner_id = current_setting('request.jwt.claim.sub')::uuid);`,
    `delete from public.tournaments where public_slug = 'test-all' and owner_id = current_setting('request.jwt.claim.sub')::uuid;`,
    `create temporary table pg_temp.acceptance_id_map (
  logical_id uuid primary key,
  entity_kind text not null,
  division_order integer,
  stage_order integer,
  team_no integer,
  match_key text
) on commit drop;`,
    `create function pg_temp.begin_request()
returns void language plpgsql as $$
declare
  p_user_id uuid := current_setting('request.jwt.claim.sub', true)::uuid;
begin
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text,
    true
  );
  perform pg_catalog.set_config('private.schedule_revision_markers', '', true);
end;
$$;`,
    `create function pg_temp.assert_rpc_result(p_result jsonb, p_label text)
returns void language plpgsql as $$
begin
  if p_result is null or p_result -> 'ok' is distinct from 'true'::jsonb then
    raise exception '% failed: %', p_label, coalesce(p_result::text, 'NULL');
  end if;
end;
$$;`,
    `create function pg_temp.resolve_logical_id(p_logical_id uuid)
returns uuid language sql stable set search_path = '' as $$
  select case map.entity_kind
    when 'tournament' then (
      select tournament.id from public.tournaments as tournament
      where tournament.public_slug = ${sqlString(slug)}
    )
    when 'division' then (
      select division.id from public.divisions as division
      join public.tournaments as tournament on tournament.id = division.tournament_id
      where tournament.public_slug = ${sqlString(slug)}
        and division.division_order = map.division_order
    )
    when 'team' then (
      select team.id from public.teams as team
      join public.divisions as division on division.id = team.division_id
      join public.tournaments as tournament on tournament.id = team.tournament_id
      where tournament.public_slug = ${sqlString(slug)}
        and division.division_order = map.division_order
        and team.team_no = map.team_no
    )
    when 'stage' then (
      select stage.id from public.stages as stage
      join public.divisions as division on division.id = stage.division_id
      join public.tournaments as tournament on tournament.id = stage.tournament_id
      where tournament.public_slug = ${sqlString(slug)}
        and division.division_order = map.division_order
        and stage.stage_order = map.stage_order
    )
    when 'match' then (
      select match_row.id from public.matches as match_row
      join public.stages as stage on stage.id = match_row.stage_id
      join public.divisions as division on division.id = stage.division_id
      join public.tournaments as tournament on tournament.id = stage.tournament_id
      where tournament.public_slug = ${sqlString(slug)}
        and division.division_order = map.division_order
        and stage.stage_order = map.stage_order
        and match_row.match_key = map.match_key
    )
    else null
  end
  from pg_temp.acceptance_id_map as map
  where map.logical_id = p_logical_id
$$;`,
    `create function pg_temp.remap_json_ids(p_value jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  item record;
  logical_uuid uuid;
  mapped_uuid uuid;
  result jsonb;
begin
  case pg_catalog.jsonb_typeof(p_value)
    when 'object' then
      select coalesce(pg_catalog.jsonb_object_agg(entry.key, pg_temp.remap_json_ids(entry.value)), '{}'::jsonb)
      into result from pg_catalog.jsonb_each(p_value) as entry;
      -- Draw snapshots require inputTeamIds sorted by the real ids, not the logical ones.
      if pg_catalog.jsonb_typeof(result -> 'inputTeamIds') = 'array' then
        result := pg_catalog.jsonb_set(result, '{inputTeamIds}', (
          select coalesce(pg_catalog.jsonb_agg(ids.team_id order by (ids.team_id #>> '{}')::uuid), '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(result -> 'inputTeamIds') as ids(team_id)
        ));
      end if;
      return result;
    when 'array' then
      select coalesce(pg_catalog.jsonb_agg(pg_temp.remap_json_ids(entry.value) order by entry.ordinality), '[]'::jsonb)
      into result from pg_catalog.jsonb_array_elements(p_value) with ordinality as entry(value, ordinality);
      return result;
    when 'string' then
      begin
        logical_uuid := (p_value #>> '{}')::uuid;
      exception when invalid_text_representation then
        return p_value;
      end;
      mapped_uuid := pg_temp.resolve_logical_id(logical_uuid);
      if mapped_uuid is null then return p_value; end if;
      return pg_catalog.to_jsonb(mapped_uuid::text);
    else
      return p_value;
  end case;
end;
$$;`,
    'grant select on pg_temp.acceptance_id_map to authenticated;',
    'grant execute on function pg_temp.begin_request() to authenticated;',
    'grant execute on function pg_temp.assert_rpc_result(jsonb, text) to authenticated;',
    'grant execute on function pg_temp.resolve_logical_id(uuid) to authenticated;',
    'grant execute on function pg_temp.remap_json_ids(jsonb) to authenticated;',
    // listed_in_directory is not an authenticated INSERT column; fixture setup runs as postgres.
    'set local role postgres;',
    `insert into public.tournaments (owner_id, name, venue, public_slug, listed_in_directory)
values (current_setting('request.jwt.claim.sub')::uuid, '功能測試（測試）', '虛構雲朵運動場', 'test-all', false);`,
  ];

  const dayValues = fixture.resources.days.map((day) =>
    `(${sqlString(day.date)}::date, ${day.dayOrder}, ${day.startMinute}, ${day.endMinute}, '[]'::jsonb)`,
  ).join(',\n  ');
  out.push(`insert into public.event_days (tournament_id, day_date, day_order, start_minute, end_minute, breaks)
select tournament.id, event_day.day_date, event_day.day_order, event_day.start_minute, event_day.end_minute, event_day.breaks
from public.tournaments as tournament
cross join (values\n  ${dayValues}\n) as event_day(day_date, day_order, start_minute, end_minute, breaks)
where tournament.public_slug = ${sqlString(slug)};`);

  const courtValues = fixture.resources.courts.map((court) =>
    `(${court.courtNo}, ${sqlString(court.name ?? '')})`,
  ).join(',\n  ');
  out.push(`insert into public.courts (tournament_id, court_no, name)
select tournament.id, court.court_no, court.name
from public.tournaments as tournament
cross join (values\n  ${courtValues}\n) as court(court_no, name)
where tournament.public_slug = ${sqlString(slug)};`);

  const divisionValues = fixture.divisions.map((division) =>
    `(${sqlString(division.spec.name)}, ${division.order})`,
  ).join(',\n  ');
  out.push(`insert into public.divisions (tournament_id, name, division_order)
select tournament.id, division.name, division.division_order
from public.tournaments as tournament
cross join (values\n  ${divisionValues}\n) as division(name, division_order)
where tournament.public_slug = ${sqlString(slug)};`);

  for (const division of fixture.divisions) {
    const rosterValues = division.teams.map((team) =>
      `(${sqlString(team.name)}, ${sqlString(team.org ?? '')}, ${team.seed ?? 'null'}, ${team.teamNo})`,
    ).join(',\n  ');
    out.push(`insert into public.teams (tournament_id, division_id, name, org, seed, team_no, leader, member_1, member_2)
select tournament.id, division.id, roster.team_name, roster.org_name, roster.seed, roster.team_no, '虛構林雲朵', '虛構陳星河', '虛構黃小石'
from public.tournaments as tournament
join public.divisions as division on division.tournament_id = tournament.id
cross join (values\n  ${rosterValues}\n) as roster(team_name, org_name, seed, team_no)
where tournament.public_slug = ${sqlString(slug)}
  and division.division_order = ${division.order};`);
    // Division resources are RPC-only (division_courts/division_days have no direct grants).
    out.push(callRpc(
      `public.replace_division_resources(
  ${tournamentLookup(slug)},
  ${divisionLookup(slug, division.order)},
  ${revisionLookup(slug)},
  (select pg_catalog.array_agg(court.id order by court.court_no)
     from public.courts as court
     join public.tournaments as tournament on tournament.id = court.tournament_id
     where tournament.public_slug = ${sqlString(slug)}),
  (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
       'event_day_id', event_day.id, 'start_minute', null, 'end_minute', null
     ) order by event_day.day_order)
     from public.event_days as event_day
     join public.tournaments as tournament on tournament.id = event_day.tournament_id
     where tournament.public_slug = ${sqlString(slug)})
)`,
      `replace_division_resources ${division.spec.name}`,
    ));
  }
  out.push('reset role;', 'set local role postgres;', mapRowsSql(fixture.ids));

  for (const division of fixture.divisions) {
    const draft: StagePlanDraft = {
      divisionId: division.id,
      expectedRevision: 0,
      stages: division.stages.map((stage) => ({
        clientKey: `stage-${division.order}-${stage.stageOrder}`,
        existingStageId: null,
        name: stage.name,
        config: stage.config,
      })),
    };
    const payload = repo.buildStagePlanWritePayload(draft);
    out.push(callRpc(
      `public.replace_division_stage_plan_v1(
  ${tournamentLookup(slug)},
  ${divisionLookup(slug, division.order)},
  ${revisionLookup(slug)},
  ${jsonSql(payload, `stage_plan_${scenario.number}_${division.order}`)}
)`,
      `replace_division_stage_plan_v1 ${division.spec.name}`,
    ));
  }

  out.push('set local role postgres;',
    `update public.tournaments set units = '{"host":["星月雲朵運動協會"]}'::jsonb where public_slug = 'test-all' and owner_id = current_setting('request.jwt.claim.sub')::uuid;`,
    `insert into public.tournament_rules (tournament_id, sections)
     values (${tournamentLookup(slug)}, '{"version":1,"sections":[{"key":"custom:abcdef01","hidden":false,"title":"測試競賽規程","body":"本賽事為虛構功能測試。採十三分制，循環賽依各組設定允許平手。"}]}'::jsonb);`);
  // INSERT clears published_at; use the owner RPC after the content exists.
  out.push(callRpc(`public.set_rules_public_v1(${tournamentLookup(slug)}, true)`, 'set_rules_public_v1'));
  out.push(callRpc(
    `public.persist_tournament_schedule(
  ${tournamentLookup(slug)},
  ${revisionLookup(slug)},
  pg_temp.remap_json_ids(${jsonSql(fixture.initialSchedulePayload, `schedule_${scenario.number}`)})
)`,
    'persist_tournament_schedule initial',
  ));

  if (fixture.manualSnapshot) {
    const stage = fixture.divisions[0]!.stages[0]!;
    out.push(callRpc(
      `public.redraw_stage_v1(
  ${tournamentLookup(slug)},
  ${stageLookup(slug, 1, stage.stageOrder)},
  ${revisionLookup(slug)},
  ${sqlString('手動調整：驗收示範')},
  pg_temp.remap_json_ids(${jsonSql(fixture.manualSnapshot, `manual_draw_${scenario.number}`)})
)`,
      'redraw_stage_v1 手動調整',
    ));
    out.push(callRpc(
      `public.persist_tournament_schedule(
  ${tournamentLookup(slug)},
  ${revisionLookup(slug)},
  pg_temp.remap_json_ids(${jsonSql(fixture.adjustedSchedulePayload, `adjusted_schedule_${scenario.number}`)})
)`,
      'persist_tournament_schedule after manual adjustment',
    ));
  }

  if (scenario.published) {
    out.push(callRpc(
      `public.publish_tournament(${tournamentLookup(slug)}, ${revisionLookup(slug)})`,
      'publish_tournament',
    ));
  }

  out.push(...(fixture.actions ?? []));
  out.push(callRpc(`public.call_matches_v1(${tournamentLookup(slug)}, ${revisionLookup(slug)},
    (select jsonb_build_array(jsonb_build_object('match_id', m.id, 'court_no', c.court_no))
      from public.matches m cross join public.courts c
      where m.tournament_id=${tournamentLookup(slug)} and c.tournament_id=m.tournament_id
        and m.stage_id=${stageLookup(slug, 2, 2)} and m.status='pending'
        and m.team_a_id is not null and m.team_b_id is not null
        and not exists(select 1 from public.matches busy where busy.tournament_id=m.tournament_id and busy.court_no=c.court_no and busy.status='playing')
      order by m.match_no,c.court_no limit 1))`, 'call_matches_v1'));
  out.push('set local role postgres;',
    `insert into public.announcements (tournament_id, body, created_by, created_at) values
      (${tournamentLookup(slug)}, '虛構公告：今日測試場次請依排程進行。', current_setting('request.jwt.claim.sub')::uuid, ${sqlString(today)}::date + time '08:00'),
      (${tournamentLookup(slug)}, '虛構公告：測試賽事報到說明。', current_setting('request.jwt.claim.sub')::uuid, ${sqlString(dateFromOffset(0))}::date + time '08:00');`);
  out.push(pushInsuranceSql());
  out.push('commit;', '');
  return out.join('\n');
}

function pushInsuranceSql(): string {
  return `reset role;
set local role postgres;
delete from public.push_outbox where tournament_id = ${tournamentLookup('test-all')};
do $insurance$ begin
  if not exists(select 1 from public.tournament_rules where tournament_id = ${tournamentLookup('test-all')} and published_at is not null) then
    raise exception 'test-all rules are not public';
  end if;
  if exists(select 1 from public.push_outbox where tournament_id = ${tournamentLookup('test-all')}) then
    raise exception 'test-all push queue is not empty';
  end if;
end $insurance$;
select (select count(*) from public.divisions where tournament_id=${tournamentLookup('test-all')}) as divisions, (select count(*) from public.stages where tournament_id=${tournamentLookup('test-all')}) as stages, (select count(*) from public.teams where tournament_id=${tournamentLookup('test-all')}) as teams, (select count(*) from public.matches where tournament_id=${tournamentLookup('test-all')}) as matches;
select d.name, s.stage_order, m.status, count(*) from public.matches m
join public.divisions d on d.id=m.division_id join public.stages s on s.id=m.stage_id
where m.tournament_id=${tournamentLookup('test-all')} group by d.name,s.stage_order,m.status order by 1,2,3;`;
}

export function inspectTestAllFixture(day: string): FixtureBuild {
  today = day;
  return buildFixture(SCENARIOS[0]!, repositoryHelpers());
}

export function generateTestAllSql(day: string, ownerEmail = 'owner@example.org', variant = 'test-all'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) !== day) throw new Error('Invalid --today');
  today = day;
  const repo = repositoryHelpers();
  const scenario = SCENARIOS[0]!;
  if (variant === 'test-all') return buildSql(buildFixture(scenario, repo), ownerEmail, repo);
  if (variant !== 's0-byes') throw new Error('Invalid --variant');
  const divisions = scenario.divisions.map(division => ['雙', '瑞'].includes(division.teamPrefix)
    ? { ...division, teamCount: division.teamCount - 1 }
    : division);
  const fixture = buildFixture({
    ...scenario,
    divisions,
    teamCount: divisions.reduce((count, division) => count + division.teamCount, 0),
  }, repo);
  return buildSql(fixture, ownerEmail, repo)
    .replaceAll("'test-all'", "'s0-byes'")
    .replace("'功能測試（測試）'", "'S0 輪空測試賽事'");
}
export function main(): void {
  const args = process.argv.slice(2);
  const options: Record<string, string> = {};
  for (let i=0;i<args.length;i++) {
    if (!['--out','--today','--owner-email','--variant'].includes(args[i]!)) throw new Error(`Unknown argument ${args[i]}`);
    options[args[i]!] = args[++i] ?? '';
  }
  if (!options['--out']) throw new Error('Required --out <dir>');
  const sql = generateTestAllSql(options['--today'] ?? today, options['--owner-email'], options['--variant']);
  mkdirSync(options['--out'], { recursive: true });
  writeFileSync(resolve(options['--out'], 'test-all.sql'), sql);
  console.log('test-all.sql generated');
}
if (process.env.SEED_TEST_ALL_NO_AUTORUN !== '1') main();
