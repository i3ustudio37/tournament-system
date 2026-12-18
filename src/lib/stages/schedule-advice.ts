/**
 * Why a division does not fit, and what would make it fit (#9).
 *
 * Pure and read-only. It is run only when the director presses 「分析原因與調整
 * 方式」, never while a page loads, because every candidate re-trials the WHOLE
 * event (`trialSchedule`) — a change for one division moves the others through
 * the shared courts, so a candidate is only believed after the full event has
 * been scheduled again.
 *
 * 1. Diagnosis: stretch the division's days to 24:00 and trial once. That gives
 *    the real finishing time, the stage that runs past closing, and — when even
 *    that does not fit — the honest answer 「一天打不完」.
 * 2. Candidates, in a fixed order (easiest for the director first):
 *      a. days / courts the event already has but this division does not use
 *      b. extend the closing time, in 30-minute steps up to 24:00
 *      c. shorten timed stages or the changeover buffer, 5 minutes at a time
 *         (binary search for the longest value that fits). An untimed stage is
 *         never "shortened": its estimate is not a limit, so the advice is to
 *         make it timed;
 *      d. narrow the placement-match scope 8 -> 4 -> 2
 *      e. add one more day, copying the previous day's hours
 *      f. add courts, from +1 up to the highest court number + 8; when it does
 *         not help it is still listed, greyed, with the reason
 * 3. At most four feasible candidates are kept (plus the greyed court one), and
 *    at most `MAX_TRIALS` trials are run; reaching the cap stops the analysis
 *    and reports what was found so far.
 */

import type { StageConfig } from '@/lib/engine';
import { END_OF_DAY_MINUTE, formatClockMinute } from '@/lib/clock-text';
import { addCalendarDays, eventDayDatesWithinSpan, MAX_EVENT_DAYS } from '@/lib/divisions/validate';
import { shortDate } from '@/lib/divisions/board';
import type { Court, Division, EventDay } from '@/lib/divisions/types';
import { divisionDayWindows } from '@/lib/divisions/types';

import type {
  DivisionScheduleSummary,
  DivisionUnplacedDiagnostic,
  DivisionGenerationInput,
  GenerationInput,
  StageScheduleSummary,
  TimePoint,
} from './generate';
import { trialSchedule } from './trial';
import type { EventResources, StageRecord } from './types';

/** Hard cap on trial runs for one analysis. */
export const MAX_TRIALS = 60;
/** Feasible candidates kept. */
export const MAX_FEASIBLE = 4;
/** Extension and shortening granularity. */
export const END_STEP_MINUTES = 30;
export const SHORTEN_STEP_MINUTES = 5;
/** A timed match is never shortened below this. */
export const MIN_TIMED_MINUTES = 20;
/** Added courts go up to the highest existing court number plus this. */
export const MAX_ADDED_COURTS = 8;

export type AdviceKind =
  | 'use_days'
  | 'use_courts'
  | 'extend_end'
  | 'shorten_time'
  | 'switch_timed'
  | 'shorten_buffer'
  | 'narrow_scope'
  | 'add_day'
  | 'add_courts';

/** Where the director goes to make the change. The UI turns this into a link. */
export type AdviceLink = 'resources' | 'division-allocation' | 'stages';

export interface PredictedEnd extends TimePoint {
  /** ISO date of that day (the added day is dated the day after the last one). */
  date: string;
}

export interface AdviceItem {
  kind: AdviceKind;
  title: string;
  why: string;
  /** False for the greyed 「增加場地」 row: it was trialled and does not help. */
  feasible: boolean;
  /** Division end of play once the change is made; `null` when it still does not fit. */
  predictedEnd: PredictedEnd | null;
  /** Ineffective rows only: matches that still do not fit. */
  stillUnplaced: number | null;
  /** Ineffective rows only: why more of this does not help. */
  ineffectiveReason: string | null;
  link: AdviceLink;
  stageId?: string;
}

export interface DiagnosedDay {
  dayIndex: number;
  date: string;
  /** 這一天開放的各段時段，依開始時間排序；整天的組別就是場館當天一段。 */
  windows: { startMinute: number; endMinute: number }[];
  /** 當天最早的起（`windows` 第一段）。 */
  startMinute: number;
  /** 當天最晚的訖（`windows` 最後一段）。 */
  endMinute: number;
  /** 各段裡被休息時間佔掉的分鐘數加總。 */
  breakMinutes: number;
}

export interface ScheduleDiagnosis {
  /** The division's days as it may use them today. */
  days: DiagnosedDay[];
  /** Playing minutes the division has: open hours minus breaks. */
  availableMinutes: number;
  /** True when stretching every day to 24:00 makes the whole event fit. */
  fitsBy2400: boolean;
  /** End of play with every day stretched to 24:00; `null` when it still does not fit. */
  neededEnd: PredictedEnd | null;
  /** Stage by stage under the stretched days; empty when it still does not fit. */
  stages: StageScheduleSummary[];
  /** A single match is longer than any window the division has. */
  matchLongerThanWindow: boolean;
}

export interface ScheduleAnalysis {
  divisionId: string;
  divisionName: string;
  /** Matches of this division that do not fit today. */
  unplaced: number;
  diagnosis: ScheduleDiagnosis;
  /** Feasible items (at most four, in candidate order), then the greyed court item if any. */
  advice: AdviceItem[];
  trialsUsed: number;
  /** The trial cap stopped the analysis before every candidate was tried. */
  capped: boolean;
}

export interface AdviceInput {
  resources: EventResources;
  /** The divisions to trial together: the whole event as it would be generated. */
  divisions: readonly DivisionGenerationInput[];
  drawSnapshots?: GenerationInput['drawSnapshots'];
  /**
   * 不在 `divisions` 裡的組別已經排好的場次。每一次試排都帶著它，讓預計時間與實際
   * 分批產生一致（plan §4.2）；省略時整場一起試排。
   */
  retainedMatches?: GenerationInput['retainedMatches'];
  /** The division that does not fit. */
  divisionId: string;
  maxTrials?: number;
}

// ---------------------------------------------------------------------------
// Trial runner
// ---------------------------------------------------------------------------

export interface TrialView {
  /** Target division fully placed, nobody else pushed out, no conflict. */
  fits: boolean;
  targetUnplaced: number;
  summary: DivisionScheduleSummary | null;
  unplacedRounds: DivisionUnplacedDiagnostic['rounds'];
  reasons: DivisionUnplacedDiagnostic['reasons'];
  /** Other divisions' unplaced counts. */
  others: Map<string, number>;
}

interface Scenario {
  resources: EventResources;
  divisions: readonly DivisionGenerationInput[];
}

class TrialBudget {
  used = 0;
  constructor(readonly max: number) {}
  get exhausted() {
    return this.used >= this.max;
  }
}

export function readTrial(
  result: ReturnType<typeof trialSchedule>['result'],
  divisionId: string,
  baselineOthers: ReadonlyMap<string, number> | null,
): TrialView {
  if (result.ok) {
    return {
      fits: true,
      targetUnplaced: 0,
      summary: result.divisionSummaries.find((entry) => entry.divisionId === divisionId) ?? null,
      unplacedRounds: [],
      reasons: [],
      others: new Map(),
    };
  }
  const diagnostics = 'diagnostics' in result ? result.diagnostics : undefined;
  if (diagnostics === undefined) {
    return {
      fits: false,
      targetUnplaced: 0,
      summary: null,
      unplacedRounds: [],
      reasons: [],
      others: new Map(),
    };
  }
  const mine = diagnostics.unplaced.find((entry) => entry.divisionId === divisionId);
  const others = new Map(
    diagnostics.unplaced
      .filter((entry) => entry.divisionId !== divisionId)
      .map((entry) => [entry.divisionId, entry.unplaced] as const),
  );
  // Another division may not be worse off than it was, or the "fix" just moves
  // the problem next door.
  const collateral = baselineOthers !== null &&
    [...others].some(([id, count]) => count > (baselineOthers.get(id) ?? 0));
  const clean = diagnostics.errorDivisionId === undefined && diagnostics.conflictCount === 0;

  return {
    fits: mine === undefined && clean && !collateral,
    targetUnplaced: mine?.unplaced ?? 0,
    summary: diagnostics.divisionSummaries.find((entry) => entry.divisionId === divisionId) ?? null,
    unplacedRounds: mine?.rounds ?? [],
    reasons: mine?.reasons ?? [],
    others,
  };
}

// ---------------------------------------------------------------------------
// Scenario edits (all copy; nothing in the input is mutated)
// ---------------------------------------------------------------------------

function editDivision(
  scenario: Scenario,
  divisionId: string,
  edit: (division: Division) => Division,
): Scenario {
  return {
    resources: scenario.resources,
    divisions: scenario.divisions.map((entry) =>
      entry.division.id === divisionId ? { ...entry, division: edit(entry.division) } : entry),
  };
}

function editStage(
  scenario: Scenario,
  stageId: string,
  edit: (stage: StageRecord) => StageRecord,
): Scenario {
  return {
    resources: scenario.resources,
    divisions: scenario.divisions.map((entry) => ({
      ...entry,
      stages: entry.stages.map((stage) => (stage.id === stageId ? edit(stage) : stage)),
    })),
  };
}

function withConfig(stage: StageRecord, patch: Partial<StageConfig>): StageRecord {
  return { ...stage, config: { ...stage.config, ...patch } };
}

function sorted(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/** 這一天有沒有任何自訂時段（兩邊都是 null 的列只是「整天」的另一種寫法）。 */
function hasCustomWindows(division: Division, day: EventDay): boolean {
  return division.dayWindows.some((window) =>
    window.eventDayId === day.id && (window.startMinute !== null || window.endMinute !== null));
}

/**
 * 設定每個比賽日**最後一段**的結束時間，其他段一律不動（所以各段仍依序、互不
 * 重疊）。診斷「延到 24:00」與「延長結束時間」共用這一個函式。
 *
 * - 整天（沒有自訂時段）：新增一列，起點是場館當天的起點；
 * - 有自訂時段：只改最後一段，並把它沒填的一邊用場館時間補齊。
 *
 * 只會寫出「兩邊都有值」的列，不再產生只填一邊的資料。
 */
export function withDayEnds(division: Division, ends: ReadonlyMap<number, number>, days: readonly EventDay[]): Division {
  let dayWindows = [...division.dayWindows];
  for (const [dayIndex, endMinute] of ends) {
    const day = days[dayIndex];
    if (day === undefined) continue;
    const mine = dayWindows
      .map((window, at) => ({ window, at }))
      .filter((entry) => entry.window.eventDayId === day.id);
    const custom = mine.filter((entry) => entry.window.startMinute !== null || entry.window.endMinute !== null);
    if (custom.length === 0) {
      dayWindows = dayWindows.filter((window) => window.eventDayId !== day.id);
      dayWindows.push({ eventDayId: day.id, startMinute: day.startMinute, endMinute });
      continue;
    }
    const startOf = (entry: { window: { startMinute: number | null } }) => entry.window.startMinute ?? day.startMinute;
    const last = custom.reduce((best, entry) => (startOf(entry) >= startOf(best) ? entry : best));
    dayWindows[last.at] = { ...last.window, startMinute: startOf(last), endMinute };
  }
  return { ...division, dayWindows };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/**
 * The smallest index in `0..count-1` whose `test` passes, assuming a larger
 * index is never worse (more courts, a shorter match). `null` when even the
 * last one fails. `test` returning `null` means the budget ran out.
 */
function firstFitting<T>(
  count: number,
  test: (index: number) => T | null | undefined,
  fits: (value: T) => boolean,
): { index: number; value: T } | 'capped' | null {
  const cache = new Map<number, T>();
  const probe = (index: number): boolean | 'capped' => {
    const known = cache.get(index);
    if (known !== undefined) return fits(known);
    const value = test(index);
    if (value === null || value === undefined) return 'capped';
    cache.set(index, value);
    return fits(value);
  };

  if (count <= 0) return null;
  const last = probe(count - 1);
  if (last === 'capped') return 'capped';
  if (!last) return null;

  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const result = probe(mid);
    if (result === 'capped') return 'capped';
    if (result) hi = mid;
    else lo = mid + 1;
  }
  const value = cache.get(lo);
  return value === undefined ? null : { index: lo, value };
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

/** 各段時間加總扣掉休息；段與段之間的空白不算。 */
function windowMinutes(day: DiagnosedDay): number {
  const open = day.windows.reduce((total, window) => total + Math.max(0, window.endMinute - window.startMinute), 0);
  return Math.max(0, open - day.breakMinutes);
}

/** The days a division may play today, with each day's hours and break minutes. */
export function describeAvailability(
  resources: EventResources,
  division: Division,
): { days: DiagnosedDay[]; availableMinutes: number } {
  const days = diagnoseDays(resources, division);
  return { days, availableMinutes: days.reduce((total, day) => total + windowMinutes(day), 0) };
}

function diagnoseDays(
  resources: EventResources,
  division: Division,
): DiagnosedDay[] {
  return sorted(division.dayIndexes).flatMap((dayIndex) => {
    const day = resources.days[dayIndex];
    if (day === undefined) return [];
    const windows = divisionDayWindows(day, division);
    // 休息時間逐段計算：每一段各自扣掉落在它裡面的休息。
    const breakMinutes = windows.reduce((sum, window) => sum + day.breaks.reduce((total, entry) => {
      const from = Math.max(window.startMinute, entry.startMinute);
      const to = Math.min(window.endMinute, entry.startMinute + entry.durationMinutes);
      return total + Math.max(0, to - from);
    }, 0), 0);
    return [{
      dayIndex,
      date: day.date,
      windows,
      startMinute: windows[0].startMinute,
      endMinute: windows[windows.length - 1].endMinute,
      breakMinutes,
    }];
  });
}

/** Ceil to the next 30 minutes. */
function ceilToStep(minute: number): number {
  return Math.ceil(minute / END_STEP_MINUTES) * END_STEP_MINUTES;
}

function endOf(
  summary: DivisionScheduleSummary | null,
  resources: EventResources,
  extraDay?: { date: string },
): PredictedEnd | null {
  const point = summary?.end ?? null;
  if (point === null) return null;
  const date = resources.days[point.dayIndex]?.date
    ?? (point.dayIndex === resources.days.length ? extraDay?.date : undefined)
    ?? '';
  return { ...point, date };
}

function untimedEstimate(config: StageConfig): number {
  const time = config.time;
  return time.mode === 'ends'
    ? (time.endsLimit ?? 0) * (time.minutesPerEnd ?? 0)
    : (time.minutes ?? 0);
}

export function adviseScheduleFit(input: AdviceInput): ScheduleAnalysis {
  const budget = new TrialBudget(input.maxTrials ?? MAX_TRIALS);
  const target = input.divisions.find((entry) => entry.division.id === input.divisionId);
  if (target === undefined) throw new Error('adviseScheduleFit: unknown division');

  const base: Scenario = { resources: input.resources, divisions: input.divisions };
  const resourcesOf = (scenario: Scenario) => scenario.resources;
  let baselineOthers: Map<string, number> | null = null;

  const run = (scenario: Scenario): TrialView | null => {
    if (budget.exhausted) return null;
    budget.used += 1;
    const { result } = trialSchedule({
      tournamentId: 'trial',
      resources: resourcesOf(scenario),
      divisions: scenario.divisions,
      ...(input.drawSnapshots === undefined ? {} : { drawSnapshots: input.drawSnapshots }),
      ...(input.retainedMatches === undefined ? {} : { retainedMatches: input.retainedMatches }),
    });
    return readTrial(result, input.divisionId, baselineOthers);
  };

  const division = target.division;
  const divisionName = division.name;
  const stages = [...target.stages].sort((a, b) => a.stageOrder - b.stageOrder);

  // Baseline: the failure the director is looking at.
  const baseline = run(base);
  baselineOthers = baseline?.others ?? new Map();
  const unplaced = baseline?.targetUnplaced ?? 0;

  const { days: diagnosedDays, availableMinutes } = describeAvailability(input.resources, division);

  // 1. Diagnosis: every day to 24:00.
  const stretched = new Map(division.dayIndexes.map((index) => [index, END_OF_DAY_MINUTE] as const));
  const diagnosisView = run(editDivision(base, division.id,
    (entry) => withDayEnds(entry, stretched, input.resources.days)));
  const diagnosis: ScheduleDiagnosis = {
    days: diagnosedDays,
    availableMinutes,
    fitsBy2400: diagnosisView?.fits === true,
    neededEnd: diagnosisView?.fits ? endOf(diagnosisView.summary, input.resources) : null,
    stages: diagnosisView?.fits ? diagnosisView.summary?.stages ?? [] : [],
    matchLongerThanWindow: baseline?.reasons.includes('no_window') === true,
  };

  const feasible: AdviceItem[] = [];
  let ineffective: AdviceItem | null = null;
  let capped = diagnosisView === null || baseline === null;
  const full = () => feasible.length >= MAX_FEASIBLE;
  const keep = (item: AdviceItem) => { if (!full()) feasible.push(item); };
  const markCapped = () => { capped = true; };

  const poolCourts = [...input.resources.courts].sort((a, b) => a.courtNo - b.courtNo);
  const days = input.resources.days;

  // a1. Days the event already has but this division does not use.
  if (!capped && !full()) {
    const unusedDays = days.map((_unused, index) => index)
      .filter((index) => !division.dayIndexes.includes(index));
    if (unusedDays.length > 0) {
      const found = firstFitting(unusedDays.length, (index) => run(editDivision(base, division.id,
        (entry) => ({ ...entry, dayIndexes: sorted([...entry.dayIndexes, ...unusedDays.slice(0, index + 1)]) }))),
      (view) => view.fits);
      if (found === 'capped') markCapped();
      else if (found !== null) {
        const added = unusedDays.slice(0, found.index + 1);
        const names = added.map((index) => `第 ${index + 1} 天（${shortDate(days[index].date)}）`).join('、');
        keep({
          kind: 'use_days',
          title: `把${names}也分配給${divisionName}`,
          why: `賽事已有${added.length > 1 ? '這幾天' : '這一天'}，但${divisionName}目前沒有使用；後面的階段可以移到${added.length > 1 ? '那幾天' : '隔天'}。`,
          feasible: true,
          predictedEnd: endOf(found.value.summary, input.resources),
          stillUnplaced: null,
          ineffectiveReason: null,
          link: 'division-allocation',
        });
      }
    }
  }

  // a2. Courts the event already has but this division does not use.
  if (!capped && !full()) {
    const unusedCourts = poolCourts.filter((court) => !division.courtNos.includes(court.courtNo));
    if (unusedCourts.length > 0) {
      const found = firstFitting(unusedCourts.length, (index) => run(editDivision(base, division.id,
        (entry) => ({
          ...entry,
          courtNos: sorted([...entry.courtNos, ...unusedCourts.slice(0, index + 1).map((court) => court.courtNo)]),
        }))),
      (view) => view.fits);
      if (found === 'capped') markCapped();
      else if (found !== null) {
        const added = unusedCourts.slice(0, found.index + 1).map((court) => court.courtNo);
        keep({
          kind: 'use_courts',
          title: `把場地 ${added.join('、')} 也分配給${divisionName}`,
          why: `賽事已有這${added.length > 1 ? '幾' : ''}面場地，但${divisionName}目前沒有使用。`,
          feasible: true,
          predictedEnd: endOf(found.value.summary, input.resources),
          stillUnplaced: null,
          ineffectiveReason: null,
          link: 'division-allocation',
        });
      }
    }
  }

  // b. Extend the closing time, from what the diagnosis found.
  if (!capped && !full() && diagnosis.fitsBy2400 && diagnosisView?.summary) {
    const lastEndByDay = new Map<number, number>();
    for (const stage of diagnosisView.summary.stages) {
      if (stage.end === null) continue;
      lastEndByDay.set(stage.end.dayIndex, Math.max(lastEndByDay.get(stage.end.dayIndex) ?? 0, stage.end.minute));
    }
    const needed = diagnosedDays.filter((day) => {
      const end = lastEndByDay.get(day.dayIndex);
      return end !== undefined && end > day.endMinute;
    });
    if (needed.length > 0) {
      // 有自訂時段的日子，最後一段先只延到場館當天結束為止（連到組別分配）；
      // 排出來的比賽已經晚過場館時間才需要延過去，那就得連同場館時間一起延長
      // （RPC 規定時段必須在場館時間內，所以連到 `resources`）。整天的日子維持
      // 現行行為：可延到 24:00，連到 `resources`。
      const venueEnd = (dayIndex: number) => days[dayIndex].endMinute;
      const isCustom = (dayIndex: number) => hasCustomWindows(division, days[dayIndex]);
      const beyondVenue = needed.some((day) => isCustom(day.dayIndex)
        && lastEndByDay.get(day.dayIndex)! > venueEnd(day.dayIndex));
      const capOf = (dayIndex: number) =>
        isCustom(dayIndex) && !beyondVenue ? venueEnd(dayIndex) : END_OF_DAY_MINUTE;
      const stepsToCap = Math.max(
        ...needed.map((day) => Math.ceil((capOf(day.dayIndex) - ceilToStep(lastEndByDay.get(day.dayIndex)!)) / END_STEP_MINUTES)),
      );
      const endsAt = (steps: number) => new Map(needed.map((day) => [
        day.dayIndex,
        Math.min(capOf(day.dayIndex), ceilToStep(lastEndByDay.get(day.dayIndex)!) + steps * END_STEP_MINUTES),
      ] as const));
      const found = firstFitting(Math.max(1, stepsToCap + 1), (steps) => run(editDivision(base, division.id,
        (entry) => withDayEnds(entry, endsAt(steps), days))),
      (view) => view.fits);
      if (found === 'capped') markCapped();
      else if (found !== null) {
        const ends = endsAt(found.index);
        const parts = needed.map((day) => `${shortDate(day.date)} ${formatClockMinute(ends.get(day.dayIndex)!)}`);
        const customOnly = !beyondVenue && needed.every((day) => isCustom(day.dayIndex));
        keep({
          kind: 'extend_end',
          title: beyondVenue
            ? (needed.length === 1
              ? `延長場館時間，並把最後一段延到 ${formatClockMinute(ends.get(needed[0].dayIndex)!)}`
              : `延長場館時間，並把各天最後一段延長：${parts.join('、')}`)
            : (needed.length === 1
              ? `結束時間延到 ${formatClockMinute(ends.get(needed[0].dayIndex)!)}`
              : `各天結束時間延長：${parts.join('、')}`),
          why: beyondVenue ? '組別時段必須在場館開放時間內，所以場館時間也要一起延長。' : '場館能延長的話最簡單。',
          feasible: true,
          predictedEnd: endOf(found.value.summary, input.resources),
          stillUnplaced: null,
          ineffectiveReason: null,
          link: customOnly ? 'division-allocation' : 'resources',
        });
      }
    }
  }

  // c. Shorten timed stages / switch untimed stages to timed / shrink buffers.
  for (const stage of stages) {
    if (capped || full()) break;
    const time = stage.config.time;
    if (time.mode === 'timed') {
      const current = time.minutes ?? 0;
      const values = shrinkSteps(current, MIN_TIMED_MINUTES);
      if (values.length === 0) continue;
      const found = firstFitting(values.length, (index) => run(editStage(base, stage.id,
        (entry) => withConfig(entry, { time: { ...entry.config.time, minutes: values[index] } }))),
      (view) => view.fits);
      if (found === 'capped') { markCapped(); break; }
      if (found !== null) {
        keep({
          kind: 'shorten_time',
          title: `「${stage.name}」每場縮短為 ${values[found.index]} 分鐘`,
          why: `${stage.name}目前是限時 ${current} 分鐘。`,
          feasible: true,
          predictedEnd: endOf(found.value.summary, input.resources),
          stillUnplaced: null,
          ineffectiveReason: null,
          link: 'stages',
          stageId: stage.id,
        });
      }
    } else {
      const estimate = untimedEstimate(stage.config);
      const values = shrinkSteps(estimate, MIN_TIMED_MINUTES);
      if (values.length === 0) continue;
      const found = firstFitting(values.length, (index) => run(editStage(base, stage.id,
        (entry) => withConfig(entry, {
          time: { mode: 'timed', minutes: values[index], bufferMinutes: entry.config.time.bufferMinutes },
        }))),
      (view) => view.fits);
      if (found === 'capped') { markCapped(); break; }
      if (found !== null) {
        keep({
          kind: 'switch_timed',
          title: `「${stage.name}」改成限時 ${values[found.index]} 分鐘`,
          why: `${stage.name}目前不限時（預估 ${estimate} 分鐘），預估不是上限，改成限時才會真的縮短；也可以降低目標分數，讓比賽自然打得短。`,
          feasible: true,
          predictedEnd: endOf(found.value.summary, input.resources),
          stillUnplaced: null,
          ineffectiveReason: null,
          link: 'stages',
          stageId: stage.id,
        });
      }
    }
  }

  if (!capped && !full()) {
    const withBuffer = stages.filter((stage) => stage.config.time.bufferMinutes > 0);
    const maxBuffer = Math.max(0, ...withBuffer.map((stage) => stage.config.time.bufferMinutes));
    const stepsCount = Math.ceil(maxBuffer / SHORTEN_STEP_MINUTES);
    if (stepsCount > 0) {
      const bufferAt = (index: number, buffer: number) =>
        Math.max(0, buffer - (index + 1) * SHORTEN_STEP_MINUTES);
      const found = firstFitting(stepsCount, (index) => run({
        resources: base.resources,
        divisions: base.divisions.map((entry) => entry.division.id !== division.id ? entry : ({
          ...entry,
          stages: entry.stages.map((stage) => stage.config.time.bufferMinutes > 0
            ? withConfig(stage, { time: { ...stage.config.time, bufferMinutes: bufferAt(index, stage.config.time.bufferMinutes) } })
            : stage),
        })),
      }), (view) => view.fits);
      if (found === 'capped') markCapped();
      else if (found !== null) {
        const cut = (found.index + 1) * SHORTEN_STEP_MINUTES;
        keep({
          kind: 'shorten_buffer',
          title: `場間緩衝各縮短 ${cut} 分鐘（最多縮到 0）`,
          why: '換場緩衝是每場比賽後場地空出來的時間。',
          feasible: true,
          predictedEnd: endOf(found.value.summary, input.resources),
          stillUnplaced: null,
          ineffectiveReason: null,
          link: 'stages',
        });
      }
    }
  }

  // d. Narrow the placement scope 8 -> 4 -> 2.
  for (const stage of stages) {
    if (capped || full()) break;
    const current = stage.config.placementScope;
    if (current === undefined || current <= 2) continue;
    const values = ([4, 2] as const).filter((value) => value < current);
    // Widest scope first, so the first one that fits is the best one.
    for (let index = 0; index < values.length; index += 1) {
      const view = run(editStage(base, stage.id, (entry) => withConfig(entry, { placementScope: values[index] })));
      if (view === null) { markCapped(); break; }
      if (!view.fits) continue;
      keep({
        kind: 'narrow_scope',
        title: `名次賽從「前 ${current} 名」改成「前 ${values[index]} 名」`,
        why: `${stage.name}少打第 ${values[index] + 1}～${current} 名的名次賽。`,
        feasible: true,
        predictedEnd: endOf(view.summary, input.resources),
        stillUnplaced: null,
        ineffectiveReason: null,
        link: 'stages',
        stageId: stage.id,
      });
      break;
    }
  }

  // e. Add a day, copying the previous day's hours.
  const last = days.at(-1);
  const additionalDate = last === undefined ? null : addCalendarDays(last.date, 1);
  if (!capped && !full() && !feasible.some((item) => item.kind === 'use_days')
    && last !== undefined && days.length < MAX_EVENT_DAYS
    && additionalDate !== null && eventDayDatesWithinSpan(days[0].date, additionalDate)) {
    const windows = divisionDayWindows(last, division);
    const added: EventDay = {
      id: 'trial-extra-day',
      date: additionalDate,
      dayOrder: last.dayOrder + 1,
      startMinute: windows[0].startMinute,
      endMinute: windows[windows.length - 1].endMinute,
      breaks: last.breaks,
    };
    // 前一天有多段時，新的一天也複製同樣的各段，而不是把中間的空白也算進去。
    const copiedWindows = windows.length > 1 || hasCustomWindows(division, last)
      ? windows.map((window) => ({ eventDayId: added.id, ...window }))
      : [];
    const view = run({
      resources: { ...input.resources, days: [...days, added] },
      divisions: editDivision(base, division.id,
        (entry) => ({
          ...entry,
          dayIndexes: sorted([...entry.dayIndexes, days.length]),
          dayWindows: [...entry.dayWindows, ...copiedWindows],
        })).divisions,
    });
    if (view === null) markCapped();
    else if (view.fits) {
      keep({
        kind: 'add_day',
        title: `加開一天（${shortDate(added.date)}），開放時間 ${windows.map((window) => `${formatClockMinute(window.startMinute)}–${formatClockMinute(window.endMinute)}`).join('、')}`,
        why: '沿用前一天的開放時間；後面的階段可以移到新的一天。',
        feasible: true,
        predictedEnd: endOf(view.summary, input.resources, added),
        stillUnplaced: null,
        ineffectiveReason: null,
        link: 'resources',
      });
    }
  }

  // f. Add courts: from +1, the fewest that fit; greyed out when none does.
  if (!budget.exhausted) {
    const highest = poolCourts.reduce((max, court) => Math.max(max, court.courtNo), 0);
    const withCourts = (count: number): Scenario => {
      const created: Court[] = Array.from({ length: count }, (_unused, index) => ({
        id: `trial-court-${highest + index + 1}`,
        courtNo: highest + index + 1,
        name: null,
      }));
      return editDivision(
        { resources: { ...input.resources, days, courts: [...input.resources.courts, ...created] }, divisions: base.divisions },
        division.id,
        (entry) => ({ ...entry, courtNos: sorted([...entry.courtNos, ...created.map((court) => court.courtNo)]) }),
      );
    };
    const probe = (count: number) => run(withCourts(count));

    const widest = probe(MAX_ADDED_COURTS);
    if (widest === null) markCapped();
    else if (!widest.fits) {
      ineffective = {
        kind: 'add_courts',
        title: `增加 ${MAX_ADDED_COURTS} 面場地（共 ${division.courtNos.length + MAX_ADDED_COURTS} 面）`,
        why: '',
        feasible: false,
        predictedEnd: null,
        stillUnplaced: widest.targetUnplaced,
        ineffectiveReason: courtReason(widest, division.courtNos.length + MAX_ADDED_COURTS),
        link: 'resources',
      };
    } else if (!full()) {
      const found = firstFitting(MAX_ADDED_COURTS, (index) => index === MAX_ADDED_COURTS - 1 ? widest : probe(index + 1),
        (view) => view.fits);
      if (found === 'capped') markCapped();
      else if (found !== null) {
        const count = found.index + 1;
        keep({
          kind: 'add_courts',
          title: `增加 ${count} 面場地（共 ${division.courtNos.length + count} 面）`,
          why: `場地不夠才排不進；加到 ${division.courtNos.length + count} 面就排得下。`,
          feasible: true,
          predictedEnd: endOf(found.value.summary, input.resources),
          stillUnplaced: null,
          ineffectiveReason: null,
          link: 'resources',
        });
      }
    }
  }

  return {
    divisionId: division.id,
    divisionName,
    unplaced,
    diagnosis,
    advice: ineffective === null ? feasible : [...feasible, ineffective],
    trialsUsed: budget.used,
    capped,
  };
}

/** `current - 5`, `current - 10`, … down to `floor`. Largest value first. */
function shrinkSteps(current: number, floor: number): number[] {
  const values: number[] = [];
  for (let value = current - SHORTEN_STEP_MINUTES; value >= floor; value -= SHORTEN_STEP_MINUTES) {
    values.push(value);
  }
  return values;
}

/** Why more courts do not help, from what is still unplaced. */
function courtReason(view: TrialView, courtCount: number): string {
  const rounds = view.unplacedRounds;
  const widest = rounds.reduce((max, round) => Math.max(max, round.roundSize), 0);
  const stage = rounds.find((round) => round.roundSize === widest);
  if (stage !== undefined && widest > 0 && widest <= courtCount) {
    return `「${stage.stageName}」每一輪最多 ${widest} 場，場地多了也要等上一輪打完。`;
  }
  return `加到 ${courtCount} 面後，仍有 ${view.targetUnplaced} 場排不進。`;
}
