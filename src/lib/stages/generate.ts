/**
 * Generating an event's schedule.
 *
 * One pass over the **whole event** — every division, every stage — and not one
 * division or one stage at a time. Two separate reasons, and they stack.
 *
 * Within a division, one pass over every stage in order is forced by
 * `scheduleMatches`, which takes an *ordered array of stages* and not a flat
 * match list: stage order is the only thing that keeps the final from being
 * placed against qualifying, and it cannot be recovered from the matches
 * themselves. Regenerating one stage in isolation would have to invent a
 * starting time for it, which is precisely the mistake the engine's signature
 * exists to prevent.
 *
 * Across divisions, one pass is forced by the courts. 場地是賽事層級的共用池，
 * 所以「哪一場能最早開打」這個問題只有把所有組別一起看才答得出來。一個組別一個
 * 組別分開排會有兩個後果，而且兩個都不是排程品質的問題：第二個組別會餓死（早上
 * 的時段已經被第一個組別佔完了），而且它會把比賽排到第一個組別正佔著的場地上。
 *
 * Entrants (每個組別各自成立，隊伍不跨組別)：
 *
 *   * the first stage draws from that division's roster;
 *   * every later stage draws against `advanceCount` placeholder entrants,
 *     because a bracket's *shape* — and therefore every `match_key` in it — is
 *     fixed by the size of the field, not by who qualifies. The slots persist
 *     as NULL and are filled when the previous stage completes.
 *
 * Swiss is the exception the UI has to state out loud: only round 1 can be
 * drawn, because rounds 2 and up pair by current standing. The remaining rounds
 * are reported as pending, and — since they occupy no time yet — any stage
 * after a Swiss stage will move later once they are drawn.
 *
 * 抽籤（每個組別各自的）與排程（整場賽事一次的）之所以分成兩段而不是混在一個迴
 * 圈裡，理由就是上面那條線：抽籤完全是組別內部的事，排程完全不是。
 *
 * Pure: no database, no clock. `./generate.test.ts` exercises it directly.
 */

import type {
  ExistingOccupancy,
  GeneratedBracket,
  GeneratedMatch,
  MatchKey,
  UnplacedReason,
  ScheduleConflict,
  ScheduleOutcome,
  ScheduledMatch,
  StageSchedule,
  Team,
  UnplacedMatch,
} from '@/lib/engine';
import {
  findConflicts,
  occupancyMinutes,
  isWalkover,
  applyBracketSnapshot,
  applyGroupSnapshot,
  applyGroupDoubleEliminationSnapshot,
  drawBracketOrder,
  drawGroupDoubleElimination,
  drawGroups,
  drawSwissOrder,
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateRoundRobin,
  generateSingleElimination,
  generateSwissRound1,
  snapshotMatchesInput,
  type DrawSnapshot,
  type DrawRng,
  type GroupDrawOptions,
  type SwissDrawSnapshot,
} from '@/lib/engine';
import { generateSwissFirstRoundFromDraw } from '@/lib/engine/swiss';
import type { Division } from '@/lib/divisions/types';
import { courtColumnCount } from '@/lib/divisions/types';
import {
  prepareDeadlineSearch, scheduleCandidates, type PinnedMatch, type ScheduleCandidates,
} from '@/lib/engine/scheduler';
import type { TablesInsert } from '@/lib/supabase/database.types';

import {
  bracketFieldSizeForAdvancement,
  FIELD_LABELS,
  groupAdvanceCountsFitDrawnGroups,
  validateStageConfig,
} from './config';
import { describeMatchKey, groupLabel } from './labels';
import { toMatchRows, toStageEntryRows } from './mapping';
import { eventMinute, matchKeyOf, matchRef } from './schedule';
import { isPlacedRetained, type RetainedMatch } from './retained-matches';
import type { EventResources, MatchRecord, StageRecord } from './types';
import { placeholderEntrants, toDivisionSchedule, toScheduleOptions } from './types';

export interface GeneratedStage {
  stage: StageRecord;
  entrants: Team[];
  bracket: GeneratedBracket;
  /** Snapshot used to reproduce this stage's draw, when S9a is active. */
  drawSnapshot?: DrawSnapshot;
  /** Rows ready to upsert into `matches`. */
  rows: TablesInsert<'matches'>[];
  /** Rows for `stage_entries`; empty for a stage drawn against placeholders. */
  entryRows: TablesInsert<'stage_entries'>[];
  /** Swiss only: rounds that cannot be drawn until results come in. */
  pendingRounds: number;
}

/** A moment inside the event: which day, and the minute from that day's midnight. */
export interface TimePoint {
  dayIndex: number;
  /** Minutes from midnight of that day, `0..1440`. */
  minute: number;
}

/** What one stage of one division looks like once scheduled. */
export interface StageScheduleSummary {
  stageId: string;
  stageName: string;
  stageOrder: number;
  matchCount: number;
  start: TimePoint | null;
  end: TimePoint | null;
}

/**
 * What one division looks like once scheduled: the numbers the preparation
 * page shows next to it. Counts only matches that were given a court and a time
 * (walkovers are never placed), and `end` is the end of play, not of the buffer.
 */
export interface DivisionScheduleSummary {
  divisionId: string;
  matchCount: number;
  courtsUsed: number;
  start: TimePoint | null;
  end: TimePoint | null;
  stages: StageScheduleSummary[];
}

/** Matches of one stage round that did not get a court and a time. */
export interface UnplacedRoundDiagnostic {
  stageId: string;
  stageName: string;
  stageOrder: number;
  round: number;
  unplaced: number;
  /** Playable matches in that round (walkovers excluded). */
  roundSize: number;
}

export interface DivisionUnplacedDiagnostic {
  divisionId: string;
  divisionName: string;
  unplaced: number;
  reasons: UnplacedReason[];
  rounds: UnplacedRoundDiagnostic[];
}

/**
 * Structured detail behind a failed generation. The human-readable `error`
 * string is unchanged; this is what the preparation page and the schedule
 * advice read instead of parsing it.
 */
export interface GenerationDiagnostics {
  /** Present when one division's own settings stopped generation. */
  errorDivisionId?: string;
  /** Matches that did not fit, per division, in division order. */
  unplaced: DivisionUnplacedDiagnostic[];
  /** How many conflicting pairs the self-check found. */
  conflictCount: number;
  /** Where the matches that *did* fit landed, per division. */
  divisionSummaries: DivisionScheduleSummary[];
  /** See `ScheduleOutcome.fillFallback`. */
  fillFallback?: { extraUnplaced: number };
}

/** New number of one retained (not regenerated) match, as persisted by `renumber`. */
export interface RenumberEntry {
  matchId: string;
  matchNo: number;
}

export interface GenerationSuccess {
  ok: true;
  /** Every division's stages, flattened. Each one names its own stage. */
  stages: GeneratedStage[];
  /** Things the director should read, none of which stop the write. */
  warnings: string[];
  /** One entry per generated division, in division order. */
  divisionSummaries: DivisionScheduleSummary[];
  /**
   * New numbers of the retained matches that may be renumbered (plan §6.1.2):
   * every renumberable retained match, in the order they were numbered. Empty
   * without `retainedMatches`.
   */
  renumber: RenumberEntry[];
  /** See `ScheduleOutcome.fillFallback`. */
  fillFallback?: { extraUnplaced: number };
}

export type DrawRequest =
  | { stageId: string; kind: 'groups'; teams: Team[]; options: GroupDrawOptions }
  | { stageId: string; kind: 'bracket' | 'swiss'; teams: Team[] }
  | { stageId: string; kind: 'group_double_elim'; teams: Team[]; options: GroupDrawOptions };

export function drawRequestedSnapshot(request: DrawRequest, rng: DrawRng): DrawSnapshot {
  switch (request.kind) {
    case 'groups': return drawGroups(request.teams, request.options, rng);
    case 'group_double_elim': return drawGroupDoubleElimination(request.teams, request.options, rng);
    case 'bracket': return drawBracketOrder(request.teams, rng);
    case 'swiss': return drawSwissOrder(request.teams, rng);
  }
}

export type GenerationResult =
  | GenerationSuccess
  | { ok: false; error: string; needsDraw: DrawRequest[] }
  | { ok: false; error: string; diagnostics?: GenerationDiagnostics };

/** 一個組別要排的東西：它自己的階段鏈與它自己的名單。 */
export interface DivisionGenerationInput {
  division: Division;
  /** This division's stages, in `stage_order`. */
  stages: readonly StageRecord[];
  /** This division's roster, as its first stage's entrants. */
  roster: readonly Team[];
}

type ExistingMatch = Pick<MatchRecord, 'stageId' | 'matchKey' | 'roundNo' | 'groupNo' | 'teamAId' | 'teamBId'>;

export interface GenerationInput {
  tournamentId: string;
  teamTurnaround?: boolean;
  /** 賽事層級的共用資源：比賽日與場地池。組別從裡面挑自己用得到的。 */
  resources: EventResources;
  /**
   * 這場賽事的每一個組別。
   *
   * 全部，不是其中一個。少傳一個組別不會被任何東西擋下來，而後果是它的比賽排到
   * 別的組別已經佔走的場地上——原子寫入只能保存產生器交給它的完整結果，無法替
   * 一份漏掉組別的輸入重建跨組別場地衝突。
   */
  divisions: readonly DivisionGenerationInput[];
  /**
   * Presence opts this call into persisted draw snapshots for elimination
   * stages. New round-robin draw settings require a matching snapshot even if
   * this map is omitted; legacy round-robin configs keep their old path.
   */
  drawSnapshots?: Readonly<Record<string, DrawSnapshot>>;
  /** Stored matches for adopting an opening Swiss draw from a legacy schedule. */
  existingMatches?: readonly ExistingMatch[];
  /** Existing rows whose assigned numbers and recorded coordinates must survive regeneration. */
  scoredMatches?: readonly (Pick<MatchRecord, 'stageId' | 'matchKey' | 'matchNo'> & Partial<
    Pick<MatchRecord, 'courtNo' | 'scheduledAt' | 'exactTime' | 'teamAId' | 'teamBId'>
  >)[];
  /**
   * 只為這些組別產生（plan §4.2）。不在裡面的組別不檢查就緒、不抽籤、不輸出。
   * 省略時是全部組別（舊行為）。
   */
  targetDivisionIds?: readonly string[];
  /**
   * 不在這次產生範圍裡的組別已經排好的場次。有場地且有開始時間的會變成引擎的既有
   * 佔用（補空檔模式）；可改號的會和目標新列一起依時間重新編號。省略時完全沿用
   * 舊行為。
   */
  retainedMatches?: readonly RetainedMatch[];
  /** Target matches that already have a fixed court and time. */
  pinnedMatches?: readonly PinnedMatch[];
}

/** 一個組別抽完籤、還沒排時間的狀態。 */
interface PreparedDivision {
  entry: DivisionGenerationInput;
  stages: {
    stage: StageRecord;
    entrants: Team[];
    bracket: GeneratedBracket;
    reservationMatches: GeneratedBracket['matches'];
    drawSnapshot?: DrawSnapshot;
  }[];
}

function generateBracket(
  stage: StageRecord,
  entrants: Team[],
  snapshot?: DrawSnapshot,
): GeneratedBracket {
  switch (stage.format) {
    case 'round_robin':
      return generateRoundRobin(
        [...entrants],
        stage.config,
        snapshot?.kind === 'groups' ? snapshot : undefined,
      );
    case 'swiss':
      return snapshot?.kind === 'swiss'
        ? generateSwissFirstRoundFromDraw(snapshot, stage.config)
        : generateSwissRound1([...entrants], stage.config);
    case 'single_elim':
      return generateSingleElimination(
        [...entrants],
        stage.config,
        snapshot?.kind === 'bracket' ? snapshot : undefined,
      );
    case 'double_elim':
      return generateDoubleElimination(
        [...entrants],
        stage.config,
        snapshot?.kind === 'bracket' ? snapshot : undefined,
      );
    case 'group_double_elim':
      return generateGroupDoubleElimination(
        [...entrants],
        stage.config,
        snapshot?.kind === 'group_double_elim' ? snapshot : undefined,
      );
  }
}

function swissReservations(stage: StageRecord, entrantCount: number): GeneratedBracket['matches'] {
  if (stage.format !== 'swiss') return [];

  const matchCount = Math.floor(entrantCount / 2);
  const roundCount = stage.config.roundCount ?? 1;

  return Array.from({ length: Math.max(0, roundCount - 1) }, (_unused, index) => {
    const round = index + 2;

    return Array.from({ length: matchCount }, (_slot, matchIndex) => {
      const matchNo = matchIndex + 1;

      return {
        key: `swiss:r${round}:m${matchNo}`,
        round,
        a: { kind: 'bye' as const },
        b: { kind: 'bye' as const },
        reserved: true,
      };
    });
  }).flat();
}

function groupOptions(config: StageRecord['config']): GroupDrawOptions {
  return {
    method: config.groupMethod ?? 'random',
    sameUnit: config.sameUnit ?? 'separate',
    groupCount: config.groupCount ?? 1,
  };
}

function snapshotIsApplicable(
  snapshot: DrawSnapshot,
  expectedKind: DrawSnapshot['kind'],
  entrants: readonly Team[],
  config: StageRecord['config'],
): boolean {
  if (snapshot.kind !== expectedKind) return false;
  if (!snapshotMatchesInput(snapshot, entrants, config)) return false;
  try {
    if (snapshot.kind === 'groups') applyGroupSnapshot(snapshot, entrants);
    else if (snapshot.kind === 'bracket') applyBracketSnapshot(snapshot, entrants);
    else if (snapshot.kind === 'group_double_elim') applyGroupDoubleEliminationSnapshot(snapshot, entrants);
    return true;
  } catch {
    return false;
  }
}

function adoptSwissDraw(matches: readonly ExistingMatch[], entrants: readonly Team[]): SwissDrawSnapshot | null {
  const opening = matches.filter(({ matchKey, roundNo }) => roundNo === 1 || matchKey.startsWith('swiss:r1:'));
  const byKey = new Map(opening.map((match) => [match.matchKey, match]));
  const half = Math.floor(entrants.length / 2);
  const expectedRows = Math.ceil(entrants.length / 2);
  if (opening.length !== expectedRows || byKey.size !== expectedRows) return null;

  const order: string[] = [];
  for (let index = 0; index < expectedRows; index += 1) {
    const match = byKey.get(`swiss:r1:m${index + 1}`);
    if (match === undefined || match.roundNo !== 1 || match.groupNo !== null || match.teamAId === null) return null;
    if (index < half) {
      if (match.teamBId === null) return null;
      order[index] = match.teamAId;
      order[index + half] = match.teamBId;
    } else {
      if (match.teamBId !== null) return null;
      order[half * 2] = match.teamAId;
    }
  }

  const inputTeamIds = entrants.map(({ id }) => id).sort();
  const sorted = [...order].sort();
  if (sorted.some((id, index) => id !== inputTeamIds[index])) return null;
  return { version: 1, kind: 'swiss', inputTeamIds, order };
}

function conflictMessage(conflicts: ScheduleConflict[]): string {
  const first = conflicts[0];
  const keys = first.matchKeys.map((ref) => describeMatchKey(matchKeyOf(ref))).join('、');

  return (
    `產生出來的賽程有衝突（${keys}），已經取消寫入。` +
    '請調整場地數量或各階段的單場時間後再試一次。'
  );
}

/**
 * Nothing fits. Two levers, because there are exactly two: make the day longer
 * (more days, more courts) or make each match shorter.
 *
 * 組別的名字非說不可。整場賽事一次排，排不進去的那幾場屬於**某一個**組別，而主
 * 辦方要去調的是那個組別的設定；只說「有 12 場排不進去」等於要他把每一個組別的
 * 天數與場地都翻一遍。
 */
function unplacedMessage(counts: { name: string; count: number }[]): string {
  const named = counts.map(({ name, count }) => `「${name}」有 ${count} 場`).join('、');

  return (
    `${named}排不進比賽時間裡，已經取消寫入。` +
    '請增加比賽天數或場地數量，或縮短各階段的單場時間後再試一次。'
  );
}

/**
 * 一個組別抽完它自己的籤。
 *
 * 這整段是組別內部的事，一行都沒有跨出去：名單是它自己的，階段鏈是它自己的，晉
 * 級數是它自己上一個階段說的。所以它原封不動地待在一個包裝裡，而整場賽事共用的
 * 那三件事——排程、衝突檢查、拒絕——留在外面只做一次。
 */
function prepareDivision(
  entry: DivisionGenerationInput,
  drawSnapshots: Readonly<Record<string, DrawSnapshot>> | undefined,
  existingMatches: ReadonlyMap<string, ExistingMatch[]>,
  needsDraw: DrawRequest[],
): PreparedDivision | { error: string } {
  const name = entry.division.name;
  const ordered = [...entry.stages].sort((x, y) => x.stageOrder - y.stageOrder);

  if (ordered.length === 0) {
    return { error: `「${name}」還沒有建立任何賽制階段，沒有東西可以產生。` };
  }

  const stages: PreparedDivision['stages'] = [];

  for (let index = 0; index < ordered.length; index += 1) {
    const stage = ordered[index];
    const isLastStage = index === ordered.length - 1;

    let entrants: Team[];
    let incomingCount: number;

    if (index === 0) {
      entrants = [...entry.roster];
      incomingCount = entrants.length;
    } else {
      const advanceCount = ordered[index - 1].config.advanceCount ?? null;

      if (advanceCount === null) {
        return {
          error:
            `「${name}」第 ${index} 階段「${ordered[index - 1].name}」還沒有設定` +
            `「${FIELD_LABELS.advanceCount}」，` +
            `所以無法知道有幾隊會進入「${stage.name}」。請先補上再產生賽程。`,
        };
      }

      incomingCount = advanceCount;
      entrants = placeholderEntrants(
        bracketFieldSizeForAdvancement(advanceCount, stage.config.byeRule),
      );
    }

    if (entrants.length < 2) {
      return {
        error: `「${name}」的「${stage.name}」只有 ${entrants.length} 隊，至少要 2 隊才能產生賽程。`,
      };
    }

    const checked = validateStageConfig(stage.name, stage.config, {
      entrantCount: incomingCount,
      isLastStage,
      sourceConfig: index === 0 ? undefined : ordered[index - 1]?.config,
      sourceEntrantCount: index === 0 ? null : stages[index - 1]?.entrants.length ?? null,
    });

    if (!checked.ok) {
      return { error: `「${name}」的「${stage.name}」設定有問題：${checked.error}` };
    }

    const savedSnapshot = drawSnapshots?.[stage.id];
    const hasNewGroupSettings =
      (stage.format === 'round_robin' || stage.format === 'group_double_elim') &&
      (stage.config.groupMethod !== undefined || stage.config.sameUnit !== undefined);
    // Only the opening stage has known entrants during schedule generation.
    // Later stages use adv:* placeholders until qualification completes, so
    // their fixed match graph is persisted without a draw snapshot.
    const entrantsAreKnown = index === 0;
    const swissOpening = stage.format === 'swiss' && stage.stageOrder === 1;
    const snapshotsRequired =
      entrantsAreKnown &&
      (swissOpening || stage.format === 'group_double_elim' || hasNewGroupSettings ||
        (drawSnapshots !== undefined &&
          (stage.format === 'single_elim' || stage.format === 'double_elim')));
    const expectedSnapshotKind =
      stage.format === 'group_double_elim'
        ? 'group_double_elim'
        : stage.format === 'round_robin'
        ? 'groups'
        : stage.format === 'single_elim' || stage.format === 'double_elim'
          ? 'bracket'
          : swissOpening ? 'swiss' : null;
    let drawSnapshot: DrawSnapshot | undefined;

    if (
      snapshotsRequired &&
      expectedSnapshotKind !== null &&
      savedSnapshot &&
      snapshotIsApplicable(savedSnapshot, expectedSnapshotKind, entrants, stage.config)
    ) {
      drawSnapshot = savedSnapshot;
    } else if (snapshotsRequired && swissOpening) {
      const storedMatches = existingMatches.get(stage.id);
      if (savedSnapshot === undefined && storedMatches !== undefined) {
        const adopted = adoptSwissDraw(storedMatches, entrants);
        if (adopted === null) {
          return { error: `「${name}」的「${stage.name}」首輪場次不完整或隊伍名單已變更，請先清除賽程，再重新抽籤。` };
        }
        drawSnapshot = adopted;
      } else {
        needsDraw.push({ stageId: stage.id, kind: 'swiss', teams: entrants });
      }
    } else if (snapshotsRequired && stage.format === 'round_robin') {
      needsDraw.push({ stageId: stage.id, kind: 'groups', teams: entrants, options: groupOptions(stage.config) });
    } else if (snapshotsRequired && stage.format === 'group_double_elim') {
      needsDraw.push({
        stageId: stage.id,
        kind: 'group_double_elim',
        teams: entrants,
        options: groupOptions(stage.config),
      });
    } else if (snapshotsRequired) {
      needsDraw.push({ stageId: stage.id, kind: 'bracket', teams: entrants });
    }

    const bracket = generateBracket(stage, entrants, drawSnapshot);

    // Per-group advance counts (#18) are checked against the groups this stage
    // really has: the group sizes only exist once the entrants are drawn, and
    // only the opening stage knows its entrants. Nothing is written before this.
    if (entrantsAreKnown && stage.config.groupAdvanceCounts !== undefined) {
      const groups = stage.config.groupCount ?? 1;
      const groupSizes = Array.from({ length: groups }, () => 0);
      for (const groupNo of Object.values(bracket.groupAssignments)) {
        if (groupNo >= 1 && groupNo <= groups) groupSizes[groupNo - 1] += 1;
      }
      const mismatch = groupAdvanceCountsFitDrawnGroups(stage.config, groupSizes, groupLabel);
      if (mismatch !== null) {
        return { error: `「${name}」的「${stage.name}」：${mismatch}` };
      }
    }

    if (bracket.matches.length === 0) {
      return {
        error: `「${name}」的「${stage.name}」以目前的設定產生不出任何對戰，請檢查隊伍數與賽制設定。`,
      };
    }

    stages.push({
      stage,
      entrants,
      bracket,
      reservationMatches: swissReservations(stage, entrants.length),
      ...(drawSnapshot ? { drawSnapshot } : {}),
    });
  }

  return { entry, stages };
}

/** Swiss 後輪等成績出爐才配對，但它們的時段已在賽程中預留。 */
function swissWarnings(prepared: PreparedDivision): string[] {
  const warnings: string[] = [];

  prepared.stages.forEach(({ stage }) => {
    if (stage.format !== 'swiss') return;

    const pending = Math.max(0, (stage.config.roundCount ?? 1) - 1);

    if (pending === 0) return;

    warnings.push(
      `「${prepared.entry.division.name}」的「${stage.name}」是瑞士制，這次只產生第 1 輪；` +
        `其餘 ${pending} 輪的時段已預留，會等前一輪成績輸入後再配對。`,
    );
  });

  return warnings;
}

export interface GenerationCandidates extends ScheduleCandidates {
  render: (outcome: ScheduleOutcome) => GenerationResult;
  buildStages: (placed: ScheduledMatch[]) => GeneratedStage[];
  prepareDeadlineSearch: () => ReturnType<typeof prepareDeadlineSearch>;
}

export function generateTournamentSchedule(
  given: GenerationInput, onCandidates?: (candidates: GenerationCandidates) => void,
): GenerationResult {
  if (given.divisions.length === 0) {
    return { ok: false, error: '這場賽事還沒有建立任何組別，沒有東西可以產生。' };
  }

  // 非目標組別在這裡就被拿掉：之後的就緒檢查、抽籤、排程、輸出都只看目標組別，
  // 它們已經排好的場次只透過 `retainedMatches` 進來。
  let input = given;

  if (given.targetDivisionIds !== undefined) {
    const wanted = new Set(given.targetDivisionIds);
    const divisions = given.divisions.filter((entry) => wanted.has(entry.division.id));

    if (wanted.size === 0 || divisions.length !== wanted.size) {
      return { ok: false, error: '找不到要產生賽程的組別，請重新整理頁面後再試一次。' };
    }

    input = { ...given, divisions };
  }

  // 比賽日提供引擎的時間原點，以及每場寫入時所屬的實際日期。
  const days = input.resources.days;

  if (days.length === 0) {
    return {
      ok: false,
      error:
        '這場賽事還沒有設定任何比賽日，無法把賽程時間寫進資料庫。' +
        '請先填寫比賽日期與場地，再回來產生賽程。',
    };
  }

  const eventDate = days[0].date;
  const courtCount = courtColumnCount(input.resources.courts);

  for (const { division } of input.divisions) {
    // 「有沒有日子」問的是**排得出時段的**日子，「有沒有場地」問的是**這場賽事真
    // 的有的**場地。一個組別列著 5 號場而場地池只借到 3 面，是主辦方把場地縮編之
    // 後的真實狀態；不在這裡擋下來的話，它會一路掉到「有 N 場排不進比賽時間裡」，
    // 而那句話會叫他去加天數——加幾天都沒有用。
    const playableDays = division.dayIndexes.filter((index) => index >= 0 && index < days.length);

    if (playableDays.length === 0) {
      return {
        ok: false,
        error:
          `「${division.name}」還沒有指定要在哪幾天比賽，無法排出賽程。` +
          '請先在組別設定裡選好這個組別要用的比賽日。',
      };
    }

    const usableCourts = division.courtNos.filter(
      (courtNo) => Number.isInteger(courtNo) && courtNo >= 1 && courtNo <= courtCount,
    );

    if (usableCourts.length === 0) {
      return {
        ok: false,
        error:
          `「${division.name}」還沒有指定要用哪幾面場地，無法排出賽程。` +
          '請先在組別設定裡選好這個組別要用的場地。',
      };
    }
  }

  const prepared: PreparedDivision[] = [];
  const warnings: string[] = [];
  const needsDraw: DrawRequest[] = [];
  const existingMatches = new Map<string, ExistingMatch[]>();
  for (const match of input.existingMatches ?? []) {
    const stageMatches = existingMatches.get(match.stageId);
    if (stageMatches === undefined) existingMatches.set(match.stageId, [match]);
    else stageMatches.push(match);
  }

  for (const entry of input.divisions) {
    const result = prepareDivision(entry, input.drawSnapshots, existingMatches, needsDraw);

    if ('error' in result) {
      return {
        ok: false,
        error: result.error,
        diagnostics: {
          errorDivisionId: entry.division.id,
          unplaced: [],
          conflictCount: 0,
          divisionSummaries: [],
        },
      };
    }

    prepared.push(result);
    warnings.push(...swissWarnings(result));
  }

  if (needsDraw.length > 0) {
    return {
      ok: false,
      error: '有階段需要建立或更新抽籤快照，請先抽籤後再產生賽程。',
      needsDraw,
    };
  }

  // 排程用的 `ScheduleOptions` 是**場館**的：一次呼叫只有一份，而每個組別自己的
  // 每日起訖時間跟著各自的 `DivisionSchedule` 走（見 `toDivisionSchedule`）。
  const options = toScheduleOptions(input.resources, null);
  if (input.teamTurnaround === false) options.teamTurnaround = false;
  // 交給排程器的 key 是 `(stage_id, match_key)` 的複合值，不是 `match_key` 本身。
  // `match_key` 只在一個階段裡唯一：兩個組別各有一個單循環階段，兩邊的第 1 場都
  // 叫 `rr:g1:r1:m1`，而排程器與 `findConflicts` 都是用 key 當 Map 的鍵——同名的
  // 兩場會被當成同一場，於是一場排不到時間、另一場和自己「衝突」。這和賽程頁用
  // `matchRef` 的理由是同一個，所以用的也是同一個函式。
  const divisions = prepared.map((entry) =>
    toDivisionSchedule(
      input.resources,
      entry.entry.division,
      entry.stages.map(
        (stage): StageSchedule => ({
          stageOrder: stage.stage.stageOrder,
          config: stage.stage.config,
          matches: [...stage.bracket.matches, ...stage.reservationMatches].map((match) => ({
            ...match,
            key: matchRef(stage.stage.id, match.key),
          })),
        }),
      ),
    ),
  );

  // 補空檔：保留場次中有場地且有開始時間的，變成引擎的既有佔用。場地以區間保留
  // （`courtGaps`），所以後補的組別可以塞進已排場次之間的空檔。隊伍區間含換場緩衝，
  // 並記下比賽結束時間供既有列預檢。沒有 `retainedMatches` 時不傳。
  const placedRetained = (input.retainedMatches ?? []).filter(isPlacedRetained);
  const existing: ExistingOccupancy | undefined = input.retainedMatches === undefined
    ? undefined
    : {
      courts: placedRetained.map((match) => ({
        court: match.courtNo,
        start: match.startMinute,
        end: match.startMinute + match.occupancyMinutes,
      })),
      teams: placedRetained.flatMap((match) => match.teamIds.map((teamId) => ({
        teamId,
        start: match.startMinute,
        end: match.startMinute + (input.teamTurnaround === false ? match.playMinutes : match.occupancyMinutes),
        playEnd: match.startMinute + match.playMinutes,
      }))),
      courtGaps: true,
    };

  const historicalByRef = new Map(input.scoredMatches?.flatMap((match) => {
    if (match.courtNo == null || match.scheduledAt == null || !Number.isFinite(Date.parse(match.scheduledAt))) return [];
    const startMinute = eventMinute(match.scheduledAt, eventDate);
    if (!Number.isFinite(startMinute)) return [];
    return [[matchRef(match.stageId, match.matchKey), {
      ...match, courtNo: match.courtNo, scheduledAt: match.scheduledAt, startMinute,
    }] as const];
  }));
  const pinsByRef = new Map(input.pinnedMatches?.map((pin) => [matchRef(pin.stageId, pin.matchKey), pin]));
  for (const [ref, match] of historicalByRef) {
    const { stageId, matchKey, courtNo, startMinute, teamAId, teamBId } = match;
    pinsByRef.set(ref, { stageId, matchKey, courtNo, startMinute,
      teamIds: [teamAId, teamBId].filter((team): team is string => team != null),
    });
  }
  const pins = [...pinsByRef.values()];
  const candidates = scheduleCandidates(divisions, options, existing, pins);
  let allMatches: GeneratedMatch[] | undefined;
  const occupancyByMatch = new Map(divisions.flatMap(({ stages }) => stages.flatMap(({ config, matches }) => {
    const occupancy = occupancyMinutes(config.time);
    return matches.map(({ key }) => [key, occupancy] as const);
  })));

  const buildStages = (scheduled: ScheduledMatch[]): GeneratedStage[] => {
    // 排程器回來的 key 是複合的，而 `toMatchRows` 認的是 `match_key` 本身，所以每
    // 一個階段各拆一份自己的對照表回來。
    const byRef = new Map<MatchKey, ScheduledMatch>(scheduled.map((s) => [s.key, s]));
    const placementsOf = (stageId: string, keys: readonly MatchKey[]) =>
      new Map<MatchKey, ScheduledMatch>(
        keys.flatMap((key) => {
          const placed = byRef.get(matchRef(stageId, key));

          return placed === undefined ? [] : [[key, placed] as const];
        }),
      );

    return prepared.flatMap((division) =>
      division.stages.map((entry) => {
        const scheduleMatchesForStage = [
          ...entry.bracket.matches,
          ...entry.reservationMatches,
        ];
        const rows = toMatchRows(scheduleMatchesForStage, {
          tournamentId: input.tournamentId,
          divisionId: division.entry.division.id,
          stageId: entry.stage.id,
          days,
          dayOffsets: options.dayOffsets,
          placements: placementsOf(entry.stage.id, scheduleMatchesForStage.map((match) => match.key)),
        });
        for (const row of rows) {
          const history = historicalByRef.get(matchRef(entry.stage.id, row.match_key));
          if (history !== undefined && row.scheduled_at != null) {
            row.scheduled_at = history.scheduledAt;
            if (history.exactTime !== undefined) row.exact_time = history.exactTime;
          }
        }

        return {
          stage: entry.stage,
          entrants: entry.entrants,
          bracket: entry.bracket,
          ...(entry.drawSnapshot ? { drawSnapshot: entry.drawSnapshot } : {}),
          rows,
          entryRows: toStageEntryRows(
            entry.bracket.entryOrder === undefined
              ? entry.entrants
              : [...entry.bracket.entryOrder].flatMap((teamId) => {
                  const team = entry.entrants.find((entrant) => entrant.id === teamId);
                  return team === undefined ? [] : [team];
                }),
            entry.bracket.groupAssignments,
            {
              tournamentId: input.tournamentId,
              divisionId: division.entry.division.id,
              stageId: entry.stage.id,
            },
          ),
          pendingRounds:
            entry.stage.format === 'swiss'
              ? Math.max(0, (entry.stage.config.roundCount ?? 1) - 1)
              : 0,
        };
      }),
    );
  };

  const render = (outcome: ScheduleOutcome): GenerationResult => {
    // A schedule with holes in it is worse than no schedule: the rows that did
    // get a time would be written, printed and played, and the ones that did not
    // would look exactly like walkovers (no court, no time). So the whole write
    // is refused, and the director is told how many matches did not fit.
    if (outcome.unplaced.length > 0) {
      return {
        ok: false,
        error: unplacedMessage(countUnplaced(prepared, outcome.unplaced)),
        diagnostics: {
          unplaced: describeUnplaced(prepared, outcome.unplaced),
          conflictCount: 0,
          divisionSummaries: summarizeDivisions(prepared, outcome.placed, options.dayOffsets),
          ...(outcome.fillFallback === undefined ? {} : { fillFallback: outcome.fillFallback }),
        },
      };
    }

    const scheduled = outcome.placed;

    // A self-check, not a formality. Everything downstream — the printed
    // programme, the court calls — assumes no team is in two places at once, and
    // the one moment that is cheap to verify is before anything is written.
    //
    // 一次看整場賽事，這也正是「兩個組別搶同一面場地」唯一會被抓到的地方：
    // `findConflicts` 的兩兩比對本來就不看組別，只看場地與時間。
    //
    // 這裡拿的是複合 key 那一份，和交給排程器的是同一批物件——`findConflicts` 要用
    // key 把 `ScheduledMatch` 對回 `GeneratedMatch` 才問得出隊伍，兩邊的 key 不同
    // 名就一支隊伍都對不到，而「沒有任何衝突」正是那種失敗看起來的樣子。
    allMatches ??= divisions.flatMap((division) => division.stages.flatMap((stage) => stage.matches));
    const conflicts = findConflicts(
      scheduled,
      allMatches,
      (match) => [...new Set([
        ...[match.a, match.b].flatMap((slot) => (slot.kind === 'team' ? [slot.teamId] : [])),
        ...(pinsByRef.get(match.key)?.teamIds ?? []),
      ])],
      options,
      divisions,
      input.teamTurnaround === false ? undefined
        : { newMatchKeys: new Set(scheduled.filter(({ key }) => !pinsByRef.has(key)).map(({ key }) => key)), occupancyByMatch },
    );

    if (conflicts.length > 0) {
      return {
        ok: false,
        error: conflictMessage(conflicts),
        diagnostics: {
          unplaced: [],
          conflictCount: conflicts.length,
          divisionSummaries: summarizeDivisions(prepared, scheduled, options.dayOffsets),
        },
      };
    }

    const generatedStages = buildStages(scheduled);
    const renumber = assignMatchNumbers(
      generatedStages,
      input.scoredMatches ?? [],
      input.retainedMatches ?? [],
    );

    return {
      ok: true,
      warnings,
      stages: generatedStages,
      divisionSummaries: summarizeDivisions(prepared, scheduled, options.dayOffsets),
      renumber,
      ...(outcome.fillFallback === undefined ? {} : { fillFallback: outcome.fillFallback }),
    };
  };

  onCandidates?.({
    ...candidates, render, buildStages,
    prepareDeadlineSearch: () =>
      prepareDeadlineSearch(divisions, options, existing, pins, candidates.primary),
  });
  return render(candidates.primary);
}

/** A time as a sortable number; a missing or unreadable time sorts last. */
function timeKey(timestamp: string | null): number {
  if (timestamp === null) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(timestamp);

  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

interface NumberingCandidate {
  time: number;
  court: number;
  stageOrder: number;
  matchKey: string;
  stageId: string;
  assign: (matchNo: number) => void;
}

/**
 * 場次號（plan §6.1.2）：把「目標新列」與「保留組別中可改號的列」放在一起，依
 * 時間 → 場地 → 階段順序 → match_key → stage id 排序，從 1 起逐一配號，跳過
 * 「固定號碼」。這和 `persist_division_schedules_v1` 在伺服器端重算的演算法逐位一
 * 致（時間與場地為 null 的排最後；key 用字碼順序比較，對應 SQL 的 `collate "C"`），
 * 伺服器會拿它和送去的號碼比對，不同就拒絕。
 *
 * 固定號碼＝目標組別中有比分、保留住原號的列（`scoredMatches`）＋保留組別中不可
 * 改號列的現有號碼。可改號的保留列都要出現在回傳的清單裡（即使號碼沒變），因為
 * 伺服器要求清單必須涵蓋全部可改號列。
 *
 * 目標組別裡沒有場地也沒有時間的列（輪空）不編號，除非它有保留的原號。
 */
export function assignMatchNumbers(
  generated: readonly GeneratedStage[],
  scoredMatches: readonly Pick<MatchRecord, 'stageId' | 'matchKey' | 'matchNo'>[],
  retained: readonly RetainedMatch[] = [],
): RenumberEntry[] {
  const scoredByRef = new Map(
    scoredMatches.map((match) => [matchRef(match.stageId, match.matchKey), match]),
  );
  const used = new Set<number>([
    ...scoredMatches.flatMap((match) => match.matchNo === null ? [] : [match.matchNo]),
    ...retained.flatMap((match) =>
      match.renumberable || match.matchNo === null ? [] : [match.matchNo]),
  ]);

  const candidates: NumberingCandidate[] = [];

  for (const entry of generated) {
    for (const row of entry.rows) {
      if (row.court_no === null && row.scheduled_at === null) {
        const existing = scoredByRef.get(matchRef(entry.stage.id, row.match_key));
        row.match_no = existing?.matchNo ?? null;
        continue;
      }

      const kept = scoredByRef.get(matchRef(entry.stage.id, row.match_key));

      if (kept !== undefined) {
        row.match_no = kept.matchNo;
        continue;
      }

      candidates.push({
        time: timeKey(row.scheduled_at ?? null),
        court: row.court_no ?? Number.POSITIVE_INFINITY,
        stageOrder: entry.stage.stageOrder,
        matchKey: row.match_key,
        stageId: entry.stage.id,
        assign: (matchNo) => { row.match_no = matchNo; },
      });
    }
  }

  const renumber: RenumberEntry[] = [];

  for (const match of retained) {
    if (!match.renumberable) continue;

    candidates.push({
      time: timeKey(match.scheduledAt),
      court: match.courtNo ?? Number.POSITIVE_INFINITY,
      stageOrder: match.stageOrder,
      matchKey: match.matchKey,
      stageId: match.stageId,
      assign: (matchNo) => { renumber.push({ matchId: match.id, matchNo }); },
    });
  }

  const compare = (a: number, b: number): number => a === b ? 0 : a < b ? -1 : 1;

  candidates.sort((a, b) =>
    compare(a.time, b.time)
    || compare(a.court, b.court)
    || compare(a.stageOrder, b.stageOrder)
    || (a.matchKey === b.matchKey ? 0 : a.matchKey < b.matchKey ? -1 : 1)
    || (a.stageId === b.stageId ? 0 : a.stageId < b.stageId ? -1 : 1));

  let nextNumber = 1;

  for (const candidate of candidates) {
    while (used.has(nextNumber)) nextNumber += 1;
    candidate.assign(nextNumber);
    used.add(nextNumber);
    nextNumber += 1;
  }

  return renumber;
}

/** 排不進去的比賽，依組別數出來，順序照組別自己的順序。 */
function countUnplaced(
  prepared: readonly PreparedDivision[],
  unplaced: readonly UnplacedMatch[],
): { name: string; count: number }[] {
  const byDivision = new Map<string, number>();

  for (const match of unplaced) {
    byDivision.set(match.divisionId, (byDivision.get(match.divisionId) ?? 0) + 1);
  }

  return prepared.flatMap((entry) => {
    const count = byDivision.get(entry.entry.division.id) ?? 0;

    return count === 0 ? [] : [{ name: entry.entry.division.name, count }];
  });
}

function pointAt(dayIndex: number, minute: number): TimePoint {
  return { dayIndex, minute };
}

/** 每個組別、每個階段排好之後的樣子：場數、用到幾面場地、最早開始與最晚結束。 */
function summarizeDivisions(
  prepared: readonly PreparedDivision[],
  placed: readonly ScheduledMatch[],
  dayOffsets: readonly number[],
): DivisionScheduleSummary[] {
  const absoluteOf = (point: TimePoint) => dayOffsets[point.dayIndex] + point.minute;
  const earlier = (a: TimePoint | null, b: TimePoint) => a === null || absoluteOf(b) < absoluteOf(a) ? b : a;
  const later = (a: TimePoint | null, b: TimePoint) => a === null || absoluteOf(b) > absoluteOf(a) ? b : a;
  const stageOfRef = new Map<MatchKey, string>();
  for (const division of prepared) {
    for (const entry of division.stages) {
      for (const match of [...entry.bracket.matches, ...entry.reservationMatches]) {
        stageOfRef.set(matchRef(entry.stage.id, match.key), entry.stage.id);
      }
    }
  }

  return prepared.map((division) => {
    const mine = placed.filter((match) => match.divisionId === division.entry.division.id);
    let start: TimePoint | null = null;
    let end: TimePoint | null = null;
    for (const match of mine) {
      const minute = match.startMinute - dayOffsets[match.dayIndex];
      start = earlier(start, pointAt(match.dayIndex, minute));
      end = later(end, pointAt(match.dayIndex, minute + match.durationMinutes));
    }

    const stages = division.stages.map((entry): StageScheduleSummary => {
      let stageStart: TimePoint | null = null;
      let stageEnd: TimePoint | null = null;
      let matchCount = 0;
      for (const match of mine) {
        if (stageOfRef.get(match.key) !== entry.stage.id) continue;
        const minute = match.startMinute - dayOffsets[match.dayIndex];
        matchCount += 1;
        stageStart = earlier(stageStart, pointAt(match.dayIndex, minute));
        stageEnd = later(stageEnd, pointAt(match.dayIndex, minute + match.durationMinutes));
      }
      return {
        stageId: entry.stage.id,
        stageName: entry.stage.name,
        stageOrder: entry.stage.stageOrder,
        matchCount,
        start: stageStart,
        end: stageEnd,
      };
    });

    return {
      divisionId: division.entry.division.id,
      matchCount: mine.length,
      courtsUsed: new Set(mine.map((match) => match.court)).size,
      start,
      end,
      stages,
    };
  });
}

/** 排不進去的比賽，依組別、階段、輪次數出來。 */
function describeUnplaced(
  prepared: readonly PreparedDivision[],
  unplaced: readonly UnplacedMatch[],
): DivisionUnplacedDiagnostic[] {
  const where = new Map<
    MatchKey,
    { stageId: string; stageName: string; stageOrder: number; round: number }
  >();
  const roundSizes = new Map<string, number>();
  for (const division of prepared) {
    for (const entry of division.stages) {
      for (const match of [...entry.bracket.matches, ...entry.reservationMatches]) {
        where.set(matchRef(entry.stage.id, match.key), {
          stageId: entry.stage.id,
          stageName: entry.stage.name,
          stageOrder: entry.stage.stageOrder,
          round: match.round,
        });
        if (!isWalkover(match)) {
          const key = `${entry.stage.id}:${match.round}`;
          roundSizes.set(key, (roundSizes.get(key) ?? 0) + 1);
        }
      }
    }
  }

  return prepared.flatMap((division) => {
    const mine = unplaced.filter((match) => match.divisionId === division.entry.division.id);
    if (mine.length === 0) return [];

    const rounds = new Map<string, UnplacedRoundDiagnostic>();
    for (const match of mine) {
      const at = where.get(match.key);
      if (at === undefined) continue;
      const key = `${at.stageId}:${at.round}`;
      const found = rounds.get(key);
      if (found) found.unplaced += 1;
      else rounds.set(key, { ...at, unplaced: 1, roundSize: roundSizes.get(key) ?? 0 });
    }

    return [{
      divisionId: division.entry.division.id,
      divisionName: division.entry.division.name,
      unplaced: mine.length,
      reasons: [...new Set(mine.map((match) => match.reason))],
      rounds: [...rounds.values()].sort(
        (a, b) => a.stageOrder - b.stageOrder || a.round - b.round,
      ),
    }];
  });
}
