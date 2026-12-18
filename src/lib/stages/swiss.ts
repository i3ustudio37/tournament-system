/**
 * The next Swiss round.
 *
 * Swiss is the one format that cannot be drawn up front. Round 1 is a seeded
 * fold, but every later round pairs by current standing under the constraint
 * that no two teams meet twice, so it does not exist until the round before it
 * has been played. `generateTournamentSchedule` therefore emits round 1 and says
 * so; this is the other half.
 *
 * Three things it has to get right.
 *
 * **Refuse mid-round.** Pairing on a half-finished round would pair teams by a
 * table that is about to change, and the rounds cannot be un-drawn once they are
 * on the wall. The outstanding matches are named, because "還不能配對" leaves a
 * director looking for which piste to chase.
 *
 * **Every result, not just the last round's.** `generateSwissNextRound` needs
 * the whole history to know who has already met whom and who has already had a
 * bye. It recovers the round number from the result key, which is why the
 * results are keyed by bare `match_key` here rather than by the composite ref
 * `toMatchResults` produces by default.
 *
 * **Start after what is already booked, not after the day.** The new round is
 * scheduled against the calendar as it actually stands: every match that already
 * has a court and a time is handed to the scheduler as existing occupancy.
 *
 * 這一點以前是用「把一天的起始時間往後推到本階段最後一場結束」含混過去的，而在
 * 場地屬於整場賽事共用池之後那個做法就錯了：往後推的是**時間**，但佔用是**某一
 * 面場地**的某一段時間。別的組別佔著 1 號場並不代表 3 號場不能用，而把起點整個
 * 往後推，等於把所有空著的場地一起丟掉。反過來，只看本階段的佔用又會直接排到別
 * 的組別頭上。所以佔用要原樣交出去，讓排程器逐面場地判斷。
 *
 * **每一場佔多久，由它自己那個階段決定。** 一場既有比賽佔住場地的時間是它自己
 * 的單場時間加換場緩衝，不是正在抽的這個階段的。兩者拿混了會少算——別的組別的
 * 決賽一場 90 分鐘，用瑞士制的 55 分鐘去記，第 56 分鐘就會有人被排進一面還在打
 * 的場地。所以整場賽事的階段清單也要傳進來。
 *
 * Pure, so `./swiss.test.ts` exercises it without a database or a clock.
 */

import type {
  ExistingOccupancy,
  GeneratedMatch,
  MatchKey,
  MatchResult,
  ScheduleOutcome,
  ScheduledMatch,
  Team,
} from '@/lib/engine';
import {
  BYE_TEAM_ID,
  generateSwissNextRound,
  isWalkover,
  occupancyMinutes,
  scheduleMatches,
} from '@/lib/engine';
import type { Division } from '@/lib/divisions/types';
import type { TablesInsert } from '@/lib/supabase/database.types';
import type { OperationLogData } from '@/lib/board/operation-log';

import { describeMatchKey } from './labels';
import { toMatchRows } from './mapping';
import { classifyMatch, isDecided, toMatchResults } from './results';
import type { ScoredMatchRecord } from './results';
import { placedMatches } from './schedule';
import type { EventResources, MatchRecord, StageRecord } from './types';
import { eventDayOffsets, toDivisionSchedule, toScheduleOptions } from './types';

const SWISS_KEY = /^swiss:r(\d+):m(\d+)$/;

export const SWISS_WITHDRAWAL_READ_ERROR = '無法讀取退賽名單，請重新整理後再抽下一輪。';

/** Use recorded entrants when present. Legacy stages recover them from round 1. */
export function swissStageField(
  stageId: string,
  entries: readonly { stageId: string; teamId: string; seedInStage: number | null }[],
  matches: readonly MatchRecord[],
  roster: readonly Team[],
): Team[] {
  const seeds = new Map(entries.filter((entry) => entry.stageId === stageId)
    .map((entry) => [entry.teamId, entry.seedInStage]));

  if (seeds.size === 0) {
    for (const match of matches) {
      if (match.stageId !== stageId || match.roundNo !== 1 || !/^swiss:r1:m[0-9]+$/.test(match.matchKey)) continue;
      if (match.teamAId !== null) seeds.set(match.teamAId, null);
      if (match.teamBId !== null) seeds.set(match.teamBId, null);
    }
  }

  return roster.filter((team) => seeds.has(team.id))
    .map((team) => ({ ...team, seed: seeds.get(team.id) ?? team.seed }));
}

/** The round a Swiss key belongs to, or `null` for any other key. */
export function swissRoundOf(key: string): number | null {
  const parsed = SWISS_KEY.exec(key);

  return parsed === null ? null : Number(parsed[1]);
}

/** Match columns shared by consumers that do not read `end_scores`. */
export function hasSwissReservationShape(
  match: Pick<MatchRecord,
    'matchKey' | 'roundNo' | 'matchNo' | 'courtNo' | 'scheduledAt' | 'teamAId' | 'teamBId'
      | 'scoreA' | 'scoreB' | 'status' | 'conditional'>,
): boolean {
  const round = swissRoundOf(match.matchKey);

  return round !== null
    && round >= 2
    && round === match.roundNo
    && match.matchNo !== null
    && match.courtNo !== null
    && match.scheduledAt !== null
    && match.teamAId === null
    && match.teamBId === null
    && match.scoreA === null
    && match.scoreB === null
    && match.status === 'pending'
    && match.conditional === false;
}

/** The latest Swiss round with assigned rows, excluding exact reserved slots. */
export function latestNonReservedSwissRound(matches: readonly ScoredMatchRecord[]): number {
  return matches.reduce((max, match) => {
    if (isSwissReservation(match)) return max;
    return Math.max(max, swissRoundOf(match.matchKey) ?? 0);
  }, 0);
}

export interface SwissRoundInput {
  tournamentId: string;
  stage: StageRecord;
  /**
   * 整場賽事的階段，不只這一個。
   *
   * 既有佔用要一場一場問「你自己那個階段的單場時間是多久」，而 `matches` 裡有
   * 別的階段、別的組別的比賽——見檔頭。
   */
  stages: readonly StageRecord[];
  /**
   * The tournament's matches. Filtered to this stage's for the pairing, and
   * used whole for the occupancy — 別的階段已經佔走的場地一樣不能重複預約。
   */
  matches: readonly ScoredMatchRecord[];
  /** The stage's entrants. */
  teams: readonly Team[];
  /** Withdrawn entrants still count in the ranking and historical results. */
  withdrawnTeamIds?: ReadonlySet<string>;
  /** 這個階段所屬的組別。它決定用哪幾面場地、哪幾天，以及那幾天的時間。 */
  division: Division;
  /** 賽事層級的比賽日與場地池。第一天就是引擎的時間原點。 */
  resources: EventResources;
}

export interface SwissRoundDraw {
  /** The round that was drawn. */
  round: number;
  rows: TablesInsert<'matches'>[];
  /** Rounds still to come after this one. */
  remaining: number;
}

export type SwissRoundResult =
  | { ok: true; value: SwissRoundDraw }
  | { ok: false; error: string };

/** The persisted shape the Swiss RPC treats as an unfilled reserved slot. */
export function isSwissReservation(match: ScoredMatchRecord): boolean {
  return hasSwissReservationShape(match) && match.endScores === null && match.actualStartedAt == null;
}

type SavedSwissMatch = { id: string; matchKey: string; teamAId: string | null; teamBId: string | null };
export interface SwissRoundSnapshot {
  divisionId: string;
  stageId: string;
  round: number;
  path: 'reserved' | 'insert';
  filledMatches: SavedSwissMatch[];
  byeMatch: { matchKey: string; teamId: string } | null;
  deletedReservationIds: string[];
  pairingInputs: (SavedSwissMatch & Pick<ScoredMatchRecord, 'roundNo' | 'status' | 'scoreA' | 'scoreB'>)[];
}

export interface SwissWithdrawalData {
  snapshots: SwissRoundSnapshot[];
  advancementStageIds: string[];
}

const SWISS_WITHDRAW_MESSAGES = {
  not_latest_round: '只能撤回最新一輪',
  round_started: '已有場次開打或記分',
  advancement_submitted: '已送出晉級',
  not_published: '賽事尚未發布',
  not_swiss: '此階段不是瑞士制',
  not_found: '找不到這個賽制階段，請重新整理。',
  stale_snapshot: '無法還原這一輪的預留場次，請重新整理。',
  stale_revision: '賽程已更新，請重新整理後再撤回。',
  version_exhausted: '賽程版本已達上限，無法撤回。',
  invalid_transaction_state: '賽程已更新，請重新整理後再撤回。',
  read_failed: '無法讀取退賽或抽籤資料，請重新整理',
} as const;

export function swissWithdrawMessage(code: string, matchNo?: number): string {
  if (code === 'reservation_conflict' && matchNo !== undefined) {
    return `第 ${matchNo} 場的原場地、時間或場次編號無法還原。`;
  }
  return Object.hasOwn(SWISS_WITHDRAW_MESSAGES, code)
    ? SWISS_WITHDRAW_MESSAGES[code as keyof typeof SWISS_WITHDRAW_MESSAGES]
    : '無法撤回，請稍後再試。';
}

export function swissWithdrawImpacts(round: number): string[] {
  return [
    `第 ${round} 輪對戰會清空，場地與時間回到抽籤前`,
    '已叫場與尚未送出的通知會取消',
    '已送出的通知不會收回',
  ];
}

export function swissRoundHasStarted(match: ScoredMatchRecord): boolean {
  return match.status !== 'pending' || match.actualStartedAt != null
    || match.scoreA !== null || match.scoreB !== null || match.endScores !== null;
}

function roundFixtures(matches: readonly ScoredMatchRecord[], round: number) {
  return matches.filter((match) => match.roundNo === round || swissRoundOf(match.matchKey) === round);
}

export function swissRoundWithdrawalCode(input: {
  stage: Pick<StageRecord, 'format'>;
  published: boolean;
  round: number;
  matches: readonly ScoredMatchRecord[];
  entrantCount: number;
  advancementSubmitted: boolean;
  snapshot?: SwissRoundSnapshot;
}): keyof typeof SWISS_WITHDRAW_MESSAGES | null {
  const { stage, published, round, matches, entrantCount, advancementSubmitted, snapshot } = input;
  if (stage.format !== 'swiss') return 'not_swiss';
  if (!published) return 'not_published';
  if (round < 2 || round !== latestNonReservedSwissRound(matches)) return 'not_latest_round';

  const rows = roundFixtures(matches, round);
  if (rows.some(swissRoundHasStarted)) return 'round_started';
  if (advancementSubmitted) return 'advancement_submitted';

  const expectedKey = new RegExp(`^swiss:r${round}:m[1-9][0-9]*$`);
  if (rows.some((match) => match.roundNo !== round || !expectedKey.test(match.matchKey) || match.groupNo !== null || match.conditional)) {
    return 'stale_snapshot';
  }
  const games = rows.filter((match) => match.teamAId !== null && match.teamBId !== null && match.teamAId !== match.teamBId
    && match.matchNo !== null && match.courtNo !== null && match.scheduledAt !== null);
  const byes = rows.filter((match) => (match.teamAId === null) !== (match.teamBId === null)
    && match.matchNo === null && match.courtNo === null && match.scheduledAt === null);
  if (games.length === 0 || byes.length > 1 || games.length + byes.length !== rows.length) return 'stale_snapshot';

  if (snapshot === undefined) {
    const keys = new Set(games.map((game) => game.matchKey));
    return games.length === Math.floor(entrantCount / 2)
      && games.every((_, index) => keys.has(`swiss:r${round}:m${index + 1}`)) ? null : 'stale_snapshot';
  }

  const bye = byes[0];
  if ((bye?.matchKey ?? null) !== (snapshot.byeMatch?.matchKey ?? null)
    || (bye?.teamAId ?? bye?.teamBId ?? null) !== (snapshot.byeMatch?.teamId ?? null)) return 'stale_snapshot';
  const saved = new Map(snapshot.filledMatches.map((match) => [match.id, match]));
  const deleted = new Set(snapshot.deletedReservationIds);
  return saved.size === games.length && games.every((game) => sameSwissParticipants(game, saved.get(game.id)))
    && !matches.some((match) => deleted.has(match.id)) ? null : 'stale_snapshot';
}

function sameSwissParticipants(match: SavedSwissMatch, saved: SavedSwissMatch | undefined): boolean {
  return saved !== undefined && match.matchKey === saved.matchKey
    && match.teamAId === saved.teamAId && match.teamBId === saved.teamBId;
}

function swissPairKey(a: string | null, b: string | null): string {
  return JSON.stringify([a, b].sort());
}

function swissPairingKey(pairs: readonly string[]): string {
  return JSON.stringify([...pairs].sort());
}

function legacySwissPairingInputs(stage: StageRecord, round: number, previous: readonly ScoredMatchRecord[], log?: OperationLogData) {
  if (!log?.available) return null;
  const drawIndex = log.rows.findIndex((row) => row.action === 'swiss_draw' && row.division_id === stage.divisionId
    && row.stage_id === stage.id && row.detail.stage_name === stage.name && row.detail.round_no === round);
  if (drawIndex < 0) return null;

  const former = new Map(previous.map((match) => [match.id, match]));
  // Logs are newest first. Only an unbroken reverse chain restores the scores
  // that the draw had seen. Older `correct` rows carry a match ID, not a round.
  for (const row of log.rows.slice(0, drawIndex)) {
    if (row.division_id !== stage.divisionId || row.stage_id !== stage.id || row.match_id == null) continue;
    if (!['correct', 'score', 'undo_score', 'void', 'forfeit'].includes(row.action)) continue;
    const match = former.get(row.match_id);
    if (match === undefined) continue;
    const { score_a, score_b, old_score_a, old_score_b } = row.detail;
    if (row.action !== 'correct' || !isDecided(match) || score_a !== match.scoreA || score_b !== match.scoreB
      || typeof old_score_a !== 'number' || typeof old_score_b !== 'number') return null;
    former.set(match.id, { ...match, scoreA: old_score_a, scoreB: old_score_b });
  }
  return previous.map((match) => former.get(match.id)!);
}

export function swissPairingChanged(input: {
  stage: StageRecord;
  round: number;
  matches: readonly ScoredMatchRecord[];
  teams: readonly Team[];
  withdrawnTeamIds: ReadonlySet<string>;
  snapshot?: SwissRoundSnapshot;
  operationLog?: OperationLogData;
}): boolean {
  const { stage, round, matches, teams, withdrawnTeamIds, snapshot, operationLog } = input;
  const previous = matches.filter((match) => {
    const storedRound = swissRoundOf(match.matchKey);
    return storedRound !== null && storedRound > 0 && storedRound < round;
  });
  if (previous.length === 0 || outstandingSwissMatches(previous).length !== 0 || previous.some(isSwissReservation)) return false;

  let original: readonly ScoredMatchRecord[] | null;
  if (snapshot) {
    const saved = new Map(snapshot.pairingInputs.filter((match) => swissRoundOf(match.matchKey) !== null)
      .map((match) => [match.id, match]));
    if (saved.size !== previous.length) return false;
    const oldMatches: ScoredMatchRecord[] = [];
    for (const match of previous) {
      const old = saved.get(match.id);
      if (!old || !sameSwissParticipants(match, old) || match.roundNo !== old.roundNo) return false;
      oldMatches.push({ ...match, scoreA: old.scoreA, scoreB: old.scoreB, status: old.status });
    }
    original = oldMatches;
  } else {
    original = legacySwissPairingInputs(stage, round, previous, operationLog);
  }
  if (!original || outstandingSwissMatches(original).length !== 0) return false;

  const keyOf = (match: MatchRecord) => match.matchKey;
  const before = toMatchResults(original, keyOf);
  const after = toMatchResults(previous, keyOf);
  if (before.every((match, index) => match.scoreA === after[index]?.scoreA && match.scoreB === after[index]?.scoreB)) return false;

  function replay(results: typeof before) {
    return swissPairingKey(generateSwissNextRound(teams, stage.config, results, withdrawnTeamIds).map(({ a, b }) =>
      swissPairKey(a.kind === 'team' ? a.teamId : null, b.kind === 'team' ? b.teamId : null)));
  }
  try {
    const corrected = replay(after);
    return corrected !== replay(before) && corrected !== swissPairingKey(roundFixtures(matches, round)
      .map((match) => swissPairKey(match.teamAId, match.teamBId)));
  } catch {
    // Incomplete historical evidence or no repeat-free redraw: no prompt.
    return false;
  }
}

/**
 * What is still outstanding in this Swiss stage, as a referee would name it.
 *
 * A bye is not outstanding — nobody plays it, so waiting for its result would be
 * waiting forever. That is `classifyMatch`'s rule, not a second copy of it.
 */
export function outstandingSwissMatches(matches: readonly ScoredMatchRecord[]): ScoredMatchRecord[] {
  return matches.filter((match) => {
    if (isSwissReservation(match)) return false;

    const shape = classifyMatch(match);

    if (shape.kind === 'bye') return false;
    if (shape.kind === 'awaiting') return true;

    return !isDecided(match);
  });
}

/**
 * #67: a Swiss stage is finished — every configured round drawn and played —
 * the same way `record_tie_resolution_v1` (M9) decides it, so the play-off
 * panel appears exactly when a record can be saved:
 *
 * - `roundCount` is an integer 1..32;
 * - the latest round with a team on either side reaches it (reserved slots,
 *   with no team yet, do not count as drawn);
 * - every row but a bye is done. A bye row stays pending: one side only, no
 *   court and no time.
 */
export function swissStageComplete(
  stage: Pick<StageRecord, 'id' | 'format' | 'config'>,
  matches: readonly Pick<MatchRecord, 'stageId' | 'matchKey' | 'teamAId' | 'teamBId' | 'courtNo' | 'scheduledAt' | 'status'>[],
): boolean {
  if (stage.format !== 'swiss') return false;
  const total = stage.config.roundCount;
  if (typeof total !== 'number' || !Number.isInteger(total) || total < 1 || total > 32) return false;

  const stageMatches = matches.filter((match) => match.stageId === stage.id);
  const drawn = stageMatches.reduce((max, match) => {
    if (match.teamAId === null && match.teamBId === null) return max;
    return Math.max(max, swissRoundOf(match.matchKey) ?? 0);
  }, 0);
  if (drawn < total) return false;

  return stageMatches.every((match) => {
    const bye =
      (match.teamAId === null) !== (match.teamBId === null) &&
      match.courtNo === null &&
      match.scheduledAt === null;
    return bye || match.status === 'done';
  });
}

/** Whether all drawn matches are over, excluding unassigned future slots. */
export function swissDrawnMatchesFinished(
  stage: Pick<StageRecord, 'id'>,
  matches: readonly Pick<MatchRecord, 'stageId' | 'teamAId' | 'teamBId' | 'courtNo' | 'scheduledAt' | 'status'>[],
): boolean {
  return matches
    .filter((match) => match.stageId === stage.id && (match.teamAId !== null || match.teamBId !== null))
    .every((match) => {
      const bye =
        (match.teamAId === null) !== (match.teamBId === null) &&
        match.courtNo === null &&
        match.scheduledAt === null;
      return bye || match.status === 'done';
    });
}

export interface SwissNextRoundPrompt {
  divisionId: string;
  stageId: string;
  stageName: string;
  /** The round whose matches are all over. */
  finishedRound: number;
  /** The round the director can draw now. */
  nextRound: number;
}

/**
 * A Swiss stage whose latest round is over while rounds remain (#103 X3).
 *
 * Only the prompt for the scoring desk and standings page, which link to the
 * draw on the stages page; whether the draw really goes through (courts, days,
 * entrants) is still `planSwissNextRound`'s call, made when the button is
 * pressed. Same round count and same "outstanding" rule as that function.
 */
export function swissNextRoundPrompts(
  stages: readonly StageRecord[],
  matches: readonly ScoredMatchRecord[],
): SwissNextRoundPrompt[] {
  return stages.flatMap((stage) => {
    if (stage.format !== 'swiss') return [];

    const stageMatches = matches.filter(
      (match) => match.stageId === stage.id && swissRoundOf(match.matchKey) !== null,
    );
    const played = latestNonReservedSwissRound(stageMatches);
    if (played === 0) return [];

    const reservedRounds = stageMatches
      .filter(isSwissReservation)
      .map((match) => swissRoundOf(match.matchKey))
      .filter((round): round is number => round !== null);
    const total = stage.config.roundCount ?? Math.max(played, ...reservedRounds);
    if (played >= total) return [];

    const playedMatches = stageMatches.filter((match) => !isSwissReservation(match));
    if (outstandingSwissMatches(playedMatches).length > 0) return [];

    return [{ divisionId: stage.divisionId, stageId: stage.id, stageName: stage.name, finishedRound: played, nextRound: played + 1 }];
  });
}

export function planSwissNextRound(input: SwissRoundInput): SwissRoundResult {
  const { stage } = input;

  if (stage.format !== 'swiss') {
    return { ok: false, error: `「${stage.name}」不是瑞士制，沒有下一輪要配對。` };
  }

  // 時間原點是第一個比賽日的午夜——存下來的 `scheduled_at` 換回分鐘數、以及新的
  // 分鐘數換回 timestamp，用的都必須是同一天，否則新一輪會整整差一天而且看起來
  // 完全合理。這和 `generateTournamentSchedule` 取的是同一個值。
  const eventDate = input.resources.days[0]?.date ?? null;

  if (eventDate === null) {
    return {
      ok: false,
      error:
        '這場賽事還沒有設定任何比賽日，無法把新一輪的時間寫進資料庫。' +
        '請先填寫比賽日期與場地。',
    };
  }

  const stageMatches = input.matches.filter(
    (match) => match.stageId === stage.id && swissRoundOf(match.matchKey) !== null,
  );

  if (stageMatches.length === 0) {
    return {
      ok: false,
      error: `「${stage.name}」還沒有產生第 1 輪，請先到「賽制與賽程」產生賽程。`,
    };
  }

  const reservations = stageMatches.filter(isSwissReservation);
  const playedMatches = stageMatches.filter((match) => !isSwissReservation(match));
  const played = latestNonReservedSwissRound(stageMatches);
  const reservedRounds = reservations
    .map((match) => swissRoundOf(match.matchKey))
    .filter((round): round is number => round !== null);
  const total = stage.config.roundCount ?? Math.max(played, ...reservedRounds);
  const reservedRound = reservedRounds.length > 0 ? Math.min(...reservedRounds) : null;
  const nextRound = reservedRound ?? played + 1;

  if (played >= total) {
    return {
      ok: false,
      error: `「${stage.name}」設定為 ${total} 輪，已經全部配對完成。若要再加一輪，請先修改這個階段的輪數。`,
    };
  }

  if (reservedRound !== null && reservedRound !== played + 1) {
    return { ok: false, error: `「${stage.name}」的瑞士制預留輪次不連續，請重新產生賽程。` };
  }

  const outstanding = outstandingSwissMatches(playedMatches);

  if (outstanding.length > 0) {
    const named = outstanding
      .slice(0, 8)
      .map((match) => describeMatchKey(match.matchKey))
      .join('、');
    const more = outstanding.length > 8 ? `，另有 ${outstanding.length - 8} 場` : '';

    return {
      ok: false,
      error:
        `「${stage.name}」還有 ${outstanding.length} 場沒有結束，無法配對第 ${nextRound} 輪：` +
        `${named}${more}。瑞士制要依照目前的積分配對，成績還沒有齊之前配出來的對戰會是錯的。`,
    };
  }

  if (input.teams.length < 2) {
    return { ok: false, error: `「${stage.name}」的參賽隊伍不足 2 隊，無法配對下一輪。` };
  }

  const activeCount = input.teams.filter((team) => !input.withdrawnTeamIds?.has(team.id)).length;
  if (activeCount < 2) {
    return { ok: false, error: `「${stage.name}」扣除退賽後不足 2 隊，無法配對下一輪。` };
  }

  const results = toMatchResults(
    playedMatches.filter((match) => (swissRoundOf(match.matchKey) ?? 0) < nextRound),
    (match) => match.matchKey,
  );
  let generated: GeneratedMatch[];

  try {
    generated = generateSwissNextRound(
      input.teams,
      stage.config,
      results,
      input.withdrawnTeamIds,
    );
  } catch {
    return {
      ok: false,
      error: `「${stage.name}」配不出第 ${nextRound} 輪：剩下還沒對戰過的組合，排不出每一隊都有對手的一輪。`,
    };
  }

  if (generated.length === 0) {
    return { ok: false, error: `「${stage.name}」配不出第 ${nextRound} 輪的對戰。` };
  }

  if (reservedRound !== null) {
    return fillReservedRound(stage, generated, reservations, results, input, total, reservedRound);
  }

  const outcome = scheduleAfterStage(stage, generated, input, eventDate);

  if (outcome.unplaced.length > 0) {
    return {
      ok: false,
      error:
        `「${stage.name}」第 ${nextRound} 輪有 ${outcome.unplaced.length} 場排不進剩下的比賽時間裡，` +
        '所以沒有配對。請增加比賽天數或場地數量，或縮短這個階段的單場時間。',
    };
  }

  const placements = new Map<MatchKey, ScheduledMatch>(
    outcome.placed.map((entry) => [entry.key, entry]),
  );

  return {
    ok: true,
    value: {
      round: nextRound,
      remaining: Math.max(0, total - nextRound),
      rows: assignLegacyMatchNumbers(toMatchRows(generated, {
        tournamentId: input.tournamentId,
        divisionId: input.division.id,
        stageId: stage.id,
        days: input.resources.days,
        dayOffsets: eventDayOffsets(input.resources.days),
        placements,
      }), input.matches),
    },
  };
}

function fillReservedRound(
  stage: StageRecord,
  generated: readonly GeneratedMatch[],
  reservations: readonly ScoredMatchRecord[],
  results: readonly MatchResult[],
  input: SwissRoundInput,
  total: number,
  round: number,
): SwissRoundResult {
  const originalSlotCount = Math.floor(input.teams.length / 2);
  const reservedRows = reservations.filter((match) => swissRoundOf(match.matchKey) === round);
  const reservedByKey = new Map(reservedRows.map((match) => [match.matchKey, match]));
  if (reservedRows.length !== originalSlotCount
    || Array.from({ length: originalSlotCount }, (_, index) => `swiss:r${round}:m${index + 1}`)
      .some((key) => !reservedByKey.has(key))) {
    return { ok: false, error: `「${stage.name}」第 ${round} 輪的預留場次不完整，請重新產生賽程。` };
  }

  const playingMatches = generated.filter((match) => !isWalkover(match));
  const playingKeys = new Set(playingMatches.map(({ key }) => key));
  if (playingMatches.some((match) => !reservedByKey.has(match.key))) {
    return { ok: false, error: `「${stage.name}」第 ${round} 輪的配對與預留場次不相符，請重新產生賽程。` };
  }

  // The RPC requires each playable key to keep its own published slot.
  const slots = reservedRows.filter((slot) => playingKeys.has(slot.matchKey)).sort((a, b) =>
    Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!)
    || a.courtNo! - b.courtNo!
    || a.matchNo! - b.matchNo!,
  );
  // Match the diagram's pre-round groups, using the better record in a crossover.
  const records = new Map<string, { won: number; lost: number }>();
  const empty = { won: 0, lost: 0 };
  const recordOf = (teamId: string) => records.get(teamId) ?? empty;
  const compare = (a: typeof empty, b: typeof empty) => b.won - a.won || a.lost - b.lost;
  const win = (teamId: string) => {
    const record = recordOf(teamId);
    records.set(teamId, { ...record, won: record.won + 1 });
  };
  for (const { teamAId, teamBId, scoreA, scoreB } of results) {
    if (teamBId === BYE_TEAM_ID) {
      win(teamAId);
    } else if (scoreA !== scoreB) {
      const [winner, loser] = scoreA > scoreB ? [teamAId, teamBId] : [teamBId, teamAId];
      win(winner);
      const record = recordOf(loser);
      records.set(loser, { ...record, lost: record.lost + 1 });
    }
  }
  const betterRecord = ({ a, b }: GeneratedMatch) => {
    const left = a.kind === 'team' ? recordOf(a.teamId) : empty;
    const right = b.kind === 'team' ? recordOf(b.teamId) : empty;
    return compare(left, right) <= 0 ? left : right;
  };
  playingMatches.sort((a, b) => compare(betterRecord(a), betterRecord(b)));
  const pairingByKey = new Map(slots.map((slot, index) => [slot.matchKey, playingMatches[index]]));
  const assigned = generated.map((match) => {
    const pairing = pairingByKey.get(match.key);
    return pairing ? { ...match, a: pairing.a, b: pairing.b } : match;
  });
  const rows = toMatchRows(assigned, {
    tournamentId: input.tournamentId,
    divisionId: input.division.id,
    stageId: stage.id,
    days: input.resources.days,
    dayOffsets: eventDayOffsets(input.resources.days),
    placements: new Map(),
  });

  for (const row of rows) {
    const reserved = reservedByKey.get(row.match_key);
    if (reserved === undefined || !playingKeys.has(row.match_key)) {
      row.match_no = null;
      continue;
    }

    row.match_no = reserved.matchNo;
    row.court_no = reserved.courtNo;
    row.scheduled_at = reserved.scheduledAt;
    row.exact_time = reserved.exactTime;
  }

  return {
    ok: true,
    value: {
      round,
      remaining: Math.max(0, total - round),
      rows,
    },
  };
}

function assignLegacyMatchNumbers(
  rows: TablesInsert<'matches'>[],
  existing: readonly MatchRecord[],
): TablesInsert<'matches'>[] {
  const usedNumbers = existing.flatMap((match) => match.matchNo === null ? [] : [match.matchNo]);
  let nextNumber = Math.max(0, ...usedNumbers) + 1;
  const placed = rows
    .filter((row) => row.court_no !== null && row.scheduled_at !== null)
    .sort((a, b) => {
      const timeDifference = Date.parse(a.scheduled_at ?? '') - Date.parse(b.scheduled_at ?? '');
      if (timeDifference !== 0) return timeDifference;
      if (a.court_no !== b.court_no) return (a.court_no ?? 0) - (b.court_no ?? 0);
      return a.match_key < b.match_key ? -1 : a.match_key > b.match_key ? 1 : 0;
    });

  for (const row of placed) {
    row.match_no = nextNumber;
    nextNumber += 1;
  }
  for (const row of rows) {
    if (row.court_no === null && row.scheduled_at === null) row.match_no = null;
  }

  return rows;
}

/**
 * Court and time for the new round, fitted around what is already booked.
 *
 * The occupancy handed over is *every* placed match of the tournament, not just
 * this stage's — 賽事層級的場地池意味著別的階段、別的組別佔掉的場地同樣不能用，
 * 而 `input.matches` 拿到的本來就是整場賽事的比賽。場地佔的是 occupancy（含換場
 * 緩衝），隊伍佔的是實際比賽時間，兩者不同，因為緩衝是給場地整理用的，不是隊伍
 * 的休息時間。
 *
 * 每一場佔多久由**它自己那個階段**決定，不是正在抽的這個階段——見檔頭。認不出階
 * 段的那一場退回用這個階段的時間：那只可能發生在 `stages` 和 `matches` 不同步的
 * 時候，而少記一點時間也比完全不記好。
 *
 * 只有已經有場地和時間的比賽算數：輪空沒有場地也沒有時間，它不佔用任何東西。
 *
 * 排出來的只有這一個組別：新一輪屬於抽籤的那個階段，而階段屬於組別。它用的是這
 * 個組別自己的場地、日子與時間，別的組別的既有比賽則是以佔用的形式擋在那裡。
 *
 * A round drawn late enough in the day may not fit before close of play, which
 * is why the outcome is returned whole rather than as a map of what happened to
 * work. Writing a round with some matches timed and some not would put rows
 * into `matches` that read as walkovers, and a Swiss round cannot be un-drawn.
 */
function scheduleAfterStage(
  stage: StageRecord,
  generated: readonly GeneratedMatch[],
  input: SwissRoundInput,
  eventDate: string,
): ScheduleOutcome {
  const stagesById = new Map(input.stages.map((entry) => [entry.id, entry]));
  const spanOf = (stageId: string): { occupancy: number; play: number } => {
    const time = (stagesById.get(stageId) ?? stage).config.time;
    const occupancy = occupancyMinutes(time);

    return { occupancy, play: Math.max(0, occupancy - time.bufferMinutes) };
  };

  const placed = placedMatches(input.matches, eventDate);

  const existing: ExistingOccupancy = {
    courts: placed.map((entry) => ({
      court: entry.court,
      start: entry.minute,
      end: entry.minute + spanOf(entry.match.stageId).occupancy,
    })),
    teams: placed.flatMap((entry) =>
      [entry.match.teamAId, entry.match.teamBId]
        .filter((id): id is string => id !== null)
        .map((teamId) => ({
          teamId,
          start: entry.minute,
          end: entry.minute + spanOf(entry.match.stageId).occupancy,
          playEnd: entry.minute + spanOf(entry.match.stageId).play,
        })),
    ),
  };

  const options = toScheduleOptions(input.resources, null);
  const stages = [{ stageOrder: stage.stageOrder, config: stage.config, matches: [...generated] }];

  return scheduleMatches(
    [toDivisionSchedule(input.resources, input.division, stages)],
    options,
    existing,
  );
}
