/**
 * Court and time assignment.
 *
 * The scheduler is deliberately conservative: it runs a tournament as a
 * sequence of stages, and each stage as a sequence of rounds, rather than as a
 * free-for-all queue.
 *
 *  - No match of stage N+1 starts until every match of stage N has finished.
 *    `GeneratedMatch.round` is only meaningful within a stage, so stage order
 *    has to be supplied explicitly (`StageSchedule.stageOrder`); it cannot be
 *    recovered from the matches themselves.
 *  - No match of round N+1 starts until every match of round N has finished,
 *    because until then the draw for the next round is not knowable — a hard
 *    requirement for Swiss and elimination, and for round robin it keeps the
 *    printed programme legible.
 *  - On top of both barriers a match is never placed while either of its teams
 *    is still occupied. The barriers happen to imply that most of the time, but
 *    "most of the time" is not an invariant, so the check is explicit. Only
 *    concrete `team` slots constrain anything; `winner_of` / `loser_of` slots
 *    are unresolved at scheduling time and contribute nothing.
 *
 * Walkovers (a match with a `bye` slot) are not play. They take no court, hold
 * up no barrier, and are therefore absent from the returned `ScheduledMatch[]`
 * entirely — see `isWalkover`.
 *
 * Time is one scalar of absolute minutes counted from midnight of the first
 * event day (`MINUTES_PER_DAY`), and the only thing the scheduler knows about
 * the calendar is a list of *windows* in which play may happen. Breaks, close
 * of play, and the gap between two non-consecutive days are all the same fact
 * expressed once: the absence of a window. `fitInWindow` is therefore the
 * single placement primitive, and it is why adding a second or a fifth day
 * needed no new rule.
 *
 * 組別（divisions）
 * ----------------
 * 一場賽事底下同時跑好幾個組別，每個組別有自己的階段鏈與名單，但**場地是賽事層
 * 級的共用池**。這件事把外層迴圈整個翻了過來。
 *
 * 舊的迴圈是「每個階段 → 每場比賽 → 挑最閒的場地」。把它原樣拿去一個組別一個組
 * 別地跑，第二個組別必然餓死：等輪到它的時候，共用場地上每一個早上的時段都已經
 * 被第一個組別佔完了，它只剩下傍晚。這不是排程品質的問題，是排程順序決定了結果
 * ——而排程順序在這裡完全是實作細節。
 *
 * 所以選擇改成全域的：每一步都問「現在所有組別的隊首比賽裡，哪一場能最早開打」，
 * 然後只排那一場。誰先排由**時間**決定，時間相同才由組別順序決定。兩個組別各自
 * 用不同場地時，這自然會讓它們真正平行進行；共用同一面場地時，它們自然會交錯。
 *
 * 什麼是共用的、什麼是各自的，這條線必須畫得很死：
 *
 *  - `courtFreeAt`（每面場地何時空出來）和 `busyByTeam`（每支隊伍何時有空）是
 *    **整場賽事共用**的。共用 `busyByTeam` 之所以安全，正是因為隊伍不跨組別：
 *    兩個組別的名單不相交，所以同一支隊伍的忙碌區間只會來自一個組別。
 *  - `windows`（可以打球的時段）、`stageBarrier`、`roundBarrier` 是**每個組別
 *    各自**的。階段障礙跨組別不成立——B 組的預賽在 A 組的決賽期間進行是正常的，
 *    把它當成衝突會讓多組別賽事的總長度變成各組別的總和。
 *
 * 決定性仍然是引擎的契約（見 `engine/types.ts` 開頭）。組別依 `(order,
 * divisionId)` 排序、場地由小到大、比賽依 `(stageOrder, round, key)` 排序，而
 * 每一個 tie-break 都是全序的，所以把 divisions 陣列打亂重排，輸出必須一個位元
 * 都不變。
 *
 * 共用場地排法（#44，`ScheduleOptions.courtSharing`）
 * --------------------------------------------------
 * 時間相同時的規則依 `courtSharing` 而定：
 *
 *  - 省略或 `sequential`（一組先打完）：`(start, rank)`，就是上面說的規則。
 *  - `alternate`（輪流）：`(start, roundOrdinal, rank)`。`roundOrdinal` 是組別輪
 *    序——這一場是該組別跨階段累計的第幾輪——所以兩組同一分鐘搶場地時，打得比較
 *    少輪的先。只改「時間相同時誰先」：場地選擇、障礙、隊伍忙碌、時段都不變，兩組
 *    能同時打時也不會讓任何場地空等。
 *  - `alternate` 且 `fillIdleCourts: false`：另加「整批下限」（`roundFloor`），只
 *    對和本次其他組別共用至少一面場地的組別生效。本輪前 `need` 場都不得早於「第
 *    `need` 面場地最早能開打的時間」，讓一輪盡量同時開打；等不到（要跨到另一個時
 *    段，或能開打的場地不夠 `need` 面）就不設下限，這一輪照常補空場。每一輪的退
 *    回只看得到眼前這一輪，所以整場另用「補」排一次，「補」排進的場數比較多時就
 *    用「補」的結果（見 `scheduleMatches`）。
 */

import type {
  Break,
  ScheduleDay,
  DivisionSchedule,
  ExistingOccupancy,
  GeneratedMatch,
  MatchKey,
  ScheduleConflict,
  ScheduleOptions,
  ScheduleOutcome,
  ScheduleWindow,
  ScheduledMatch,
  StageSchedule,
  TimeConfig,
  UnplacedMatch,
  UnplacedReason,
} from './types';
import { MINUTES_PER_DAY } from './types';

/** How long a match ties up a court, including the changeover buffer. */
export function occupancyMinutes(time: TimeConfig): number {
  switch (time.mode) {
    case 'ends':
      return (time.endsLimit ?? 0) * (time.minutesPerEnd ?? 0) + time.bufferMinutes;
    case 'timed':
    case 'open':
      return (time.minutes ?? 0) + time.bufferMinutes;
  }
}

/**
 * True when one side of the match is a bye. Such a match is a walkover: it is
 * emitted by the generators so the bracket renders, but nobody plays it, so it
 * must never be given a court or be waited on.
 */
export function isWalkover(match: GeneratedMatch): boolean {
  return match.reserved !== true && (match.a.kind === 'bye' || match.b.kind === 'bye');
}

/** The team slots that can be booked by ID before results are known. */
function knownTeams(match: GeneratedMatch): string[] {
  const out: string[] = [];
  for (const slot of [match.a, match.b]) if (slot.kind === 'team') out.push(slot.teamId);
  return out;
}

interface AbsoluteBreak {
  start: number;
  end: number;
  label?: string;
}

function dayOffset(options: ScheduleOptions, index: number): number {
  return options.dayOffsets?.[index] ?? index * MINUTES_PER_DAY;
}

function pinnedDayIndex(options: ScheduleOptions, start: number): number {
  if (options.dayOffsets === undefined) return Math.floor(start / MINUTES_PER_DAY);
  return options.dayOffsets.findIndex((offset) => start >= offset && start < offset + MINUTES_PER_DAY);
}

/**
 * Every break of the given days, on the absolute scale, earliest first.
 *
 * `allowed` 是允許的日子索引；`undefined` 表示整場賽事的每一天。組別只用到自己那
 * 幾天的休息時間，因為「排在午休裡面」這句話只有在那一天真的有午休時才說得通。
 *
 * 休息時間永遠讀 `options.days`，即使組別有自己的起訖時間覆寫：午休是場館關門，
 * 不是組別自己的安排。
 */
function absoluteBreaks(options: ScheduleOptions, allowed?: ReadonlySet<number>): AbsoluteBreak[] {
  return options.days
    .flatMap((day, dayIndex) => {
      if (allowed !== undefined && !allowed.has(dayIndex)) return [];

      const base = dayOffset(options, dayIndex);

      return (day.breaks ?? []).map((b: Break) => ({
        start: base + b.startMinute,
        end: base + b.startMinute + b.durationMinutes,
        label: b.label,
      }));
    })
    .sort((x, y) => x.start - y.start);
}

function overlapsWindow(start: number, duration: number, from: number, to: number): boolean {
  return start < to && from < start + duration;
}

/** A window that remembers which day it was cut out of. */
interface DayWindow extends ScheduleWindow {
  dayIndex: number;
}

/**
 * The days, minus their breaks, as a sorted list of disjoint windows.
 *
 * A day contributes one window when it has no breaks, and one more for each
 * break that falls inside it. Breaks that overlap each other, that start before
 * play does, or that run past close of play are all absorbed by the cursor
 * rather than rejected: the director types wall-clock times into a form, and a
 * lunch that outlasts the afternoon should shorten the day, not throw.
 *
 * `allowed` restricts the result to those day indexes — that is how a division is
 * confined to its own days. 索引是絕對的，而且**不重新編號**：只用第 2、3 天的
 * 組別仍使用整場賽事的日期偏移，兩日間未設定的日期沒有時段。
 *
 * `hours` 是起訖時間的來源，`options.days` 是休息時間的來源。平常兩者是同一份；
 * 有時間覆寫的組別傳自己那一份當 `hours`，而休息仍然來自場館——見
 * `DivisionSchedule.days`。兩者索引對齊，所以 `dayIndex` 兩邊通用。
 */
function buildWindows(
  options: ScheduleOptions,
  allowed?: ReadonlySet<number>,
  hours: readonly ScheduleDay[] = options.days,
): DayWindow[] {
  const windows: DayWindow[] = [];

  hours.forEach((day, dayIndex) => {
    if (allowed !== undefined && !allowed.has(dayIndex)) return;

    const base = dayOffset(options, dayIndex);

    const breaks = (options.days[dayIndex]?.breaks ?? [])
      .map((b) => ({ start: base + b.startMinute, end: base + b.startMinute + b.durationMinutes }))
      .sort((x, y) => x.start - y.start);

    // 有 `segments` 就逐段建立，每一段各自扣掉休息時間；沒有就是 `[startMinute,
    // endMinute)` 一段（舊行為）。段與段之間的空白不屬於任何時段，所以不會排比賽。
    const spans = day.segments ?? [{ startMinute: day.startMinute, endMinute: day.endMinute }];

    for (const span of spans) {
      const dayStart = base + span.startMinute;
      const dayEnd = base + span.endMinute;

      if (dayEnd <= dayStart) continue;

      let cursor = dayStart;

      for (const b of breaks) {
        if (b.end <= cursor) continue;
        if (b.start >= dayEnd) break;
        if (b.start > cursor) windows.push({ start: cursor, end: b.start, dayIndex });
        cursor = b.end;
        if (cursor >= dayEnd) break;
      }

      if (cursor < dayEnd) windows.push({ start: cursor, end: dayEnd, dayIndex });
    }
  });

  return windows;
}

/**
 * The earliest minute `t >= from` at which `[t, t + playMinutes)` fits wholly
 * inside a single window, or `null` when no window can hold it.
 *
 * Only *play* time has to fit. The changeover buffer may run past the end of a
 * window — a court standing idle over lunch, or overnight, is fine, and
 * charging the buffer against play time would cost every day its last match for
 * no benefit to anyone on the ground.
 *
 * `windows` must be sorted by `start` and disjoint, which is what
 * `buildWindows` produces; the first window that can hold the match is then
 * necessarily the earliest minute available.
 */
export function fitInWindow(
  from: number,
  playMinutes: number,
  windows: readonly ScheduleWindow[],
): number | null {
  return fitSlot(from, playMinutes, windows)?.start ?? null;
}

/**
 * `fitInWindow`, but handing back the window it landed in as well as the minute
 * — the scheduler needs the window's `dayIndex`, and a second copy of the fit
 * rule is a second place for the half-open comparison to be got wrong.
 */
function fitSlot<W extends ScheduleWindow>(
  from: number,
  playMinutes: number,
  windows: readonly W[],
): { start: number; window: W } | null {
  for (const w of windows) {
    const start = Math.max(from, w.start);

    if (start + playMinutes <= w.end) return { start, window: w };
  }

  return null;
}

interface Busy {
  start: number;
  end: number;
  playEnd?: number;
}

/**
 * The earliest minute at which none of `teams` is occupied during
 * `[start, start + duration)`, or `null` when `start` is already clear.
 */
function clearTeams(
  start: number,
  duration: number,
  teams: string[],
  busyByTeam: Map<string, Busy[]>,
  playOnly = false,
): number | null {
  let pushedTo: number | null = null;
  for (const team of teams) {
    for (const busy of busyByTeam.get(team) ?? []) {
      const end = playOnly ? busy.playEnd ?? busy.end : busy.end;
      if (!overlapsWindow(start, duration, busy.start, end)) continue;
      if (pushedTo === null || end > pushedTo) pushedTo = end;
    }
  }
  return pushedTo;
}

/**
 * Where a match may go, or why it may not go anywhere.
 *
 * Two failure modes, and the difference matters to the director: `no_window`
 * says the match is longer than any stretch of play the tournament has, so
 * adding days changes nothing and the single-match time has to come down;
 * `day_full` says it would fit, but not any more, so days or courts would help.
 */
type Placement = { start: number; dayIndex: number } | UnplacedReason;

/**
 * The earliest legal minute for one match, respecting both the windows and the
 * teams' own fixtures.
 *
 * The two constraints interact, which is the whole reason this is a loop: a
 * start pushed past a team's previous match can land inside a break or past
 * close of play, so every push must be re-fitted into the windows, and the
 * re-fit can in turn land on top of another fixture.
 *
 * It terminates. `clearTeams` only ever returns the end of a busy interval that
 * overlapped the candidate, which is strictly greater than the candidate, and
 * `fitInWindow` never moves backwards — so the candidate strictly increases and
 * can visit each of the teams' busy intervals at most once. The counter is a
 * belt-and-braces bound on exactly that argument: if it is ever exceeded the
 * reasoning above is wrong, and reporting the match as unplaceable is a great
 * deal better than a scheduler that hangs on a director's screen.
 */
function placeMatch(
  from: number,
  match: QueuedMatch,
  teams: string[],
  busyByTeam: Map<string, Busy[]>,
  windows: readonly DayWindow[],
  longestWindow: number,
  courtIntervals?: readonly Busy[],
): Placement {
  const { playMinutes, occupancy, teamMinutes } = match;
  const tooLong = playMinutes > longestWindow;
  let slot = fitSlot(from, playMinutes, windows);
  // 補空檔模式下，這面場地的既有區間與隊伍區間一樣參與推進：候選若與其中一個重疊
  // 就跳到那個區間的結束時間，再重新套入時段。次數上限是兩種區間數的總和，終止性
  // 的論證與上面相同（候選嚴格遞增、每個區間最多被跳過一次）。
  const limit =
    teams.reduce((total, team) => total + (busyByTeam.get(team)?.length ?? 0), 0) +
    (courtIntervals?.length ?? 0);

  for (let pushes = 0; slot !== null; pushes += 1) {
    let pushedTo = clearTeams(slot.start, teamMinutes, teams, busyByTeam);

    for (const busy of courtIntervals ?? []) {
      if (!overlapsWindow(slot.start, occupancy, busy.start, busy.end)) continue;
      if (pushedTo === null || busy.end > pushedTo) pushedTo = busy.end;
    }

    if (pushedTo === null) return { start: slot.start, dayIndex: slot.window.dayIndex };
    if (pushes >= limit) return 'no_window';

    slot = fitSlot(pushedTo, playMinutes, windows);
  }

  return tooLong ? 'no_window' : 'day_full';
}


// ---------------------------------------------------------------------------
// Divisions
// ---------------------------------------------------------------------------

/**
 * The whole event as one division.
 *
 * 給還沒有分組概念的呼叫端用的橋：一個組別、拿到全部場地、拿到全部日子，行為與
 * 加入組別維度之前完全相同。它存在是為了讓「只有一個組別」這件事寫在一個地方，
 * 而不是散在每個呼叫端各自組一次 `courtNos` 與 `dayIndexes`——那種重複的第一個
 * 後果，就是有人漏掉一天而排程安靜地少用了一個日子。
 */
export function wholeEventDivision(
  stages: StageSchedule[],
  options: ScheduleOptions,
  divisionId = '__event__',
): DivisionSchedule {
  const courtCount = Math.max(1, options.courtCount);

  return {
    divisionId,
    order: 1,
    courtNos: Array.from({ length: courtCount }, (_unused, i) => i + 1),
    dayIndexes: options.days.map((_unused, i) => i),
    stages,
  };
}

/** One match in a division's queue, with everything its stage decides about it. */
interface QueuedMatch {
  match: GeneratedMatch;
  stageId?: string;
  stageOrder: number;
  /** Play time, excluding the changeover buffer. */
  playMinutes: number;
  /** Play time plus turnaround for courts. */
  occupancy: number;
  teamMinutes: number;
  barrierMinutes: number;
  teams: string[];
  /** Earlier matches whose teams may feed this match. */
  sources: Set<QueuedMatch>;
  exactTime: boolean;
  /**
   * 組別輪序：這一場是該組別的第幾個 `(stageOrder, round)`，從 1 起、跨階段累計。
   * 只數佇列裡的輪次，所以全部是輪空的輪次不計；瑞士制預留時段在佇列裡，照常計入。
   */
  roundOrdinal: number;
}

/** Coordinates of a generated match, keyed by stage and its match key. */
export interface PinnedMatch {
  stageId: string;
  matchKey: MatchKey;
  courtNo: number;
  startMinute: number;
  /** Actual participants of a historical row, when its draw still has pending slots. */
  teamIds?: readonly string[];
}

type SchedulableDivision = Omit<DivisionSchedule, 'stages'> & {
  stages: Array<StageSchedule & { stageId?: string }>;
};

/**
 * A division mid-pass.
 *
 * `queue` 是這個組別所有比賽攤平後的順序，已經依 `(stageOrder, round, key)` 排
 * 好，所以「隊首」永遠就是這個組別下一場該排的比賽——階段障礙與輪次障礙的維護才
 * 能像單組別時代一樣，只靠往前走一步的狀態機，不需要回頭看。
 */
interface DivisionState {
  division: DivisionSchedule;
  /** Position in the deterministically sorted division list. A total tie-break. */
  rank: number;
  /** `courtNos`, cleaned up: deduplicated, inside the pool, ascending. */
  courts: number[];
  windows: DayWindow[];
  longestWindow: number;
  queue: QueuedMatch[];
  cursor: number;
  /** The queue index whose barriers have already been rolled forward. */
  prepared: number;
  /** This division's first playable minute. */
  opening: number;
  /** Nothing in stage N+1 may start before everything in stage N has finished. */
  stageBarrier: number;
  /** Nothing in round N+1 may start before everything in round N has finished. */
  roundBarrier: number;
  /** The barrier the *next* round will inherit: the current round's latest end. */
  nextBarrier: number;
  currentStage: number | null;
  currentRound: number | null;
  /** 可用場地至少有一面也被本次另一個組別列為可用。只有這種組別才套整批下限。 */
  sharesCourts: boolean;
  /**
   * 整批下限（`fillIdleCourts: false`）。`undefined`＝本輪還沒排進任何一場，每次
   * 評估隊首時重算；本輪第一場排進後凍結。`null`＝不設下限（退回規則）。
   */
  roundFloor: number | null | undefined;
  /** 下限要管的場數：本輪前 `need` 場。和 `roundFloor` 一起算、一起凍結。 */
  roundNeed: number;
  /** 本輪已排進的場數。排不進而跳過的不算。 */
  roundPlaced: number;
}

/** Where one match wants to go, on which court. */
interface Candidate {
  start: number;
  dayIndex: number;
  court: number;
  /** The court's own free-at, kept for the tie-break below. */
  freeAt: number;
}

/**
 * Which of two courts a division would rather have.
 *
 * 排序鍵是 `(start, freeAt, court)`，而不是 `(start, court)`。第二個欄位不是裝
 * 飾：舊的規則是「挑最閒的場地」，而那正是「各場地場次相差不超過 1」這條測試成
 * 立的原因。先比開賽時間可以讓真的比較早的場地贏，但時間一樣時仍然要把球丟給最
 * 閒的那一面，否則所有比賽都會擠在編號最小的場地上。第三個欄位只是為了把序補成
 * 全序。
 */
function betterCourt(candidate: Candidate, best: Candidate): boolean {
  if (candidate.start !== best.start) return candidate.start < best.start;
  if (candidate.freeAt !== best.freeAt) return candidate.freeAt < best.freeAt;

  return candidate.court < best.court;
}

/** A division's matches, flattened into the order they must be played in. */
function buildQueue(division: SchedulableDivision, pins: ReadonlyMap<MatchKey, PinnedMatch>, teamTurnaround: boolean): QueuedMatch[] {
  const orderedStages = [...division.stages].sort((x, y) => x.stageOrder - y.stageOrder);

  const queue = orderedStages.flatMap((stage) => {
    const occupancy = occupancyMinutes(stage.config.time);
    const playMinutes = Math.max(0, occupancy - stage.config.time.bufferMinutes);
    const exactTime = stage.config.time.mode === 'timed';

    return [...stage.matches]
      .filter((m) => !isWalkover(m))
      .sort((x, y) => {
        if (x.round !== y.round) return x.round - y.round;
        return x.key < y.key ? -1 : x.key > y.key ? 1 : 0;
      })
      .map((match) => ({
        match, stageId: stage.stageId, stageOrder: stage.stageOrder, playMinutes, occupancy, exactTime, roundOrdinal: 0,
        teamMinutes: teamTurnaround ? occupancy : playMinutes,
        barrierMinutes: !teamTurnaround && match.reserved ? occupancy : playMinutes,
        teams: knownTeams(match), sources: new Set<QueuedMatch>(),
      }));
  });

  // 佇列已依 `(stageOrder, round)` 排好，輪序就是換輪的次數。
  let ordinal = 0;
  const rounds = new Map<number, QueuedMatch[]>();
  const byStage = new Map<number, Map<MatchKey, QueuedMatch>>();

  queue.forEach((entry, index) => {
    const previous = queue[index - 1];

    if (
      previous === undefined ||
      previous.stageOrder !== entry.stageOrder ||
      previous.match.round !== entry.match.round
    ) {
      ordinal += 1;
    }

    entry.roundOrdinal = ordinal;
    const historicalTeams = pins.get(queueKey(entry))?.teamIds ?? [];
    entry.teams = [...new Set([...entry.teams, ...historicalTeams])];
    const round = rounds.get(ordinal) ?? [];
    round.push(entry);
    rounds.set(ordinal, round);
    const stage = byStage.get(entry.stageOrder) ?? new Map();
    // Generation keys may already carry a stage prefix. Feed slots carry the bare key.
    stage.set(entry.match.key.slice(entry.match.key.indexOf('\u0000') + 1), entry);
    byStage.set(entry.stageOrder, stage);
  });

  let previousStage: Map<MatchKey, QueuedMatch> | undefined;
  for (const stage of byStage.values()) {
    for (const entry of stage.values()) {
      for (const slot of [entry.match.a, entry.match.b]) {
        const keys = slot.kind === 'band' ? slot.sources
          : slot.kind === 'winner_of' || slot.kind === 'loser_of' ? [slot.matchKey] : [];
        for (const key of keys) {
          const source = stage.get(key);
          if (source !== undefined) entry.sources.add(source);
        }
      }
      if (entry.teams.some((team) => team.startsWith('adv:'))) {
        for (const source of previousStage?.values() ?? []) entry.sources.add(source);
      }
      for (const source of rounds.get(entry.roundOrdinal - 1) ?? []) {
        if (entry.match.reserved || source.match.reserved) entry.sources.add(source);
      }
    }
    previousStage = stage;
  }

  return queue;
}

function sourceDuration(source: QueuedMatch, destination: QueuedMatch, bothPinned = false): number {
  return !bothPinned && (destination.sources.has(source) || source.teams.some((team) => destination.teams.includes(team)))
    ? Math.max(source.teamMinutes, source.barrierMinutes) : source.barrierMinutes;
}

/** 和隊首同一個 `(stageOrder, round)`、從隊首起還在佇列裡的場數。 */
function remainingInRound(state: DivisionState): number {
  const head = state.queue[state.cursor];
  let count = 0;

  for (let i = state.cursor; i < state.queue.length; i += 1) {
    if (state.queue[i].roundOrdinal !== head.roundOrdinal) break;
    count += 1;
  }

  return count;
}

/**
 * Roll this division's barriers forward onto its current head.
 *
 * 只有在隊首換人的時候才做，而且不管那一場最後排不排得進去都要做——排不進去的比
 * 賽不推進障礙（它沒有佔用任何時間），但它確實把這個組別帶進了下一輪，輪次的界線
 * 必須跟著走。這正是加入組別之前的行為，只是狀態從單一變數變成每個組別一份。
 */
function prepare(state: DivisionState): void {
  if (state.prepared === state.cursor) return;

  state.prepared = state.cursor;

  const head = state.queue[state.cursor];

  if (state.currentStage !== head.stageOrder) {
    state.currentStage = head.stageOrder;
    state.currentRound = null;
    state.roundBarrier = state.stageBarrier;
    state.nextBarrier = state.stageBarrier;
  }

  if (state.currentRound !== head.match.round) {
    state.currentRound = head.match.round;
    state.roundBarrier = state.nextBarrier;
    state.roundFloor = undefined;
    state.roundNeed = 0;
    state.roundPlaced = 0;
  }
}

function byDivisionOrder(divisions: SchedulableDivision[]): SchedulableDivision[] {
  return [...divisions].sort((x, y) => {
    if (x.order !== y.order) return x.order - y.order;
    return x.divisionId < y.divisionId ? -1 : x.divisionId > y.divisionId ? 1 : 0;
  });
}

function playableCourts(division: SchedulableDivision, courtCount: number): number[] {
  return [...new Set(division.courtNos)]
    .filter((court) => Number.isInteger(court) && court >= 1 && court <= courtCount)
    .sort((x, y) => x - y);
}

function queueKey(entry: QueuedMatch): MatchKey {
  return entry.stageId === undefined ? entry.match.key : `${entry.stageId}\u0000${entry.match.key}`;
}

export function scheduleMatches(
  divisions: SchedulableDivision[],
  options: ScheduleOptions,
  existing?: ExistingOccupancy,
  pinnedMatches: readonly PinnedMatch[] = [],
): ScheduleOutcome {
  return scheduleCandidates(divisions, options, existing, pinnedMatches).primary;
}

export interface ScheduleCandidates {
  primary: ScheduleOutcome;
  batched?: ScheduleOutcome;
  filled?: ScheduleOutcome;
}

/** Keep both ordinary candidates for the v2 planner's locked-row validation. */
export function scheduleCandidates(
  divisions: SchedulableDivision[],
  options: ScheduleOptions,
  existing: ExistingOccupancy | undefined,
  pinnedMatches: readonly PinnedMatch[] = [],
): ScheduleCandidates {
  const batched = scheduleOnce(divisions, options, existing, pinnedMatches);

  if (options.courtSharing?.mode !== 'alternate' || options.courtSharing.fillIdleCourts !== false) return { primary: batched };

  // 整批退回（#44 plan §2.3「不補不會讓本來排得進的比賽排不進」）。每一輪的退回
  // 規則只看得到眼前這一輪：等齊一批而把整條輪次鏈往後推，可能讓收場前的最後幾
  // 輪排不進，而這在等的當下看不出來（審查例子：收場改 12:00）。所以整場再用「補」
  // 排一次，「補」排進的場數比較多時就用它。兩次都是決定性的，比較也是。
  const fill = scheduleOnce(divisions, { ...options, courtSharing: { mode: 'alternate', fillIdleCourts: true } }, existing, pinnedMatches);
  const extraUnplaced = fill.placed.length - batched.placed.length;
  const filled = extraUnplaced > 0 ? { ...fill, fillFallback: { extraUnplaced } } : fill;
  return { primary: extraUnplaced > 0 ? filled : batched, batched, filled };
}

function scheduleOnce(
  divisions: SchedulableDivision[],
  options: ScheduleOptions,
  existing: ExistingOccupancy | undefined,
  pinnedMatches: readonly PinnedMatch[],
): ScheduleOutcome {
  const courtCount = Math.max(1, options.courtCount);
  const teamTurnaround = options.teamTurnaround !== false;
  const eventWindows = buildWindows(options);

  const ordered = byDivisionOrder(divisions);

  const divisionWindows = ordered.map((division) =>
    buildWindows(options, new Set(division.dayIndexes), division.days),
  );

  // The first minute anyone can play. With no windows at all — no days, or days
  // entirely swallowed by breaks — nothing will be placed, and the barriers only
  // have to be a number the arithmetic below can carry.
  //
  // 組別的時間覆寫可以比場館自己的那一天更早開始（`division_days` 只保證起 < 訖，
  // 不保證落在場館時間裡），所以這個下限要一起看每個組別的第一個時段。只看場館
  // 的話，那個組別會被一面「還沒空出來」的場地擋在自己的開賽時間外面。
  const earliest = [eventWindows, ...divisionWindows].reduce(
    (found, windows) => (windows.length > 0 ? Math.min(found, windows[0].start) : found),
    Number.POSITIVE_INFINITY,
  );
  const opening = Number.isFinite(earliest) ? earliest : 0;

  // Shared across the whole event: one pool of courts, one calendar of teams.
  const courtFreeAt = new Map<number, number>();
  const busyByTeam = new Map<string, Busy[]>();

  for (let court = 1; court <= courtCount; court += 1) courtFreeAt.set(court, opening);

  // 既有佔用。場地的可用性在這個排程器裡是一個純量（「幾點以後空出來」），因為排
  // 程只會往前走，從不回頭填洞；所以既有區間收斂成每面場地的最晚結束時間就夠，而
  // 且是保守的。隊伍的區間則要原樣保留，`clearTeams` 是逐一比對的。
  //
  // 補空檔（`courtGaps`）時改成保留每面場地的既有區間，不抬高 `courtFreeAt`。為什麼
  // 本輪**新排**的場次不也改成區間：同一組別內隊首可能因隊伍忙碌被推遲，下一場反而
  // 能更早開打，本輪自己會留下空檔；若連本輪的空檔都回填，輸出就會和現行不同。只對
  // 既有場次用區間，沒有既有佔用時輸出由構造保證與現行完全相同（見 plan §4.2）。
  const courtGaps = existing?.courtGaps === true;
  const existingByCourt = new Map<number, Busy[]>();

  for (const busy of existing?.courts ?? []) {
    if (courtGaps) {
      const list = existingByCourt.get(busy.court);

      if (list) list.push({ start: busy.start, end: busy.end });
      else existingByCourt.set(busy.court, [{ start: busy.start, end: busy.end }]);
    } else {
      courtFreeAt.set(busy.court, Math.max(courtFreeAt.get(busy.court) ?? opening, busy.end));
    }
  }

  for (const busy of existing?.teams ?? []) {
    const list = busyByTeam.get(busy.teamId);
    const interval = { start: busy.start, end: teamTurnaround ? busy.end : busy.playEnd ?? busy.end };

    if (list) list.push(interval);
    else busyByTeam.set(busy.teamId, [interval]);
  }

  const pinnedByKey = new Map(pinnedMatches.map((pin) => [`${pin.stageId}\u0000${pin.matchKey}`, pin]));
  const states: DivisionState[] = ordered.map((division, rank) => {
    const courts = playableCourts(division, courtCount);
    const windows = divisionWindows[rank];
    const divisionOpening = windows.length > 0 ? windows[0].start : opening;

    return {
      division,
      rank,
      courts,
      windows,
      longestWindow: windows.reduce((longest, w) => Math.max(longest, w.end - w.start), 0),
      queue: buildQueue(division, pinnedByKey, teamTurnaround),
      cursor: 0,
      prepared: -1,
      opening: divisionOpening,
      stageBarrier: divisionOpening,
      roundBarrier: divisionOpening,
      nextBarrier: divisionOpening,
      currentStage: null,
      currentRound: null,
      sharesCourts: false,
      roundFloor: undefined,
      roundNeed: 0,
      roundPlaced: 0,
    } satisfies DivisionState;
  });

  const alternate = options.courtSharing?.mode === 'alternate';
  const batchRounds = alternate && options.courtSharing?.fillIdleCourts === false;

  for (const state of states) {
    state.sharesCourts = states.some(
      (other) => other !== state && other.courts.some((court) => state.courts.includes(court)),
    );
  }

  const scheduled: ScheduledMatch[] = [];
  const unplaced: UnplacedMatch[] = [];
  const pinnedByEntry = new Map<QueuedMatch, PinnedMatch>();
  const sourceDeadline = new Map<QueuedMatch, number>();
  const startByEntry = new Map<QueuedMatch, number>();

  // Reserve every pin before anyone can select a court. Pins within a later
  // round also leave the earlier part of that court available for play.
  if (pinnedByKey.size > 0) {
    for (const state of states) {
      for (const [index, entry] of state.queue.entries()) {
        const pin = pinnedByKey.get(queueKey(entry));
        if (pin === undefined) continue;

        pinnedByEntry.set(entry, pin);
        const { courtNo, startMinute } = pin;
        startByEntry.set(entry, startMinute);
        for (const source of teamTurnaround ? state.queue.slice(0, index) : []) {
          if (source.roundOrdinal >= entry.roundOrdinal || source.occupancy === source.playMinutes
            || sourceDuration(source, entry) === source.playMinutes) continue;
          const latest = startMinute - sourceDuration(source, entry);
          sourceDeadline.set(source, Math.min(sourceDeadline.get(source) ?? Infinity, latest));
        }
        const court = existingByCourt.get(courtNo) ?? [];
        court.push({ start: startMinute, end: startMinute + entry.occupancy });
        existingByCourt.set(courtNo, court);

        for (const team of entry.teams) {
          const busy = busyByTeam.get(team) ?? [];
          busy.push({ start: startMinute, end: startMinute + entry.teamMinutes });
          busyByTeam.set(team, busy);
        }
      }
    }
  }

  const recordPlacement = (
    state: DivisionState,
    head: QueuedMatch,
    start: number,
    court: number,
    dayIndex: number,
  ): void => {
    const barrierEnd = start + head.barrierMinutes;
    startByEntry.set(head, start);

    state.nextBarrier = Math.max(state.nextBarrier, barrierEnd);
    state.stageBarrier = Math.max(state.stageBarrier, barrierEnd);
    scheduled.push({
      key: head.match.key,
      divisionId: state.division.divisionId,
      court,
      startMinute: start,
      dayIndex,
      durationMinutes: head.playMinutes,
      exactTime: head.exactTime,
    });
  };

  /**
   * 整批下限：本輪第一場在這個組別每面可用場地上最早能開打的時間，取第 `need` 小。
   *
   * 用同一個 `placeMatch`（時段、休息、`courtGaps` 既有區間都算），但**不看隊伍忙
   * 碌**——下限只管場地，隊伍忙碌照常在排每一場時處理。等不到就回 `null`（退回規
   * 則）：能開打的場地不到 `need` 面，或第 `need` 小的時間和最早的時間落在不同的
   * 時段（要等過休息、收場或換日）。所以「不補」不會為了湊齊一批而把一輪推到另一
   * 個時段去。
   */
  const roundFloorFor = (state: DivisionState): { floor: number | null; need: number } => {
    const head = state.queue[state.cursor];
    const need = Math.min(remainingInRound(state), state.courts.length);
    const starts: number[] = [];

    for (const court of state.courts) {
      const intervals = existingByCourt.get(court);
      const placement = placeMatch(
        Math.max(courtFreeAt.get(court) ?? opening, state.roundBarrier),
        head,
        [],
        busyByTeam,
        state.windows,
        state.longestWindow,
        intervals,
      );

      if (typeof placement !== 'string') starts.push(placement.start);
    }

    if (starts.length < need) return { floor: null, need };

    starts.sort((x, y) => x - y);

    const floor = starts[need - 1];
    const earliestWindow = fitSlot(starts[0], head.playMinutes, state.windows)?.window;
    const floorWindow = fitSlot(floor, head.playMinutes, state.windows)?.window;

    return { floor: earliestWindow === floorWindow ? floor : null, need };
  };

  /** The earliest this division could start its head, and on which court. */
  const bestFor = (state: DivisionState): Candidate | UnplacedReason => {
    if (state.courts.length === 0 || state.windows.length === 0) return 'no_courts';

    const head = state.queue[state.cursor];
    const reasons: UnplacedReason[] = [];
    let best: Candidate | null = null;
    let from = state.roundBarrier;
    const latest = sourceDeadline.get(head) ?? Infinity;
    for (const source of head.sources) {
      const start = startByEntry.get(source);
      if (start !== undefined) from = Math.max(from, start + sourceDuration(source, head));
    }

    if (batchRounds && state.sharesCourts) {
      // 本輪還沒排進任何一場時，每次評估都重算：別的組別在這期間排進的場次會改變
      // 場地何時空出來。第一場排進後凍結，同一個下限管到第 `need` 場。
      if (state.roundPlaced === 0) {
        const { floor, need } = roundFloorFor(state);

        state.roundFloor = floor;
        state.roundNeed = need;
      }

      if (state.roundFloor != null && state.roundPlaced < state.roundNeed) {
        from = Math.max(from, state.roundFloor);
      }
    }

    for (const court of state.courts) {
      const freeAt = courtFreeAt.get(court) ?? opening;
      const intervals = existingByCourt.get(court);
      const placement = placeMatch(
        Math.max(freeAt, from),
        head,
        head.teams,
        busyByTeam,
        state.windows,
        state.longestWindow,
        intervals,
      );

      if (typeof placement === 'string') {
        reasons.push(placement);
        continue;
      }
      if (placement.start > latest) {
        reasons.push('day_full');
        continue;
      }

      // tie-break 的「閒度」＝ max(純量 freeAt, 候選開賽前最後一個既有區間的結束)，
      // 時間相同時仍挑最閒的場地。沒有既有區間時就是 `freeAt` 本身。
      let effectiveFreeAt = freeAt;

      for (const busy of intervals ?? []) {
        if (busy.end <= placement.start && busy.end > effectiveFreeAt) effectiveFreeAt = busy.end;
      }

      const candidate: Candidate = { ...placement, court, freeAt: effectiveFreeAt };

      if (best === null || betterCourt(candidate, best)) best = candidate;
    }

    // Every court refused. `no_window` only if *no* court could ever hold it —
    // one court reporting `day_full` means the match itself is playable and it
    // is the calendar, not its length, that ran out.
    if (best === null) return reasons.every((r) => r === 'no_window') ? 'no_window' : 'day_full';

    return best;
  };

  // Until every division's queue is empty. Each pass places exactly one match:
  // the one that can start earliest anywhere in the event.
  for (;;) {
    const candidates: { state: DivisionState; candidate: Candidate }[] = [];

    for (const state of states) {
      // 排不進去的隊首不擋任何人：它不佔場地、不推進障礙，所以就地報掉、往下一場
      // 走，同一輪掃描裡繼續為這個組別找出真正的候選。它不改變任何共用狀態，所以
      // 其他組別在這一輪已經算好的候選仍然有效。
      while (state.cursor < state.queue.length) {
        prepare(state);

        const head = state.queue[state.cursor];
        const pin = pinnedByEntry.get(head);
        if (pin !== undefined) {
          recordPlacement(state, head, pin.startMinute, pin.courtNo, pinnedDayIndex(options, pin.startMinute));
          state.cursor += 1;
          continue;
        }

        const best = bestFor(state);

        if (typeof best === 'string') {
          unplaced.push({
            key: state.queue[state.cursor].match.key,
            divisionId: state.division.divisionId,
            reason: best,
          });
          state.cursor += 1;
          continue;
        }

        candidates.push({ state, candidate: best });
        break;
      }
    }

    if (candidates.length === 0) break;

    // 全域選擇：先比開賽時間，時間相同才比組別順序。`states` 已經依 `(order,
    // divisionId)` 排序，而每個組別在這一輪最多只有一個候選，所以 `rank` 同時把
    // 組別順序、階段、輪次、key 全部涵蓋了——這個序是全序的。輪流時在兩者之間
    // 多比一鍵組別輪序（輪數少的先）；它是由輸入決定的整數，`rank` 仍是最後一鍵。
    let winner = candidates[0];

    for (const entry of candidates.slice(1)) {
      if (entry.candidate.start !== winner.candidate.start) {
        if (entry.candidate.start < winner.candidate.start) winner = entry;
        continue;
      }

      if (alternate) {
        const ordinal = entry.state.queue[entry.state.cursor].roundOrdinal;
        const winnerOrdinal = winner.state.queue[winner.state.cursor].roundOrdinal;

        if (ordinal !== winnerOrdinal) {
          if (ordinal < winnerOrdinal) winner = entry;
          continue;
        }
      }

      if (entry.state.rank < winner.state.rank) winner = entry;
    }

    const state = winner.state;
    const head = state.queue[state.cursor];
    const { start, court, dayIndex } = winner.candidate;
    courtFreeAt.set(court, start + head.occupancy);

    for (const team of head.teams) {
      const list = busyByTeam.get(team);
      const interval = { start, end: start + head.teamMinutes };

      if (list) list.push(interval);
      else busyByTeam.set(team, [interval]);
    }

    recordPlacement(state, head, start, court, dayIndex);

    state.roundPlaced += 1;
    state.cursor += 1;
  }

  return { placed: scheduled, unplaced };
}

interface DeadlineDivision {
  id: string;
  rank: number;
  courts: number[];
  windows: DayWindow[];
  entries: DeadlineMatch[];
}

interface DeadlineMatch {
  entry: QueuedMatch;
  division: DeadlineDivision;
  successors: DeadlineMatch[];
  predecessors: DeadlineMatch[];
  latest: number;
}

interface StartRange extends Candidate {
  latest: number;
}

interface PlacementCalendar {
  positions: Map<DeadlineMatch, ScheduledMatch>;
  courts: Map<number, Busy[]>;
  teams: Map<string, Busy[]>;
}

function book<Key>(calendar: Map<Key, Busy[]>, key: Key, busy: Busy): () => void {
  const intervals = calendar.get(key) ?? [];
  intervals.push(busy);
  calendar.set(key, intervals);
  return () => {
    intervals.splice(intervals.lastIndexOf(busy), 1);
  };
}

function place(
  calendar: PlacementCalendar, match: DeadlineMatch, court: number, startMinute: number, dayIndex: number,
): () => void {
  const { entry, division } = match;
  calendar.positions.set(match, {
    key: entry.match.key, divisionId: division.id, court, startMinute, dayIndex,
    durationMinutes: entry.playMinutes, exactTime: entry.exactTime,
  });
  const releaseCourt = book(calendar.courts, court, { start: startMinute, end: startMinute + entry.occupancy });
  const releaseTeams = entry.teams.map((team) => book(calendar.teams, team, {
    start: startMinute, end: startMinute + entry.teamMinutes, playEnd: startMinute + entry.playMinutes,
  }));
  return () => {
    calendar.positions.delete(match);
    releaseCourt();
    for (const release of releaseTeams) release();
  };
}

function newCalendar(
  existing: ExistingOccupancy | undefined, fixed: ReadonlyMap<DeadlineMatch, FixedPlacement>,
): PlacementCalendar {
  const calendar: PlacementCalendar = { positions: new Map(), courts: new Map(), teams: new Map() };
  for (const { court, start, end } of existing?.courts ?? []) book(calendar.courts, court, { start, end });
  for (const { teamId, ...busy } of existing?.teams ?? []) book(calendar.teams, teamId, busy);
  for (const [match, { courtNo, startMinute, dayIndex }] of fixed) {
    place(calendar, match, courtNo, startMinute, dayIndex);
  }
  return calendar;
}

type FixedPlacement = PinnedMatch & Pick<ScheduledMatch, 'dayIndex'>;

/** Intersect playing windows and dependency bounds with the legal start ranges on each court. */
function legalStarts(match: DeadlineMatch, calendar: PlacementCalendar, opening: number): StartRange[] {
  let earliest = opening;
  let latest = match.latest;
  for (const predecessor of match.predecessors) {
    const source = calendar.positions.get(predecessor);
    if (source === undefined) return [];
    earliest = Math.max(earliest, source.startMinute + sourceDuration(predecessor.entry, match.entry));
  }
  for (const successor of match.successors) {
    const destination = calendar.positions.get(successor);
    if (destination !== undefined) {
      latest = Math.min(latest, destination.startMinute - sourceDuration(match.entry, successor.entry));
    }
  }
  if (earliest > latest) return [];

  const { playMinutes, occupancy, teamMinutes } = match.entry;
  // A busy [a,b) forbids integer starts strictly between a-duration and b.
  const teamBlocks = match.entry.teams.flatMap((team) => (calendar.teams.get(team) ?? []).map(({ start, end }) => ({
    start: Math.floor(start - teamMinutes) + 1, end: Math.ceil(end),
  })));
  const ranges: StartRange[] = [];
  for (const court of match.division.courts) {
    const courtBusy = calendar.courts.get(court) ?? [];
    const blocked = [...teamBlocks, ...courtBusy.map(({ start, end }) => ({
      start: Math.floor(start - occupancy) + 1, end: Math.ceil(end),
    }))].sort((a, b) => a.start - b.start);
    for (const window of match.division.windows) {
      let start = Math.ceil(Math.max(window.start, earliest));
      const last = Math.floor(Math.min(window.end - playMinutes, latest));
      if (start > last) continue;
      const add = (end: number) => {
        const freeAt = courtBusy.reduce((free, busy) => busy.end <= start ? Math.max(free, busy.end) : free, opening);
        ranges.push({ start, latest: end, court, dayIndex: window.dayIndex, freeAt });
      };
      for (const busy of blocked) {
        if (busy.end <= start) continue;
        if (busy.start > last) break;
        if (busy.start > start) add(busy.start - 1);
        start = busy.end;
        if (start > last) break;
      }
      if (start <= last) add(last);
    }
  }
  return ranges.sort((a, b) => a.start - b.start || a.freeAt - b.freeAt || a.court - b.court);
}

function deadlineDivisions(
  divisions: SchedulableDivision[], options: ScheduleOptions, pins: ReadonlyMap<MatchKey, PinnedMatch>,
): DeadlineDivision[] {
  return byDivisionOrder(divisions).map((division, rank) => {
    const result: DeadlineDivision = {
      id: division.divisionId, rank,
      courts: playableCourts(division, Math.max(1, options.courtCount)),
      windows: buildWindows(options, new Set(division.dayIndexes), division.days),
      entries: [],
    };
    result.entries = buildQueue(division, pins, options.teamTurnaround !== false).map((entry) => ({
      entry, division: result, successors: [], predecessors: [], latest: Infinity,
    }));
    // Consecutive playable rounds also link the last round of one stage to the
    // first round of the next. Their transitive edges maintain the stage barrier.
    const rounds = new Map<number, DeadlineMatch[]>();
    const byEntry = new Map(result.entries.map((match) => [match.entry, match]));
    for (const match of result.entries) {
      const round = rounds.get(match.entry.roundOrdinal) ?? [];
      round.push(match);
      rounds.set(match.entry.roundOrdinal, round);

      const predecessors = new Set(rounds.get(match.entry.roundOrdinal - 1) ?? []);
      for (const source of match.entry.sources) predecessors.add(byEntry.get(source)!);
      match.predecessors = [...predecessors];
      for (const predecessor of predecessors) predecessor.successors.push(match);
    }
    return result;
  });
}

function propagateDeadlines(
  matches: DeadlineMatch[], fixed: ReadonlyMap<DeadlineMatch, PinnedMatch>,
): boolean {
  // Reverse topological traversal lets each successor contribute its tightest
  // bound before we visit its predecessors, including direct bracket feeds.
  const remaining = new Map(matches.map((match) => [match, match.successors.length]));
  const queue = matches.filter((match) => match.successors.length === 0);
  for (const [match, pin] of fixed) match.latest = pin.startMinute;

  for (const match of queue) {
    const pin = fixed.get(match);
    if (pin !== undefined && pin.startMinute > match.latest) return false;
    for (const predecessor of match.predecessors) {
      const duration = sourceDuration(predecessor.entry, match.entry, pin !== undefined && fixed.has(predecessor));
      predecessor.latest = Math.min(predecessor.latest, match.latest - duration);
      const left = remaining.get(predecessor)! - 1;
      remaining.set(predecessor, left);
      if (left === 0) queue.push(predecessor);
    }
  }
  return queue.length === matches.length;
}

function hasDisplacementEvidence(
  missing: DeadlineMatch, deadlines: DeadlineMatch[], matches: DeadlineMatch[], original: ScheduleOutcome, opening: number,
  existing: ExistingOccupancy | undefined, fixed: ReadonlyMap<DeadlineMatch, FixedPlacement>,
): boolean {
  const calendar = newCalendar(existing, fixed);
  const byKey = new Map(original.placed.map((row) => [row.key, row]));
  // Include every placed target, including groups without a finite deadline.
  const movable = new Map<DeadlineMatch, () => void>();
  for (const match of matches) {
    const row = byKey.get(match.entry.match.key);
    if (row === undefined || fixed.has(match)) continue;
    movable.set(match, place(calendar, match, row.court, row.startMinute, row.dayIndex));
  }

  for (const predecessor of deadlines) {
    if (predecessor.division === missing.division) continue;
    const position = calendar.positions.get(predecessor);
    if (position === undefined) continue;
    const { court, startMinute, dayIndex } = position;
    const fitsAtPosition = () => legalStarts(missing, calendar, opening)
      .some((range) => range.court === court && range.start <= startMinute && startMinute <= range.latest);
    if (fitsAtPosition()) continue;
    movable.get(predecessor)!();
    let canMove = false;
    if (fitsAtPosition()) {
      const release = place(calendar, missing, court, startMinute, dayIndex);
      canMove = legalStarts(predecessor, calendar, opening).length > 0;
      release();
    }
    if (canMove) return true;
    movable.set(predecessor, place(calendar, predecessor, court, startMinute, dayIndex));
  }
  return false;
}

export interface DeadlineSearchStats {
  earliest: number;
  latest: number;
  backtracking: number;
}

export interface DeadlineSearchOptions {
  nodeLimit?: number;
  onSearch?: (stats: DeadlineSearchStats) => void;
}

const DEADLINE_NODE_LIMIT = 4096;

type SearchStrategy = keyof DeadlineSearchStats;
type SearchResult = 'found' | 'no_solution' | 'budget_exhausted';

function* candidateStarts(
  ranges: StartRange[], strategy: SearchStrategy, hasDeadline: boolean, preferred?: ScheduledMatch,
): Generator<Candidate> {
  if (strategy === 'latest' && hasDeadline) {
    const best = ranges.reduce((found, range) => range.latest > found.latest ? range : found);
    yield { ...best, start: best.latest };
    return;
  }

  if (strategy !== 'backtracking') {
    yield ranges[0];
    return;
  }
  const preferredRange = preferred === undefined ? undefined : ranges.find(({ court, start, latest }) =>
    court === preferred.court && start <= preferred.startMinute && preferred.startMinute <= latest);
  if (preferred !== undefined && preferredRange !== undefined) yield { ...preferredRange, start: preferred.startMinute };
  const alreadyTried = (range: StartRange, start: number) =>
    range === preferredRange && start === preferred?.startMinute;
  for (const range of ranges) {
    if (!alreadyTried(range, range.start)) yield range;
  }
  for (const range of ranges) {
    for (let start = range.start + 1; start <= range.latest; start += 1) {
      if (!alreadyTried(range, start)) yield { ...range, start };
    }
  }
}

/** Build the deadline branch only when the original candidate proves it could help. */
export function prepareDeadlineSearch(
  divisions: SchedulableDivision[], options: ScheduleOptions, existing: ExistingOccupancy | undefined,
  pins: readonly PinnedMatch[], original: ScheduleOutcome,
): { search: (accept: (outcome: ScheduleOutcome) => boolean, settings?: DeadlineSearchOptions) => SearchResult } | undefined {
  const pinsByRef = new Map(pins.map((pin) => [`${pin.stageId}\u0000${pin.matchKey}`, pin]));
  const groups = deadlineDivisions(divisions, options, pinsByRef);
  const matches = groups.flatMap(({ entries }) => entries);
  const byRef = new Map(matches.map((match) => [queueKey(match.entry), match]));
  const fixed = new Map<DeadlineMatch, FixedPlacement>();
  const fixedCalendar = newCalendar(existing, fixed);
  for (const pin of pins) {
    const match = byRef.get(`${pin.stageId}\u0000${pin.matchKey}`);
    if (match === undefined || !match.division.courts.includes(pin.courtNo)) return undefined;
    const window = match.division.windows.find(({ start, end }) => start <= pin.startMinute
      && pin.startMinute + match.entry.playMinutes <= end);
    if (window === undefined) return undefined;
    const courtBusy = fixedCalendar.courts.get(pin.courtNo) ?? [];
    if (courtBusy.some(({ start, end }) => overlapsWindow(pin.startMinute, match.entry.occupancy, start, end))
      || clearTeams(pin.startMinute, match.entry.playMinutes, match.entry.teams, fixedCalendar.teams, true) !== null) return undefined;
    fixed.set(match, { ...pin, dayIndex: window.dayIndex });
    place(fixedCalendar, match, pin.courtNo, pin.startMinute, window.dayIndex);
  }
  if (fixed.size === 0 || !propagateDeadlines(matches, fixed)) return undefined;

  const deadlines = matches.filter((match) => Number.isFinite(match.latest) && !fixed.has(match));
  if (deadlines.length === 0) return undefined;
  const opening = [buildWindows(options), ...groups.map(({ windows }) => windows)]
    .reduce((first, windows) => Math.min(first, windows[0]?.start ?? Infinity), Infinity);
  const placedByKey = new Map(original.placed.map((row) => [row.key, row]));
  const unplacedKeys = new Set(original.unplaced.map(({ key }) => key));
  const missed = deadlines.some(({ entry, latest }) =>
    unplacedKeys.has(entry.match.key) || (placedByKey.get(entry.match.key)?.startMinute ?? -Infinity) > latest);

  if (!missed) {
    if (original.unplaced.length !== 1) return undefined;
    const missing = byRef.get(original.unplaced[0].key)!;
    const seen = new Set<DeadlineMatch>();
    const predecessors = [...missing.predecessors];
    for (const predecessor of predecessors) {
      if (fixed.has(predecessor)) return undefined;
      if (seen.has(predecessor)) continue;
      seen.add(predecessor);
      predecessors.push(...predecessor.predecessors);
    }
    if (!hasDisplacementEvidence(missing, deadlines, matches, original, opening, existing, fixed)) return undefined;
  }

  const alternate = options.courtSharing?.mode === 'alternate';
  return {
    search(accept, settings = {}) {
      const limit = Math.min(settings.nodeLimit ?? DEADLINE_NODE_LIMIT, DEADLINE_NODE_LIMIT);
      const stats: DeadlineSearchStats = { earliest: 0, latest: 0, backtracking: 0 };
      let used = 0;

      function trial(strategy: SearchStrategy, preferred?: ReadonlyMap<MatchKey, ScheduledMatch>): SearchResult {
        const calendar = newCalendar(existing, fixed);
        const stack: {
          match: DeadlineMatch; candidates: Generator<Candidate>; release?: () => void;
        }[] = [];

        for (;;) {
          if (calendar.positions.size === matches.length) {
            if (accept({ placed: [...calendar.positions.values()], unplaced: [] })) return 'found';
          } else {
            const selection = selectMatch(groups, calendar, opening, alternate);
            if (selection !== undefined) {
              const { match, ranges } = selection;
              stack.push({ match, candidates: candidateStarts(
                ranges, strategy, Number.isFinite(match.latest), preferred?.get(match.entry.match.key),
              ) });
            } else if (strategy !== 'backtracking') {
              return 'no_solution';
            }
          }

          while (stack.length > 0) {
            const frame = stack[stack.length - 1];
            frame.release?.();
            const next = frame.candidates.next();
            if (next.done) {
              stack.pop();
              continue;
            }
            if (used >= limit) return 'budget_exhausted';
            used += 1;
            stats[strategy] += 1;
            const { court, start, dayIndex } = next.value;
            frame.release = place(calendar, frame.match, court, start, dayIndex);
            break;
          }
          if (stack.length === 0) return 'no_solution';
        }
      }

      let result: SearchResult = 'no_solution';
      for (const strategy of ['earliest', 'latest'] as const) {
        result = trial(strategy);
        if (result !== 'no_solution') break;
      }
      if (result === 'no_solution') {
        // An alternate policy can scatter a round over the last few minutes
        // before a pin. Try a packed ordering first in the backtracking branch.
        // These coordinates still pass legalStarts and use the same node budget.
        const sequential = alternate ? scheduleOnce(divisions, {
          ...options, courtSharing: { mode: 'sequential', fillIdleCourts: true },
        }, existing, pins) : undefined;
        const preferred = sequential?.unplaced.length === 0
          ? new Map(sequential.placed.map((row) => [row.key, row])) : undefined;
        result = trial('backtracking', preferred);
      }
      settings.onSearch?.(stats);
      return result;
    },
  };
}

function selectMatch(groups: DeadlineDivision[], calendar: PlacementCalendar, opening: number, alternate: boolean) {
  let selected: { match: DeadlineMatch; ranges: StartRange[] } | undefined;
  for (const group of groups) {
    const match = group.entries.find((entry) => !calendar.positions.has(entry)
      && entry.predecessors.every((source) => calendar.positions.has(source)));
    if (match === undefined) continue;
    const ranges = legalStarts(match, calendar, opening);
    // Adding more occupancy cannot make this already ready match fit.
    if (ranges.length === 0) return undefined;
    if (selected === undefined) {
      selected = { match, ranges };
      continue;
    }
    const priority = match.latest - selected.match.latest
      || ranges[0].start - selected.ranges[0].start
      || (alternate ? match.entry.roundOrdinal - selected.match.entry.roundOrdinal : 0)
      || group.rank - selected.match.division.rank;
    if (priority < 0) selected = { match, ranges };
  }
  return selected;
}


/**
 * Everything on the sheet that cannot be played as it stands.
 *
 * 兩兩比對的部分**天生就是跨組別的**：它只看場地與時間，完全不知道階段、也不知
 * 道組別存在。所以「兩個組別搶同一面場地」這件事不需要為它寫任何新程式碼——它本
 * 來就會被抓到。這是有意保持的，測試用測的方式確認，而不是改實作。
 *
 * 時段檢查則相反，一定要知道組別：每一場比賽要對照的是**它自己那個組別**的開放
 * 時段。一個只打第 1 天的組別，把比賽排到第 2 天是錯的，即使第 2 天對別的組別來
 * 說是正常比賽日。
 */
export function findConflicts(
  scheduled: ScheduledMatch[],
  matches: GeneratedMatch[],
  resolveTeams: (m: GeneratedMatch) => string[],
  options: ScheduleOptions,
  divisions: DivisionSchedule[],
  teamBuffer?: {
    newMatchKeys: ReadonlySet<MatchKey>;
    occupancyByMatch: ReadonlyMap<MatchKey, number>;
  },
): ScheduleConflict[] {
  const byKey = new Map(matches.map((m) => [m.key, m]));
  const conflicts: ScheduleConflict[] = [];

  // 認不出組別的排程一律用整場賽事的時段來看。這比直接判它違規好：呼叫端可能只是
  // 還沒把組別接上來，而把「我不知道你屬於哪一組」報成「你排在比賽時間外」，會讓
  // 主辦方去找一個根本不存在的時間問題。
  const eventHours = {
    windows: buildWindows(options),
    breaks: absoluteBreaks(options),
  };
  const hoursByDivision = new Map(
    divisions.map((division) => {
      const days = new Set(division.dayIndexes);

      return [
        division.divisionId,
        {
          windows: buildWindows(options, days, division.days),
          breaks: absoluteBreaks(options, days),
        },
      ];
    }),
  );

  const teamsFor = (key: MatchKey): string[] => {
    const match = byKey.get(key);
    return match ? resolveTeams(match) : [];
  };

  for (let i = 0; i < scheduled.length; i += 1) {
    for (let j = i + 1; j < scheduled.length; j += 1) {
      const x = scheduled[i];
      const y = scheduled[j];
      const overlap = overlapsWindow(x.startMinute, x.durationMinutes, y.startMinute, y.startMinute + y.durationMinutes);
      const checkBuffer = teamBuffer !== undefined && (teamBuffer.newMatchKeys.has(x.key) || teamBuffer.newMatchKeys.has(y.key));
      if (!overlap && !checkBuffer) continue;
      if (!overlap) {
        const earlier = x.startMinute <= y.startMinute ? x : y;
        const later = earlier === x ? y : x;
        const occupancy = teamBuffer?.occupancyByMatch.get(earlier.key) ?? earlier.durationMinutes;
        if (earlier.startMinute + occupancy <= later.startMinute) continue;
      }

      const keys = [x.key, y.key].sort();

      if (overlap && x.court === y.court) {
        conflicts.push({
          kind: 'court_double_booked',
          matchKeys: keys,
          message: `${keys[0]} and ${keys[1]} overlap on court ${x.court}.`,
        });
      }

      const shared = teamsFor(x.key).filter((t) => teamsFor(y.key).includes(t));
      if (shared.length > 0) {
        conflicts.push({
          kind: 'team_double_booked',
          matchKeys: keys,
          message: `${keys[0]} and ${keys[1]} overlap for team ${shared.join(', ')}.`,
        });
      }
    }
  }

  for (const s of scheduled) {
    const hours = hoursByDivision.get(s.divisionId) ?? eventHours;
    const end = s.startMinute + s.durationMinutes;
    const inside = hours.windows.some((w) => w.start <= s.startMinute && end <= w.end);

    if (inside) continue;

    const hit = hours.breaks.filter((b) => overlapsWindow(s.startMinute, s.durationMinutes, b.start, b.end));

    if (hit.length === 0) {
      conflicts.push({
        kind: 'outside_playing_hours',
        matchKeys: [s.key],
        message: `${s.key} is outside its division's playing hours.`,
      });
      continue;
    }

    for (const b of hit) {
      conflicts.push({
        kind: 'inside_break',
        matchKeys: [s.key],
        message: `${s.key} runs during ${b.label ?? 'break'}.`,
        breakLabel: b.label,
      });
    }
  }

  return conflicts;
}
