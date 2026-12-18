/**
 * The model behind the 產生賽程 page (#9): per division, the five checks
 * (隊伍、賽制、比賽日、場地、時間) and what a trial says about the time.
 *
 * Pure. The page computes it on the server from the trusted rows and hands the
 * plain result to `GeneratePanel`; nothing here writes.
 *
 * The trial runs over the divisions that pass the four setup checks. A division
 * that is not ready cannot be scheduled, and leaving it out lets the others
 * still show their times — so while any division is missing something the times
 * are indications, and may move once it is filled in and takes its share of the
 * courts.
 */

import type { CourtSharing, Team } from '@/lib/engine';
import { divisionsShareCourts, LEGACY_COURT_SHARING, otherCourtSharing } from '@/lib/tournaments/court-sharing';
import { shortDate, shortDateWithWeekday } from '@/lib/divisions/board';
import type { Division, EventSchedule } from '@/lib/divisions/types';
import { courtColumnCount } from '@/lib/divisions/types';
import { formatClockMinute } from '@/lib/clock-text';

import type {
  DivisionGenerationInput,
  DivisionScheduleSummary,
  GenerationInput,
  GenerationResult,
  TimePoint,
  UnplacedRoundDiagnostic,
} from './generate';
import { stageFormatLabel } from './labels';
import {
  classifyGeneration,
  stagesWithMatchesOf,
  type DivisionGenerationStatus,
} from './generation-status';
import {
  summarizeStoredDivision,
  toRetainedMatches,
  type RetainableMatch,
  type RetainedMatch,
} from './retained-matches';
import { describeAvailability, type DiagnosedDay, type ScheduleAnalysis } from './schedule-advice';
import { trialSchedule } from './trial';
import type { StageRecord } from './types';

export type CheckKey = 'teams' | 'stages' | 'days' | 'courts' | 'time';
export type CheckState = 'ok' | 'warn' | 'wait';
/** Where a check's 「修改 →」 goes; the panel maps it to a link. */
export type CheckTarget = 'teams' | 'stages' | 'days' | 'courts' | 'analyze';

export interface DivisionCheck {
  key: CheckKey;
  label: string;
  state: CheckState;
  value: string;
  extra?: string;
  linkLabel: string | null;
  target: CheckTarget | null;
}

export type DivisionFit =
  | { state: 'waiting' }
  | { state: 'fits'; summary: DivisionScheduleSummary; closingMinute: number | null }
  | {
    state: 'unplaced';
    unplaced: number;
    rounds: UnplacedRoundDiagnostic[];
    availability: { days: DiagnosedDay[]; availableMinutes: number };
    closingMinute: number | null;
  }
  | { state: 'error'; message: string };

export interface DivisionReadiness {
  id: string;
  name: string;
  /** The four setup checks pass (the time check is separate). */
  ready: boolean;
  teamCount: number;
  stageCount: number;
  /** 賽制 in one line, e.g. 預賽（分組循環，3 組）→ 決賽（單敗淘汰）. */
  stageSummary: string | null;
  /** Usable court numbers, for the 「顯示全部」 dialog. */
  courtNos: number[];
  checks: DivisionCheck[];
  fit: DivisionFit;
  /**
   * 已產生／可產生／未就緒（plan §5）。已產生組別的 `fit` 是從已存的場次讀回的實際
   * 時間，不是試排。
   */
  generation: DivisionGenerationStatus;
}

export interface GenerateReadiness {
  divisions: DivisionReadiness[];
  readyCount: number;
  total: number;
  /** At least one stage in the trial was drawn with the temporary fixed-seed draw. */
  temporaryDraw: boolean;
  /** The whole event, as `generateSchedule` would try it; its error is the page's blocker. */
  fullResult: GenerationResult;
  /** 共用場地排法（#44）：目前的設定，以及全部重新產生時兩種排法的試排比較。 */
  courtSharing: CourtSharingSummary;
}

/** 一次整場試排的結果：最晚結束時間與排不進的場數。 */
export interface TrialTotals {
  end: TimePoint | null;
  unplaced: number;
}

export interface CourtSharingSummary {
  policy: CourtSharing;
  /** 至少兩個組別列了同一面場地；沒有時設定不影響賽程，也不比較。 */
  sharesCourts: boolean;
  /**
   * 全部重新產生（所有組別一起進引擎）時，目前排法與另一種排法各自的試排結果
   * （plan §6、§11.1 第 9 題）。任一個試排沒有算出結果（例如有組別未就緒）就是
   * `null`。
   */
  comparison: { current: TrialTotals; other: { policy: CourtSharing; totals: TrialTotals } } | null;
  /**
   * 「輪流＋不補」的整場試排退回成「補」（#44 待決 1）：不補時會多幾場排不進。
   * 只看全部重新產生的試排；沒有退回時是 `null`。
   */
  fillFallback: { extraUnplaced: number } | null;
}

/** What crosses to the browser: everything but the full generation result. */
export type GenerateReadinessView = Omit<GenerateReadiness, 'fullResult'>;

export interface ReadinessInput {
  schedule: EventSchedule;
  teams: readonly (Team & { divisionId: string })[];
  stages: readonly StageRecord[];
  drawSnapshots?: GenerationInput['drawSnapshots'];
  /**
   * 現有的場次。有的話：每個階段都有場次的組別是「已產生」，試排只把「可產生」的組
   * 別當目標、其餘組別的場次當保留場次（讓預計時間與實際產生一致）。省略時行為與
   * 以前完全相同。
   */
  matches?: readonly RetainableMatch[];
}

type ReadinessTrialInput = ReadinessInput & Pick<GenerationInput, 'teamTurnaround'>;

const MIN_TEAMS = 2;

// ---------------------------------------------------------------------------
// Copy helpers (pure, shared with the panel)
// ---------------------------------------------------------------------------

/** `80` → `1 小時 20 分`; `40` → `40 分鐘`; `120` → `2 小時`. */
export function formatDuration(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return `${rest} 分鐘`;
  return rest === 0 ? `${hours} 小時` : `${hours} 小時 ${rest} 分`;
}

/**
 * A moment as text. A one-day event leaves the date out; a multi-day one says
 * which day (`10/11 11:50`).
 */
export function formatTimePoint(point: TimePoint, dates: readonly string[], withDate = dates.length > 1): string {
  const clock = formatClockMinute(point.minute);
  const date = dates[point.dayIndex];
  return withDate && date !== undefined ? `${shortDate(date)} ${clock}` : clock;
}

/** `預計 08:00–16:40` for a fitting division. */
export function estimateRange(summary: DivisionScheduleSummary, dates: readonly string[]): string | null {
  if (summary.start === null || summary.end === null) return null;
  return `預計 ${formatTimePoint(summary.start, dates)}–${formatTimePoint(summary.end, dates)}`;
}

/**
 * How the finish compares with closing: 比關門 18:00 早 1 小時 20 分, or 剛好在
 * 關門時結束. `closingMinute` is the division's closing time on the last day.
 */
export function closingMargin(end: TimePoint, closingMinute: number | null): string | null {
  if (closingMinute === null) return null;
  const clock = formatClockMinute(closingMinute);
  const difference = closingMinute - end.minute;
  if (difference === 0) return `剛好在關門 ${clock} 時結束`;
  return difference > 0
    ? `比關門 ${clock} 早 ${formatDuration(difference)}`
    : `比關門 ${clock} 晚 ${formatDuration(-difference)}`;
}

/** 決賽第 2～4 輪，共 12 場. Rounds are grouped by stage, in stage order. */
export function describeUnplacedRounds(rounds: readonly UnplacedRoundDiagnostic[]): string[] {
  const byStage = new Map<string, UnplacedRoundDiagnostic[]>();
  for (const round of rounds) byStage.set(round.stageId, [...(byStage.get(round.stageId) ?? []), round]);

  return [...byStage.values()].map((entries) => {
    const sortedRounds = [...entries].sort((a, b) => a.round - b.round);
    const total = sortedRounds.reduce((sum, entry) => sum + entry.unplaced, 0);
    const numbers = sortedRounds.map((entry) => entry.round);
    const contiguous = numbers.every((number, index) => index === 0 || number === numbers[index - 1] + 1);
    const label = numbers.length === 1
      ? `第 ${numbers[0]} 輪`
      : contiguous
        ? `第 ${numbers[0]}～${numbers[numbers.length - 1]} 輪`
        : `第 ${numbers.join('、')} 輪`;
    return `${sortedRounds[0].stageName}${label}，共 ${total} 場`;
  });
}

/** 一天的開放時間，多段時逐段列出：「10/10（六）08:00–10:00、13:00–15:00」。 */
function describeDayHours(day: DiagnosedDay): string {
  return `${shortDateWithWeekday(day.date)}${day.windows
    .map((window) => `${formatClockMinute(window.startMinute)}–${formatClockMinute(window.endMinute)}`)
    .join('、')}`;
}

/**
 * 天與天之間的分隔。有任何一天分成多段時，段之間已經用「、」，天之間改用「；」，
 * 否則「10/10 08:00–10:00、13:00–15:00、10/11 …」分不出哪一段屬於哪一天。
 */
function daySeparator(days: readonly DiagnosedDay[]): string {
  return days.some((day) => day.windows.length > 1) ? '；' : '、';
}

/** One line for 可用時間: the days, the breaks, and the total. */
export function describeAvailableTime(
  name: string,
  availability: { days: readonly DiagnosedDay[]; availableMinutes: number },
): string {
  const parts = availability.days.map(describeDayHours);
  const breaks = availability.days.reduce((total, day) => total + day.breakMinutes, 0);
  return `${name}只分配到 ${parts.join(daySeparator(availability.days))}`
    + (breaks > 0 ? `，扣掉休息 ${formatDuration(breaks)}` : '')
    + `，共 ${formatDuration(availability.availableMinutes)}。`;
}

/** The 卡住的地方 lines, from an analysis. */
export function describeStuck(analysis: ScheduleAnalysis, dates: readonly string[]): string[] {
  const { diagnosis } = analysis;
  const lines: string[] = [];
  if (diagnosis.matchLongerThanWindow) {
    lines.push('有單場比賽比任何一段開放時間還長；先縮短單場時間，加天數或場地都沒有用。');
  }
  if (!diagnosis.fitsBy2400) {
    lines.push('就算每天都延長到 24:00 還是排不完：一天打不完，需要更多天、更多場地或更短的比賽。');
    return lines;
  }
  const closing = new Map(diagnosis.days.map((day) => [day.dayIndex, day.endMinute] as const));
  for (const stage of diagnosis.stages) {
    if (stage.end === null) continue;
    const close = closing.get(stage.end.dayIndex);
    const late = close !== undefined && stage.end.minute > close;
    lines.push(`${stage.stageName}預計 ${formatTimePoint(stage.end, dates)} 打完`
      + (late && close !== undefined ? `，比關門晚 ${formatDuration(stage.end.minute - close)}` : '') + '。');
  }
  return lines;
}

function stageSummaryOf(stages: readonly StageRecord[]): string | null {
  if (stages.length === 0) return null;
  return [...stages].sort((a, b) => a.stageOrder - b.stageOrder).map((stage) => {
    const groups = stage.config.groupCount ?? 1;
    return `${stage.name}（${stageFormatLabel(stage.format, stage.config.groupCount)}${groups > 1 ? `，${groups} 組` : ''}）`;
  }).join(' → ');
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

function usableDays(division: Division, dayCount: number): number[] {
  return division.dayIndexes.filter((index) => Number.isInteger(index) && index >= 0 && index < dayCount);
}

function usableCourts(division: Division, courtCount: number): number[] {
  return division.courtNos.filter((no) => Number.isInteger(no) && no >= 1 && no <= courtCount);
}

function closingOf(schedule: EventSchedule, division: Division, end: TimePoint | null): number | null {
  if (end === null) return null;
  const { days } = describeAvailability(schedule, division);
  return days.find((day) => day.dayIndex === end.dayIndex)?.endMinute ?? null;
}

function lastClosing(schedule: EventSchedule, division: Division): number | null {
  const { days } = describeAvailability(schedule, division);
  return days.length === 0 ? null : days[days.length - 1].endMinute;
}

function setupOf(input: ReadinessInput, entries: readonly DivisionGenerationInput[]) {
  const courtCount = courtColumnCount(input.schedule.courts);
  return new Map(entries.map((entry) => {
    const days = usableDays(entry.division, input.schedule.days.length);
    const courts = usableCourts(entry.division, courtCount);
    return [entry.division.id, {
      days,
      courts,
      ready: entry.roster.length >= MIN_TEAMS && entry.stages.length > 0 && days.length > 0 && courts.length > 0,
    }] as const;
  }));
}

function entriesOf(input: ReadinessInput): DivisionGenerationInput[] {
  return [...input.schedule.divisions]
    .sort((a, b) => a.divisionOrder - b.divisionOrder)
    .map((division): DivisionGenerationInput => ({
      division,
      stages: input.stages.filter((stage) => stage.divisionId === division.id),
      roster: input.teams.filter((team) => team.divisionId === division.id),
    }));
}

export interface TrialPlan {
  /** Every division, in order. */
  entries: DivisionGenerationInput[];
  /**
   * The divisions that were trialled together: the ready-to-generate ones (four
   * setup checks pass, not yet generated). Without stored matches, every division
   * whose setup passes.
   */
  candidates: DivisionGenerationInput[];
  /** Divisions set aside because their own stage settings are rejected. */
  configErrors: Map<string, string>;
  /** The trial over `candidates` against `retained`; `null` when nothing can be trialled. */
  outcome: ReturnType<typeof trialSchedule> | null;
  /** Generated / ready / unready per division id (plan §5). */
  statuses: Map<string, DivisionGenerationStatus>;
  /** The matches of every division that is not trialled; they hold their courts. */
  retained: RetainedMatch[];
}

/** The four setup checks: two teams, a stage chain, days and courts, and no rejected config. */
function classifyDivisions(
  input: ReadinessInput,
  entries: readonly DivisionGenerationInput[],
  setup: ReturnType<typeof setupOf>,
  configErrors: ReadonlyMap<string, string>,
): Map<string, DivisionGenerationStatus> {
  const withMatches = stagesWithMatchesOf(input.matches ?? []);

  return new Map(entries.map((entry) => [
    entry.division.id,
    classifyGeneration({
      stageIds: entry.stages.map((stage) => stage.id),
      stagesWithMatches: withMatches,
      checksPass: setup.get(entry.division.id)?.ready === true && !configErrors.has(entry.division.id),
    }),
  ]));
}

/**
 * Trial every set-up division together to find the ones whose own stage settings
 * are rejected. One that is rejected is set aside and the rest tried again.
 */
function discoverConfigErrors(input: ReadinessTrialInput, entries: readonly DivisionGenerationInput[]) {
  const setup = setupOf(input, entries);
  const configErrors = new Map<string, string>();
  let pool = entries.filter((entry) => setup.get(entry.division.id)?.ready === true);
  let outcome: TrialPlan['outcome'] = null;
  const resources = { days: input.schedule.days, courts: input.schedule.courts, courtSharing: input.schedule.courtSharing };

  while (pool.length > 0) {
    const tried = trialSchedule({
      tournamentId: 'trial',
      resources,
      divisions: pool,
      teamTurnaround: input.teamTurnaround,
      ...(input.drawSnapshots === undefined ? {} : { drawSnapshots: input.drawSnapshots }),
    });
    const failure = !tried.result.ok && 'diagnostics' in tried.result ? tried.result : null;
    const blamed = failure?.diagnostics?.errorDivisionId;
    if (failure !== null && blamed !== undefined) {
      configErrors.set(blamed, failure.error);
      pool = pool.filter((entry) => entry.division.id !== blamed);
      continue;
    }
    outcome = tried;
    break;
  }

  return { setup, configErrors, pool, outcome };
}

/**
 * Generated / ready / unready for every division (plan §5), with the same
 * definition of 「四項設定檢查通過」 the page uses. No retained trial is run.
 * The server action calls this instead of trusting anything the browser sent.
 */
export function classifyDivisionStatuses(input: ReadinessInput): {
  entries: DivisionGenerationInput[];
  statuses: Map<string, DivisionGenerationStatus>;
} {
  const entries = entriesOf(input);
  const { setup, configErrors } = discoverConfigErrors(input, entries);

  return { entries, statuses: classifyDivisions(input, entries, setup, configErrors) };
}

/**
 * Trial the divisions that can be generated.
 *
 * 有現有場次時分兩步：先把所有設定通過的組別（含已產生的）一起試排，只為了找出
 * 設定被拒絕的組別，因為「已產生但檢查沒通過」要看得出來；再只為「可產生」的組別
 * 試排，其餘組別的場次當保留場次。沒有現有場次時就是一次試排（舊行為）。
 */
export function planTrial(input: ReadinessTrialInput): TrialPlan {
  const entries = entriesOf(input);
  const { setup, configErrors, pool, outcome } = discoverConfigErrors(input, entries);
  const resources = { days: input.schedule.days, courts: input.schedule.courts, courtSharing: input.schedule.courtSharing };

  const statuses = classifyDivisions(input, entries, setup, configErrors);
  const candidates = pool.filter((entry) => statuses.get(entry.division.id)?.state === 'ready');

  if ((input.matches ?? []).length === 0) {
    // 沒有任何現有場次：就是舊行為，一次試排。
    return { entries, candidates, configErrors, outcome, statuses, retained: [] };
  }

  const retained = toRetainedMatches(
    input.matches ?? [],
    input.stages,
    input.schedule.days[0]?.date ?? null,
    new Set(candidates.map((entry) => entry.division.id)),
  );

  if (candidates.length === 0) {
    return { entries, candidates, configErrors, outcome: null, statuses, retained };
  }

  const targeted = candidates.length === pool.length && retained.length === 0
    ? outcome
    : trialSchedule({
      tournamentId: 'trial',
      resources,
      divisions: candidates,
      retainedMatches: retained,
      teamTurnaround: input.teamTurnaround,
      ...(input.drawSnapshots === undefined ? {} : { drawSnapshots: input.drawSnapshots }),
    });

  return { entries, candidates, configErrors, outcome: targeted, statuses, retained };
}

export function buildGenerateReadiness(input: ReadinessTrialInput): GenerateReadiness {
  const { schedule } = input;
  const dates = schedule.days.map((day) => day.date);
  const plan = planTrial(input);
  const { entries, candidates, configErrors, outcome, statuses } = plan;
  const setup = setupOf(input, entries);
  const resources = { days: schedule.days, courts: schedule.courts, courtSharing: schedule.courtSharing };

  const fullOutcome = candidates.length === entries.length && outcome !== null
    ? outcome
    : trialSchedule({
      tournamentId: 'trial',
      resources,
      divisions: entries,
      teamTurnaround: input.teamTurnaround,
      ...(input.drawSnapshots === undefined ? {} : { drawSnapshots: input.drawSnapshots }),
    });

  const result = outcome?.result ?? null;
  const placedSummaries = result === null
    ? []
    : result.ok
      ? result.divisionSummaries
      : 'diagnostics' in result ? result.diagnostics?.divisionSummaries ?? [] : [];
  const unplacedDiagnostics = result !== null && !result.ok && 'diagnostics' in result
    ? result.diagnostics?.unplaced ?? []
    : [];
  const clean = result !== null && (result.ok || unplacedDiagnostics.length > 0);

  const divisions = entries.map((entry): DivisionReadiness => {
    const { division } = entry;
    const state = setup.get(division.id)!;
    const configError = configErrors.get(division.id) ?? null;
    const teamCount = entry.roster.length;
    const stageCount = entry.stages.length;
    const stageSummary = stageSummaryOf(entry.stages);
    const availability = describeAvailability(schedule, division);
    const dayCount = state.days.length;

    const days = availability.days;
    const dayParts = days.map(describeDayHours);
    const breakParts = [...new Set(state.days.flatMap((index) => schedule.days[index].breaks
      .map((entry) => `${entry.label?.trim() || '休息'} ${formatClockMinute(entry.startMinute)}–${formatClockMinute(entry.startMinute + entry.durationMinutes)}`)))];
    const unusedDays = schedule.days.filter((_day, index) => !state.days.includes(index));

    const checks: DivisionCheck[] = [
      teamCount >= MIN_TEAMS
        ? { key: 'teams', label: '隊伍', state: 'ok', value: `${teamCount} 隊`, linkLabel: '修改 →', target: 'teams' }
        : {
          key: 'teams', label: '隊伍', state: 'warn', value: `${teamCount} 隊，至少需要 ${MIN_TEAMS} 隊`,
          linkLabel: '前往隊伍名單 →', target: 'teams',
        },
      configError !== null
        ? { key: 'stages', label: '賽制', state: 'warn', value: configError, linkLabel: '前往賽制設定 →', target: 'stages' }
        : stageCount > 0
          ? { key: 'stages', label: '賽制', state: 'ok', value: stageSummary ?? '', linkLabel: '修改 →', target: 'stages' }
          : { key: 'stages', label: '賽制', state: 'warn', value: '還沒有任何階段', linkLabel: '前往賽制設定 →', target: 'stages' },
      dayCount > 0
        ? {
          key: 'days', label: '比賽日', state: 'ok', value: dayParts.join(daySeparator(days)),
          ...(breakParts.length > 0 || unusedDays.length > 0
            ? { extra: [
              ...breakParts,
              ...(unusedDays.length > 0
                ? [`賽事另有 ${unusedDays.map((day) => shortDate(day.date)).join('、')}，未分配給本組`]
                : []),
            ].join('；') }
            : {}),
          linkLabel: '修改 →', target: 'days',
        }
        : { key: 'days', label: '比賽日', state: 'warn', value: '尚未分配比賽日', linkLabel: '前往組別分配 →', target: 'days' },
      state.courts.length > 0
        ? { key: 'courts', label: '場地', state: 'ok', value: `${state.courts.length} 面`, linkLabel: '修改 →', target: 'courts' }
        : { key: 'courts', label: '場地', state: 'warn', value: '尚未分配場地', linkLabel: '前往組別分配 →', target: 'courts' },
    ];
    const ready = checks.every((check) => check.state === 'ok');
    const generation = statuses.get(division.id)!;

    let fit: DivisionFit = { state: 'waiting' };
    let time: DivisionCheck;
    if (generation.state === 'generated') {
      // 已產生：時間是已存場次的實際值，不是試排；檢查沒通過時 `ready` 仍是 false。
      const summary = summarizeStoredDivision(division.id, input.stages, input.matches ?? [], dates);
      const closing = summary.end === null ? null : closingOf(schedule, division, summary.end);
      fit = { state: 'fits', summary, closingMinute: closing };
      const margin = summary.end === null ? null : closingMargin(summary.end, closing);
      time = {
        key: 'time', label: '時間', state: 'ok',
        value: summary.end === null
          ? `${summary.matchCount} 場（已產生）`
          : `${summary.matchCount} 場，${formatTimePoint(summary.end, dates)} 結束（已產生）`,
        ...(margin === null ? {} : { extra: margin }),
        linkLabel: null, target: null,
      };
    } else if (!ready) {
      time = {
        key: 'time', label: '時間', state: 'wait',
        value: '補齊上面未完成的項目後，才能試排算出結束時間', linkLabel: null, target: null,
      };
    } else if (!clean || result === null) {
      const message = result !== null && !result.ok ? result.error : '目前無法試排。';
      fit = { state: 'error', message };
      time = { key: 'time', label: '時間', state: 'warn', value: message, linkLabel: null, target: null };
    } else {
      const mine = unplacedDiagnostics.find((entry) => entry.divisionId === division.id);
      const summary = placedSummaries.find((entry) => entry.divisionId === division.id);
      if (mine !== undefined) {
        const closing = lastClosing(schedule, division);
        fit = { state: 'unplaced', unplaced: mine.unplaced, rounds: mine.rounds, availability, closingMinute: closing };
        time = {
          key: 'time', label: '時間', state: 'warn',
          value: `${mine.unplaced} 場排不進比賽時間裡`,
          ...(closing === null ? {} : { extra: `關門 ${formatClockMinute(closing)}` }),
          linkLabel: '分析原因與調整方式 ↓', target: 'analyze',
        };
      } else if (summary !== undefined && summary.end !== null) {
        const closing = closingOf(schedule, division, summary.end);
        fit = { state: 'fits', summary, closingMinute: closing };
        const margin = closingMargin(summary.end, closing);
        time = {
          key: 'time', label: '時間', state: 'ok',
          value: `${summary.matchCount} 場，預計 ${formatTimePoint(summary.end, dates)} 結束`,
          ...(margin === null ? {} : { extra: margin }),
          linkLabel: null, target: null,
        };
      } else {
        fit = { state: 'error', message: '試排沒有算出這一組的時間。' };
        time = { key: 'time', label: '時間', state: 'warn', value: '試排沒有算出這一組的時間。', linkLabel: null, target: null };
      }
    }

    return {
      id: division.id,
      name: division.name,
      ready,
      teamCount,
      stageCount,
      stageSummary,
      courtNos: state.courts,
      checks: [...checks, time],
      fit,
      generation,
    };
  });

  return {
    divisions,
    readyCount: divisions.filter((division) => division.ready).length,
    total: divisions.length,
    temporaryDraw: outcome?.temporaryDraw ?? false,
    fullResult: fullOutcome.result,
    courtSharing: compareCourtSharing(input, entries, fullOutcome.result),
  };
}

export function retryPublicationReadiness(input: ReadinessInput): GenerateReadiness | null {
  const retried = buildGenerateReadiness({ ...input, teamTurnaround: false });
  return retried.fullResult.ok && retried.divisions.every(({ ready, fit }) => ready && fit.state === 'fits')
    ? retried : null;
}

/**
 * 全部重新產生時兩種排法的比較：目前排法用已經算好的整場試排，另一種排法多跑一
 * 次 `trialSchedule`，只換 `courtSharing.mode`。沒有共用場地時不跑（結果一定相同）。
 */
function compareCourtSharing(
  input: ReadinessTrialInput,
  entries: readonly DivisionGenerationInput[],
  current: GenerationResult,
): CourtSharingSummary {
  const { schedule } = input;
  const policy = schedule.courtSharing ?? LEGACY_COURT_SHARING;
  const sharesCourts = divisionsShareCourts(schedule.divisions);
  const currentTotals = sharesCourts ? trialTotals(current) : null;
  const fillFallback = (current.ok ? current.fillFallback : 'diagnostics' in current ? current.diagnostics?.fillFallback : undefined) ?? null;

  if (currentTotals === null) return { policy, sharesCourts, comparison: null, fillFallback };

  const other = otherCourtSharing(policy);
  const otherTotals = trialTotals(trialSchedule({
    tournamentId: 'trial',
    resources: { days: schedule.days, courts: schedule.courts, courtSharing: other },
    divisions: entries,
    teamTurnaround: input.teamTurnaround,
    ...(input.drawSnapshots === undefined ? {} : { drawSnapshots: input.drawSnapshots }),
  }).result);

  return {
    policy,
    sharesCourts,
    comparison: otherTotals === null ? null : { current: currentTotals, other: { policy: other, totals: otherTotals } },
    fillFallback,
  };
}

/** 排得進的部分最晚何時結束、排不進幾場；試排根本沒算出排程時是 `null`。 */
export function trialTotals(result: GenerationResult): TrialTotals | null {
  let summaries: readonly DivisionScheduleSummary[];
  let unplaced = 0;

  if (result.ok) {
    summaries = result.divisionSummaries;
  } else if ('diagnostics' in result && result.diagnostics !== undefined && result.diagnostics.unplaced.length > 0) {
    summaries = result.diagnostics.divisionSummaries;
    unplaced = result.diagnostics.unplaced.reduce((total, entry) => total + entry.unplaced, 0);
  } else {
    return null;
  }

  const end = summaries.reduce<TimePoint | null>((latest, summary) => {
    if (summary.end === null) return latest;
    if (latest === null) return summary.end;
    return summary.end.dayIndex > latest.dayIndex
      || (summary.end.dayIndex === latest.dayIndex && summary.end.minute > latest.minute) ? summary.end : latest;
  }, null);

  return { end, unplaced };
}
