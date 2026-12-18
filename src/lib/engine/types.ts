/**
 * Tournament engine — shared types.
 *
 * Everything under `src/lib/engine` is pure: no database access, no React, no
 * `Date.now()`, no randomness that isn't seeded through an argument. Given the
 * same inputs these functions always produce the same output, which is what
 * makes the scheduling rules testable in isolation from Supabase and the UI.
 *
 * Ids here are opaque strings. The engine never generates database ids; it
 * generates stable *keys* (see `MatchKey`) that the persistence layer maps onto
 * rows. That keeps regeneration idempotent: re-running a generator over the
 * same stage produces the same keys, so scores already recorded can be matched
 * back up instead of being orphaned.
 */

import type {
  CrossGroupRule,
  FinalRankingRule,
  TieResolutionMethod,
  TiebreakCriterion,
  TiebreakRule,
  SwissTiebreakValue,
} from './tiebreak';

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

export interface Team {
  id: string;
  name: string;
  /** Club / school / association. Used to spread same-org teams across groups. */
  org?: string | null;
  /**
   * Seeding rank, 1 = strongest. `null` means unseeded; unseeded teams sort
   * after every seeded team, in `name` order, so results stay deterministic.
   */
  seed?: number | null;
  /** Stable database order used when stage seeds are missing. */
  teamNo?: number;
}

// ---------------------------------------------------------------------------
// Stage configuration
// ---------------------------------------------------------------------------

export type StageFormat =
  | 'round_robin'
  | 'swiss'
  | 'single_elim'
  | 'double_elim'
  | 'group_double_elim';

export type GroupMethod = 'random' | 'seed';
export type SameUnitRule = 'separate' | 'allow';

/**
 * How long one match occupies a court.
 *
 * - `timed`  — hard clock, followed by any configured extra ends. The stage
 *              decides whether a level finish is allowed. Schedule times are authoritative.
 * - `ends`   — fixed number of ends (mènes). Duration is an estimate, so
 *              schedule times are advisory.
 * - `open`   — play to the point cap with no clock. Duration is an estimate.
 */
export type TimeMode = 'timed' | 'ends' | 'open';

export interface TimeConfig {
  mode: TimeMode;
  /** `timed`: the hard limit. `open`: the planning estimate. Unused for `ends`. */
  minutes?: number;
  /** `ends` only: number of ends played. */
  endsLimit?: number;
  /** `ends` only: planning estimate per end. */
  minutesPerEnd?: number;
  /** Turnaround before the court or either team can play again. Applies to all three modes. */
  bufferMinutes: number;
  /** Timed only: extra ends after the clock expires; scheduling is unchanged. */
  extraEnds?: 0 | 1 | 2;
}

/** What happens after the winners' and losers' brackets each produce a champion. */
export type GrandFinalMode =
  /** No final. Winners' bracket champion places 1st, losers' champion 2nd. */
  | 'none'
  /** One decider. Its winner places 1st — the losers' champion needs a single win. */
  | 'single'
  /** True double elimination: if the losers' champion wins, a second decider is played. */
  | 'reset';

/** How many final places an elimination stage promises to decide explicitly. */
export type PlacementScope = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export type PlacementRule = 'band';
export type PairingRule = 'crossover-v1' | 'draw-v1' | 'avoid-v1';
export type ByeRule = 'draw' | 'fill-best-next';
export type TieMode = 'playoff' | 'tie';

export interface StageConfig {
  format: StageFormat;
  /** Round robin only; missing means draws are disabled. */
  allowDraws?: boolean;
  /** Round robin only. Each pair plays once per cycle; missing means one cycle. */
  cycleCount?: number;
  /** Points that end a match (e.g. 11 in qualifying, 13 in the final). */
  pointsToWin: number;
  /** Winning side's points in a forfeit. Missing means pointsToWin. */
  forfeitWinScore?: number;
  /** Forfeiting side's points. Missing means 0. */
  forfeitLoseScore?: number;
  byeWinScore?: number;
  byeLoseScore?: number;
  time: TimeConfig;
  /** Grouped formats: how many groups to split the field into. */
  groupCount?: number;
  /** Grouped formats. Missing on stored legacy round robin stages retains the old draw. */
  groupMethod?: GroupMethod;
  /** Grouped formats. Missing on stored legacy round robin stages retains the old draw. */
  sameUnit?: SameUnitRule;
  /** `swiss` only: total rounds to be played. */
  roundCount?: number;
  /** `double_elim` only. Defaults to `'none'`; group double elimination forbids finals. */
  grandFinal?: GrandFinalMode;
  /** `double_elim` only. Missing on stored legacy stages retains the old paths. */
  placementRule?: PlacementRule;
  /** Missing on stored legacy stages retains the existing advancement pairing. */
  pairingRule?: PairingRule;
  /** Required for a new grouped-source elimination pairing with a non-power-of-two field. */
  byeRule?: ByeRule;
  /** Elimination only. Missing means `'playoff'`. */
  tieMode?: TieMode;
  /** Elimination only. Defaults to `2` for legacy rows. */
  placementScope?: PlacementScope;
  /** How many teams carry into the next stage. `null` for the final stage. */
  advanceCount?: number | null;
  /**
   * Grouped, non-final stages only: how many teams each group sends on, in group
   * order. Its sum is `advanceCount`. Missing means an even split.
   */
  groupAdvanceCounts?: number[];
  /**
   * `round_robin` and `swiss` (#67): how teams level on wins (or draw-enabled
   * points) are ordered.
   * Missing means `diff-v1`, the rule every stage used before rules existed
   * (#19). Swiss stages store `diff-v1` or a `swiss-v1:` string.
   */
  tiebreakRule?: TiebreakRule;
  /**
   * `round_robin` and `group_double_elim` only: how equal places in different
   * groups compare. Missing means `manual` (#19).
   */
  crossGroupRule?: CrossGroupRule;
  /**
   * The division's last stage only: how overall placements are published.
   * Missing means `scope-only` (#19).
   */
  finalRankingRule?: FinalRankingRule;
}

// ---------------------------------------------------------------------------
// Matches
// ---------------------------------------------------------------------------

/**
 * Where a match sits in its stage. Unique within a stage, and stable across
 * regeneration — this is the idempotency key described at the top of the file.
 *
 * Examples: `"rr:g1:r3:m2"`, `"swiss:r2:m5"`, `"de:wb:r2:m1"`, `"de:lb:r3:m1"`,
 * `"de:gf:1"`, `"de:gf:2"`.
 */
export type MatchKey = string;

/** Which side of a double-elimination bracket a match belongs to. */
export type BracketSide = 'winners' | 'losers' | 'grand_final' | 'placement';

/**
 * A team slot in a bracket match. Either a concrete team, a bye, or a reference
 * to a slot that is not decided yet.
 */
export type Slot =
  | { kind: 'team'; teamId: string }
  | { kind: 'bye' }
  /** The loser ranked `seedRank` among the losing teams from fixed source matches. */
  | { kind: 'band'; sources: readonly MatchKey[]; seedRank: number }
  /** Filled by the winner of another match. */
  | { kind: 'winner_of'; matchKey: MatchKey }
  /** Filled by the loser of another match (losers' bracket feeds). */
  | { kind: 'loser_of'; matchKey: MatchKey };

export interface GeneratedMatch {
  key: MatchKey;
  /** 1-based. All matches in round N are scheduled before any in round N+1. */
  round: number;
  /** 1-based group number for `round_robin`; `undefined` for other formats. */
  group?: number;
  side?: BracketSide;
  a: Slot;
  b: Slot;
  /**
   * True for a match that may turn out not to be needed — currently only the
   * second grand final under `grandFinal: 'reset'`. The scheduler still
   * reserves a slot for it; the UI marks it "if required".
   */
  conditional?: boolean;
  /** A scheduled Swiss slot whose teams will be assigned after earlier results. */
  reserved?: boolean;
}

/** What a format generator returns. */
export interface GeneratedBracket {
  matches: GeneratedMatch[];
  /**
   * For `round_robin`: which group each team landed in (1-based).
   * Empty for other formats.
   */
  groupAssignments: Record<string, number>;
  /** Stage-entry ordering used to resolve band feeds and tied placements. */
  placementSeeds?: readonly PlacementSeed[];
  /** Loser groups after the championship, in finishing order. */
  placementBands?: readonly PlacementBand[];
  placementRule?: PlacementRule;
  tieMode?: TieMode;
  /** The independent double-elimination graph for each group. */
  groupBrackets?: readonly { group: number; bracket: GeneratedBracket }[];
  /**
   * Total rounds this stage will run. For Swiss this is `config.roundCount`
   * even though only round 1 is generated up front.
  */
  totalRounds: number;
  /** Draw order used to persist stage-entry seeds for grouped elimination. */
  entryOrder?: readonly string[];
}

/** The stage-entry seed and team-number tie breakers for one entrant. */
export interface PlacementSeed {
  teamId: string;
  seedInStage: number | null;
  teamNo: number | null;
  /** Present for an entrant in a grouped elimination stage. */
  group?: number;
}

export interface PlacementBand {
  startRank: number;
  endRank: number;
  sources: readonly MatchKey[];
  /** Present for the independently ranked band in a grouped elimination stage. */
  group?: number;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/**
 * The opponent id recorded for a bye. A real team id can never collide with it,
 * which is the point: bye-ness must be an explicit marker, not "an id I don't
 * recognise". Inferring a bye from an unknown id silently misreads a legitimate
 * opponent as a walkover whenever the caller passes a subset of the field —
 * exactly what happens when computing one group's table from the full result
 * set.
 */
export const BYE_TEAM_ID = '__bye__';

export interface MatchResult {
  key: MatchKey;
  /**
   * Team ids as actually played — resolved from slots. For a bye, the sitting
   * team is `teamAId` and `teamBId` is `BYE_TEAM_ID`. A bye counts as a played
   * match and a win; its scores are ignored, because a walkover must not
   * inflate point difference.
   */
  teamAId: string;
  teamBId: string;
  scoreA: number;
  scoreB: number;
}

export type PlacementRank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface Placement {
  rank: PlacementRank;
  /** `null` means this place has not been decided by authoritative results yet. */
  teamId: string | null;
  /** Stable match key that decided this place, or `null` while pending. */
  decidedBy: MatchKey | null;
  /** Present for placements resolved inside a grouped elimination stage. */
  group?: number;
}

export interface EliminationPlacements {
  scope: PlacementScope;
  placements: readonly Placement[];
  complete: boolean;
}

export interface Standing {
  /** Present only on an effective manual ranking; omitted on legacy rows. */
  manual?: boolean;
  teamId: string;
  played: number;
  won: number;
  lost: number;
  /** Emitted for draw-enabled standings; legacy rows omit these fields. */
  drawn?: number;
  /** 3 per win, 1 per draw, 0 per loss. */
  points?: number;
  pointsFor: number;
  pointsAgainst: number;
  /** `pointsFor - pointsAgainst`. Petanque calls this 小分差. */
  pointsDiff: number;
  /** 1-based, after all tiebreakers. Ties that survive every tiebreaker share a rank. */
  rank: number;
  /** 1-based group, for grouped formats. */
  group?: number;
  /**
   * Whole-table `pointsFor / pointsAgainst`, for display only; `null` when
   * nothing was conceded. Set only when standings were computed with options.
   */
  pointsRatio?: number | null;
  /**
   * The step that put this team ahead of the next one; `null` for a shared
   * rank or the last row. Set only when standings were computed with options.
   */
  decidedBy?: TiebreakCriterion | null;
  /** Set when a recorded play-off or lot decided this row's place. */
  tieResolution?: TieResolutionMethod | null;
  /**
   * `swiss-v1:` rules only (#67): the picked criteria's values (not
   * head-to-head), in the rule's order.
   */
  tiebreakValues?: SwissTiebreakValue[];
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

/**
 * Minutes in a day. The scheduler's whole time model rests on this constant:
 * one scalar of absolute minutes whose origin is midnight of the *first* event
 * day. The event adapter supplies the calendar offset of each day's midnight.
 */
export const MINUTES_PER_DAY = 1440;

export interface Break {
  /**
   * Minutes from midnight of the day this break belongs to. 12:00 = 720.
   *
   * Absolute within its own day, *not* relative to when play starts. Relative
   * breaks have to be rebased every time a schedule is generated from a later
   * origin — and forgetting to rebase moves lunch to the evening. An absolute
   * wall-clock break is simply the time the director typed.
   */
  startMinute: number;
  durationMinutes: number;
  label?: string;
}

/**
 * One day of play. `startMinute` and `endMinute` are minutes from midnight *of
 * this day*, so a day is always in `[0, 1440]`; the day's position in the
 * tournament comes from its index in `ScheduleOptions.days`, not from its
 * numbers. A tournament that runs Friday and then Monday lists two days and
 * says nothing about the weekend — the gap is simply the absence of a window.
 */
export interface ScheduleDay {
  /** First minute play may start. 09:00 = 540. */
  startMinute: number;
  /** Exclusive: play must have *finished* by here. End of day = 1440. */
  endMinute: number;
  /**
   * 這一天實際開放的幾段時段（組別一天可以指定多段，例如 08:00–10:00 與
   * 13:00–15:00）。依開始時間排序、互不重疊，每段同樣是 `[start, end)`。
   *
   * 沒有這個欄位時，這一天就是 `[startMinute, endMinute)` 一段，行為與以前
   * 完全相同。有的時候，`startMinute` 與 `endMinute` 仍然填當天最早的起與最
   * 晚的訖——給只關心「這一天從幾點到幾點」的程式用；排程器看的是 `segments`。
   * 場館休息時間照樣套用在每一段上。
   */
  segments?: readonly { startMinute: number; endMinute: number }[];
  /** Breaks during which no match may run, e.g. lunch. */
  breaks?: Break[];
}

/**
 * A stretch of absolute minutes in which play may happen, half-open
 * `[start, end)`.
 *
 * Windows are the complement of everything closed: a break splits its day into
 * two windows, close of play ends the last one, and the gap between day 1 and
 * day 5 is just three days with no windows at all. That is why the scheduler
 * needs only one placement primitive (`fitInWindow`) rather than separate rules
 * for breaks, day ends and non-consecutive days.
 *
 * Named `ScheduleWindow` rather than `Window` so it never reads as the DOM
 * global inside a file that also touches browser types.
 */
export interface ScheduleWindow {
  start: number;
  end: number;
}

/**
 * 共用場地排法（#44）。多個組別共用場地、同一分鐘都能開打時誰先：
 *
 *  - `sequential`（一組先打完）：組別順序前面的先——就是加入這個設定之前的排法。
 *  - `alternate`（輪流）：組別輪序（跨階段累計的第幾輪）小的先，再比組別順序。
 *
 * `fillIdleCourts` 只在 `alternate` 時有作用：`false` 時，和別的組別共用場地的組
 * 別，每一輪的前幾場盡量同一時間開打（整批下限，見 `scheduler.ts`）。
 */
export type CourtSharingMode = 'sequential' | 'alternate';

export interface CourtSharing {
  mode: CourtSharingMode;
  fillIdleCourts: boolean;
}

export interface ScheduleOptions {
  courtCount: number;
  /** The trusted event days of play, in order. Day 0 is the first schedule row. */
  days: ScheduleDay[];
  /** Minutes from the first midnight to each day's midnight, indexed like days. */
  dayOffsets?: readonly number[];
  /** 省略＝`sequential`：輸出與加入這個選項之前逐位元相同。 */
  courtSharing?: CourtSharing;
  /** Publication counterfactual: preserve court occupancy and use play time for teams. */
  teamTurnaround?: boolean;
}

/**
 * One stage's matches, with the config that governs how long they take.
 *
 * The scheduler takes an ordered list of these rather than a flat match array,
 * because `GeneratedMatch.round` is only meaningful *within* a stage. A flat
 * array makes "qualifying round 1" and "finals round 1" look like the same
 * round, and the scheduler would then run the final before qualifying has
 * finished — with the same team booked on two courts at once. Stage sequence
 * has to be explicit; it cannot be recovered from the matches.
 */
export interface StageSchedule {
  /** 1-based, matching `stages.stage_order`. Stages run strictly in this order. */
  stageOrder: number;
  config: StageConfig;
  matches: GeneratedMatch[];
}

/**
 * One 組別 — a self-contained competition inside the event.
 *
 * 一場賽事底下可以同時跑好幾個組別（公開組、女子組、青少年組……），每個組別有
 * 自己的隊伍名單與自己的階段鏈；隊伍不會跨組別，所以兩個組別之間唯一真正共用的
 * 東西是**場地**與**時間**。這個型別就是把「共用什麼、不共用什麼」寫成資料：
 *
 *  - `stages` 是這個組別自己的階段鏈。階段障礙與輪次障礙只在組別內部成立——B 組
 *    的預賽和 A 組的決賽同時進行是完全正常的排程，不是衝突。
 *  - `courtNos` 是這個組別**被允許使用**的場地，取自賽事層級的場地池。它是子集
 *    而不是獨佔：兩個組別可以列出同一面場地，排程器負責讓它們不撞在一起。
 *  - `dayIndexes` 是這個組別**被允許使用**的比賽日，取自 `ScheduleOptions.days`
 *    的索引。索引是絕對的：只用第 2、3 天的組別寫 `[1, 2]`，而不是重新從 0 編
 *    號，否則它的時間會整整早一天。
 *
 * `order` 是 `divisions.division_order`。它存在的唯一理由是決定性：當兩個組別
 * 都能在同一分鐘開賽時，總得有人先選走那面場地，而「誰先」必須是輸入決定的，
 * 不能是陣列傳進來的順序。
 */
export interface DivisionSchedule {
  divisionId: string;
  /** `divisions.division_order`. The deterministic tie-break between divisions. */
  order: number;
  /** 1-based court numbers, a subset of the event's shared pool. */
  courtNos: number[];
  /** 0-based indexes into `ScheduleOptions.days`. */
  dayIndexes: number[];
  /**
   * 這個組別自己的每日起訖時間，覆寫 `ScheduleOptions.days` 的那一份。
   *
   * 它存在是因為 `division_days.start_minute` / `end_minute` 是真的可以填的：同
   * 一天，公開組 09:00 開打、青少年組 13:00 才開打，是主辦方設得出來的狀態。整
   * 場賽事一次排的時候，`ScheduleOptions` 只有一份，所以那份只能是**場館**的時
   * 間；組別自己的時間沒有地方放，就只能安靜地變回場館的時間——而那種錯誤看起來
   * 完全合理，沒有人會發現。
   *
   * **索引必須和 `ScheduleOptions.days` 對齊**，長度也一樣：`dayIndexes` 指的是
   * 同一組索引。所以這裡是「同樣那幾天，換一組起訖時間」，不是「另一份日曆」。
   * 省略就是沿用 `options.days`，也就是這個組別沒有任何覆寫。
   *
   * 休息時間不在這裡：午休是**場館**關門，不是組別自己的安排，所以它一直來自
   * `options.days[i].breaks`。
   */
  days?: readonly ScheduleDay[];
  stages: StageSchedule[];
}

/**
 * Court and team time that is already booked before this pass starts.
 *
 * 排程器平常從一張空的日曆開始，但瑞士制不是：第 2 輪是在第 1 輪打完之後才配對
 * 的，此時場地上已經有東西了。在單一組別的年代這件事可以用「把起始時間往後推」
 * 含混過去；一旦場地是賽事層級的共用池就不行了，因為「往後推」推的是時間，而佔
 * 用是**某面場地**在**某段時間**——別的組別佔著 1 號場並不代表 3 號場不能用。
 *
 * 所以既有佔用要原樣交給排程器：每面場地各自的忙碌區間，以及每支隊伍各自的忙碌
 * 區間（後者讓已經在打別階段的隊伍不會被重複預約）。
 */
export interface ExistingOccupancy {
  /** `court` is the 1-based court number; `[start, end)` in absolute minutes. */
  courts: readonly { court: number; start: number; end: number }[];
  /** `[start, end)` includes turnaround. `playEnd` lets fixed-row checks compare just play time. */
  teams: readonly { teamId: string; start: number; end: number; playEnd?: number }[];
  /**
   * 補空檔模式（預設 `false`）。
   *
   * `false`：既有場地佔用收斂成每面場地的最晚結束時間，新排的場次只能排在其後
   * （瑞士制下一輪等既有呼叫端行為不變）。`true`：既有場地佔用保留成區間，新排的
   * 場次可以塞進既有場次之間的空檔，但不得與任何既有區間重疊。本次新排的場次自己
   * 仍然用純量 `courtFreeAt`，所以沒有既有佔用時輸出與 `false` 逐位元相同。
   */
  courtGaps?: boolean;
}

export interface ScheduledMatch {
  key: MatchKey;
  /**
   * Which division this match belongs to.
   *
   * Carried on the placement rather than looked up from the match, because the
   * conflict checker is given a flat array of placements and has to know which
   * division's playing hours to judge each one against.
   */
  divisionId: string;
  /** 1-based. */
  court: number;
  /** Elapsed minutes since midnight of the first event day. */
  startMinute: number;
  /** 0-based index into `ScheduleOptions.days`, independent of calendar gaps. */
  dayIndex: number;
  /** Play time only — excludes the buffer. */
  durationMinutes: number;
  /**
   * False when the stage's time mode is `ends` or `open`, i.e. the clock time
   * is a planning estimate and the UI should render it as "約 10:30".
   */
  exactTime: boolean;
}

/**
 * Why a match could not be given a court and a time.
 *
 * - `no_window` — no window anywhere in the schedule is long enough to hold
 *   the match at all. More days will not help; the match itself is too long.
 * - `day_full`  — the match would fit in a window, but every window from the
 *   earliest minute it could start onwards is already taken or too short. More
 *   days or more courts would help.
 * - `no_courts` — 這個組別根本沒有東西可以排：`courtNos` 是空的（或列出的場地
 *   都不在賽事的場地池裡），或者 `dayIndexes` 選到的日子完全生不出任何時段。
 *   這和 `day_full` 是不同的病：不是排不下，是這個組別的設定本身還沒填完，
 *   加天數加場地都沒有用，要回去把組別的場地／日期勾起來。
 */
export type UnplacedReason = 'no_window' | 'day_full' | 'no_courts';

export interface UnplacedMatch {
  key: MatchKey;
  /** Which division's queue this match came out of. */
  divisionId: string;
  reason: UnplacedReason;
}

/**
 * What `scheduleMatches` returns.
 *
 * Scheduling can fail now, which it never could when a day had no end: there
 * was always a later minute. With bounded days a 90-minute match cannot be put
 * into an 8-hour day that is already full, so the failure has to be reported
 * rather than papered over with a time nobody can play at.
 */
export interface ScheduleOutcome {
  placed: ScheduledMatch[];
  unplaced: UnplacedMatch[];
  /**
   * 「輪流＋不補」整場退回成「補」時才有（#44 待決 1）：不補時會多幾場排不進。
   * 產生頁靠它說明為什麼結果看起來像「補」。
   */
  fillFallback?: { extraUnplaced: number };
}

/**
 * Why a placement cannot be played as it stands.
 *
 * `inside_break` 和 `outside_playing_hours` 在排程器眼中是同一件事——都是「不在
 * 任何一個開放時段裡」——但對場上的人不是。前者可以指名道姓說「排在午休裡面」，
 * 後者只能說「排在比賽時間外」。訊息品質是唯一的分家理由，判定用的仍然是同一份
 * 時段表：先看有沒有落在時段內，落在時段外才去問是哪一段休息接住了它。
 */
export interface ScheduleConflict {
  kind:
    | 'team_double_booked'
    | 'court_double_booked'
    | 'inside_break'
    | 'outside_playing_hours';
  matchKeys: MatchKey[];
  message: string;
  breakLabel?: string;
}
