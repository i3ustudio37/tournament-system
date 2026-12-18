/**
 * 組別、比賽日與場地 — 每一次碰到資料庫的讀與寫。
 *
 * Server modules only。`server-only` 讓誤從 client 匯入變成 build error 而不是
 * runtime error，理由和 `src/lib/stages/repository.ts` 一樣：另一條路是瀏覽器
 * 直接寫 `divisions`，而那正是上面那層 Server Action 存在的意義。
 *
 * 擁有權在這一層和 RLS 各檢查一次。`0003_divisions.sql` 的 policy 已經把每一列
 * 綁到擁有這場賽事的人身上，`owns()` 再問一次同樣的問題。重複就是重點——RLS 離
 * 被放寬只有一次編輯的距離，而那一天這些函式仍然會拒絕。
 */

import 'server-only';

import { createClient, type DatabaseClient } from '@/lib/supabase/server';
import type { Tables, TablesInsert } from '@/lib/supabase/database.types';
import { LIMITS } from '@/lib/stages/config';
import type { CourtSharing } from '@/lib/engine/types';
import { courtSharingFromRow } from '@/lib/tournaments/court-sharing';
import { publicationErrorFromDatabase, TOURNAMENT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';

import {
  DEFAULT_DIVISION_NAME,
  type Court,
  type Division,
  type EventDay,
  type EventSchedule,
} from './types';
import {
  batchCourtName,
  divisionDayWindowsError,
  parseResourceId,
  type DivisionRulesDetails,
  validateCourtName,
  DUPLICATE_EVENT_DAY_ERROR,
  EVENT_DAY_COUNT_ERROR,
  EVENT_DAY_NEIGHBOR_ERROR,
  EVENT_DAY_ORDER_ERROR,
  type EventDayInput,
} from './validate';

/** `as const`：postgrest-js 由字面值推出資料列形狀，放寬成 `string` 會失去型別。 */
const DAY_COLUMNS = 'id, day_date, day_order, start_minute, end_minute, breaks' as const;

const COURT_COLUMNS = 'id, court_no, name' as const;

/**
 * 組別連同它的場地與比賽日，一次來回。
 *
 * 內嵌讀取（embedded resource）走的是外鍵，所以 `division_courts` 與
 * `division_days` 的 RLS 仍然各自套用——讀不到的列就不會出現在結果裡。
 */
const DIVISION_COLUMNS =
  'id, division_order, name, team_cap, play_format, play_format_custom, target_distance_min, target_distance_max, division_courts(court_no), division_days(event_day_id, start_minute, end_minute, window_no)' as const;

const GENERIC_WRITE_ERROR = '無法儲存，請稍後再試。';

/** Postgres `unique_violation`，PostgREST 原樣轉出來的錯誤碼。 */
const UNIQUE_VIOLATION = '23505';

const RESOURCE_CONFLICT_ERROR = '資料剛被其他分頁更新，請重新整理後再試。';
const DIVISION_CONFLICT_ERROR = '組別名稱或順序剛被其他分頁使用，請重新整理後再試。';

function databaseWriteError(error: { code?: string; message?: string }, fallback = GENERIC_WRITE_ERROR): string {
  return publicationErrorFromDatabase(error) ?? fallback;
}

export type WriteResult = { ok: true } | { ok: false; error: string };

export type DivisionDayWindowInput = {
  eventDayId: string;
  startMinute: number | null;
  endMinute: number | null;
};

export type DivisionResourcePayload = {
  courtIds: string[];
  dayWindows: {
    event_day_id: string;
    start_minute: number | null;
    end_minute: number | null;
  }[];
};

export type AtomicDivisionResourceResult =
  | {
      ok: true;
      revision: number;
      courtCount: number;
      dayCount: number;
      clearedMatchCount: number;
    }
  | { ok: false; error: string; conflict?: true; locked?: true; outcomeUnknown?: true };

/** Pure camelCase-to-RPC boundary used by the atomic resource wrapper. */
export function buildDivisionResourcePayload(
  courtIds: readonly string[],
  dayWindows: readonly DivisionDayWindowInput[],
): DivisionResourcePayload {
  return {
    courtIds: [...courtIds],
    dayWindows: dayWindows.map((window) => ({
      event_day_id: window.eventDayId,
      start_minute: window.startMinute,
      end_minute: window.endMinute,
    })),
  };
}

function isRpcRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactRpcKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

export function readDivisionResourceResponse(raw: unknown): AtomicDivisionResourceResult {
  if (!isRpcRecord(raw) || typeof raw.ok !== 'boolean') {
    return { ok: false, error: GENERIC_WRITE_ERROR, outcomeUnknown: true };
  }

  if (raw.ok) {
    if (
      !hasExactRpcKeys(raw, [
        'ok',
        'revision',
        'court_count',
        'day_count',
        'cleared_match_count',
      ]) ||
      typeof raw.revision !== 'number' ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision < 0 ||
      typeof raw.court_count !== 'number' ||
      !Number.isSafeInteger(raw.court_count) ||
      raw.court_count < 0 ||
      typeof raw.day_count !== 'number' ||
      !Number.isSafeInteger(raw.day_count) ||
      raw.day_count < 0 ||
      typeof raw.cleared_match_count !== 'number' ||
      !Number.isSafeInteger(raw.cleared_match_count) ||
      raw.cleared_match_count < 0
    ) {
      return { ok: false, error: GENERIC_WRITE_ERROR, outcomeUnknown: true };
    }

    return {
      ok: true,
      revision: raw.revision,
      courtCount: raw.court_count,
      dayCount: raw.day_count,
      clearedMatchCount: raw.cleared_match_count,
    };
  }

  if (!hasExactRpcKeys(raw, ['ok', 'code']) || typeof raw.code !== 'string') {
    return { ok: false, error: GENERIC_WRITE_ERROR, outcomeUnknown: true };
  }

  switch (raw.code) {
    case 'not_owner':
    case 'invalid_payload':
      return { ok: false, error: GENERIC_WRITE_ERROR };
    case 'tournament_published':
      return { ok: false, error: TOURNAMENT_PUBLISHED_ERROR, locked: true };
    case 'stale_revision':
      return { ok: false, error: RESOURCE_CONFLICT_ERROR, conflict: true };
    case 'playing_matches':
      return { ok: false, error: '目前有比賽正在進行，無法修改組別資源。', locked: true };
    case 'scored_schedule_exists':
      return { ok: false, error: '賽程已有比分或已完成的比賽，無法修改組別資源。', locked: true };
    default:
      return { ok: false, error: GENERIC_WRITE_ERROR, outcomeUnknown: true };
  }
}

/** Atomic replacement entry point for the next resource-action slice. */
export async function replaceDivisionResourcesAtomically(
  tournamentId: string,
  divisionId: string,
  expectedRevision: number,
  courtIds: readonly string[],
  dayWindows: readonly DivisionDayWindowInput[],
): Promise<AtomicDivisionResourceResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  // 一天多段的規則與 RPC 相同；先在這裡擋下，才能給中文訊息（RPC 只回
  // `invalid_payload`）。範圍（落在場館時間內）需要場館當天時間，由呼叫端的
  // `validateDivisionResourceSelection` 與 RPC 檢查。
  const windowError = divisionDayWindowsError(dayWindows);
  if (windowError !== null) return { ok: false, error: windowError };

  const payload = buildDivisionResourcePayload(courtIds, dayWindows);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('replace_division_resources', {
    p_tournament_id: tournamentId,
    p_division_id: divisionId,
    p_expected_revision: expectedRevision,
    p_court_ids: payload.courtIds,
    p_day_windows: payload.dayWindows,
  });

  if (error) {
    console.error('[divisions] atomic resource write failed:', error.code, error.message);
    const publicationError = publicationErrorFromDatabase(error);
    return publicationError
      ? { ok: false, error: publicationError, locked: true }
      : { ok: false, error: GENERIC_WRITE_ERROR, outcomeUnknown: true };
  }

  return readDivisionResourceResponse(data);
}

export type EventDayBreakWire = {
  start_minute: number;
  duration_minutes: number;
  label: string;
};

export type AtomicMutationResult =
  | { ok: true; revision: number; clearedMatchCount: number }
  | { ok: false; error: string; conflict?: true };

export type AtomicDeleteEventDayResult =
  | { ok: true; revision: number; clearedMatchCount: number; deletedDayOrder: number }
  | { ok: false; error: string; conflict?: true };

export type AtomicDeleteCourtResult =
  | { ok: true; revision: number; clearedMatchCount: number; deletedCourtNo: number }
  | { ok: false; error: string };

export type AtomicReorderDivisionResult =
  | { ok: true; revision: number; clearedMatchCount: number; newOrder: number }
  | { ok: false; error: string };

export type AtomicDeleteDivisionResult =
  | {
      ok: true;
      revision: number;
      deletedOrder: number;
      deletedTeamCount: number;
      deletedStageCount: number;
      deletedMatchCount: number;
    }
  | { ok: false; error: string };

export function buildEventDayBreakPayload(breaks: readonly EventDay['breaks'][number][]): EventDayBreakWire[] {
  return breaks.map((entry) => ({
    start_minute: entry.startMinute,
    duration_minutes: entry.durationMinutes,
    label: entry.label ?? '休息',
  }));
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readAtomicError(
  raw: Record<string, unknown>,
  messages: Readonly<Record<string, string>>,
): { ok: false; error: string } {
  if (!hasExactRpcKeys(raw, ['ok', 'code']) || typeof raw.code !== 'string') {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }
  return { ok: false, error: messages[raw.code] ?? GENERIC_WRITE_ERROR };
}

const COMMON_ATOMIC_MESSAGES = {
  not_owner: GENERIC_WRITE_ERROR,
  invalid_payload: GENERIC_WRITE_ERROR,
  stale_revision: RESOURCE_CONFLICT_ERROR,
  tournament_published: TOURNAMENT_PUBLISHED_ERROR,
  playing_matches: '無法修改賽事資源，因為目前有比賽正在進行。',
  scored_schedule_exists: '無法修改賽事資源，因為賽程已有比分或已完成的比賽。',
} as const;

const EVENT_DAY_ATOMIC_MESSAGES = {
  ...COMMON_ATOMIC_MESSAGES,
  day_order_mismatch: EVENT_DAY_ORDER_ERROR,
  duplicate_day_date: DUPLICATE_EVENT_DAY_ERROR,
  day_date_out_of_order: EVENT_DAY_NEIGHBOR_ERROR,
  too_many_days: EVENT_DAY_COUNT_ERROR,
  division_window_conflict: '組別的比賽時段超出新的場館時間，請先調整組別時段。',
  event_started: '無法修改比賽日，因為已有階段結果。',
} as const;

function readEventDayError(raw: Record<string, unknown>): { ok: false; error: string; conflict?: true } {
  if (raw.code === 'stale_revision' && hasExactRpcKeys(raw, ['ok', 'code'])) {
    return { ok: false, error: RESOURCE_CONFLICT_ERROR, conflict: true };
  }
  return readAtomicError(raw, EVENT_DAY_ATOMIC_MESSAGES);
}

export function readEventDayEditResponse(raw: unknown): AtomicMutationResult {
  if (!isRpcRecord(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: GENERIC_WRITE_ERROR };
  if (!raw.ok) return readEventDayError(raw);
  if (!hasExactRpcKeys(raw, ['ok', 'revision', 'cleared_match_count'])
    || !isNonNegativeInteger(raw.revision) || !isNonNegativeInteger(raw.cleared_match_count)) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }
  return { ok: true, revision: raw.revision, clearedMatchCount: raw.cleared_match_count };
}

export function readDeleteEventDayResponse(raw: unknown): AtomicDeleteEventDayResult {
  if (!isRpcRecord(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: GENERIC_WRITE_ERROR };
  if (!raw.ok) return readEventDayError(raw);
  if (!hasExactRpcKeys(raw, ['ok', 'revision', 'cleared_match_count', 'deleted_day_order'])
    || !isNonNegativeInteger(raw.revision) || !isNonNegativeInteger(raw.cleared_match_count)
    || !isPositiveInteger(raw.deleted_day_order)) return { ok: false, error: GENERIC_WRITE_ERROR };
  return { ok: true, revision: raw.revision, clearedMatchCount: raw.cleared_match_count, deletedDayOrder: raw.deleted_day_order };
}

export function readDeleteCourtResponse(raw: unknown): AtomicDeleteCourtResult {
  if (!isRpcRecord(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: GENERIC_WRITE_ERROR };
  if (!raw.ok) return readAtomicError(raw, COMMON_ATOMIC_MESSAGES);
  if (!hasExactRpcKeys(raw, ['ok', 'revision', 'cleared_match_count', 'deleted_court_no'])
    || !isNonNegativeInteger(raw.revision) || !isNonNegativeInteger(raw.cleared_match_count)
    || !isPositiveInteger(raw.deleted_court_no)) return { ok: false, error: GENERIC_WRITE_ERROR };
  return { ok: true, revision: raw.revision, clearedMatchCount: raw.cleared_match_count, deletedCourtNo: raw.deleted_court_no };
}

export function readReorderDivisionResponse(raw: unknown): AtomicReorderDivisionResult {
  if (!isRpcRecord(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: GENERIC_WRITE_ERROR };
  if (!raw.ok) return readAtomicError(raw, { ...COMMON_ATOMIC_MESSAGES, order_boundary: '組別已在這個方向的最外側。' });
  if (!hasExactRpcKeys(raw, ['ok', 'revision', 'cleared_match_count', 'new_order'])
    || !isNonNegativeInteger(raw.revision) || !isNonNegativeInteger(raw.cleared_match_count)
    || !isPositiveInteger(raw.new_order)) return { ok: false, error: GENERIC_WRITE_ERROR };
  return { ok: true, revision: raw.revision, clearedMatchCount: raw.cleared_match_count, newOrder: raw.new_order };
}

export function readDeleteDivisionResponse(raw: unknown): AtomicDeleteDivisionResult {
  if (!isRpcRecord(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: GENERIC_WRITE_ERROR };
  if (!raw.ok) return readAtomicError(raw, {
    not_owner: GENERIC_WRITE_ERROR,
    invalid_payload: GENERIC_WRITE_ERROR,
    stale_revision: RESOURCE_CONFLICT_ERROR,
    playing_matches: '這個組別目前有比賽正在進行，無法刪除。',
    scored_schedule_exists: '這個組別已有比分或已完成的比賽，無法刪除。',
    confirmation_mismatch: '確認名稱與目前的組別名稱不一致。',
  });
  if (!hasExactRpcKeys(raw, ['ok', 'revision', 'deleted_order', 'deleted_team_count', 'deleted_stage_count', 'deleted_match_count'])
    || !isNonNegativeInteger(raw.revision) || !isPositiveInteger(raw.deleted_order)
    || !isNonNegativeInteger(raw.deleted_team_count) || !isNonNegativeInteger(raw.deleted_stage_count)
    || !isNonNegativeInteger(raw.deleted_match_count)) return { ok: false, error: GENERIC_WRITE_ERROR };
  return {
    ok: true,
    revision: raw.revision,
    deletedOrder: raw.deleted_order,
    deletedTeamCount: raw.deleted_team_count,
    deletedStageCount: raw.deleted_stage_count,
    deletedMatchCount: raw.deleted_match_count,
  };
}

function validExpectedRevision(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export async function editEventDayAtomically(
  tournamentId: string,
  eventDayId: string,
  expectedRevision: number,
  input: Pick<EventDay, 'date' | 'startMinute' | 'endMinute' | 'breaks'>,
): Promise<AtomicMutationResult> {
  if (!validExpectedRevision(expectedRevision)) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('edit_event_day_v2', {
    p_tournament_id: tournamentId,
    p_event_day_id: eventDayId,
    p_expected_revision: expectedRevision,
    p_day_date: input.date,
    p_start_minute: input.startMinute,
    p_end_minute: input.endMinute,
    p_breaks: buildEventDayBreakPayload(input.breaks),
  });
  if (error) {
    console.error('[divisions] atomic day edit failed:', error.code, error.message);
    return { ok: false, error: databaseWriteError(error) };
  }
  return readEventDayEditResponse(data);
}

export async function deleteEventDayAtomically(
  tournamentId: string, eventDayId: string, expectedRevision: number,
): Promise<AtomicDeleteEventDayResult> {
  if (!validExpectedRevision(expectedRevision)) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('delete_event_day_v1', {
    p_tournament_id: tournamentId, p_event_day_id: eventDayId, p_expected_revision: expectedRevision,
  });
  if (error) {
    console.error('[divisions] atomic day delete failed:', error.code, error.message);
    return { ok: false, error: databaseWriteError(error) };
  }
  return readDeleteEventDayResponse(data);
}

export async function deleteCourtAtomically(
  tournamentId: string, courtId: string, expectedRevision: number,
): Promise<AtomicDeleteCourtResult> {
  if (!validExpectedRevision(expectedRevision)) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('delete_court', {
    p_tournament_id: tournamentId, p_court_id: courtId, p_expected_revision: expectedRevision,
  });
  if (error) {
    console.error('[divisions] atomic court delete failed:', error.code, error.message);
    return { ok: false, error: databaseWriteError(error) };
  }
  return readDeleteCourtResponse(data);
}

export async function reorderDivisionAtomically(
  tournamentId: string, divisionId: string, expectedRevision: number, direction: 'up' | 'down',
): Promise<AtomicReorderDivisionResult> {
  if (!validExpectedRevision(expectedRevision)) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('reorder_division', {
    p_tournament_id: tournamentId, p_division_id: divisionId,
    p_expected_revision: expectedRevision, p_direction: direction,
  });
  if (error) {
    console.error('[divisions] atomic division reorder failed:', error.code, error.message);
    return { ok: false, error: databaseWriteError(error) };
  }
  return readReorderDivisionResponse(data);
}

export async function deleteDivisionAtomically(
  tournamentId: string, divisionId: string, expectedRevision: number, confirmationName: string,
): Promise<AtomicDeleteDivisionResult> {
  if (!validExpectedRevision(expectedRevision)) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('delete_division', {
    p_tournament_id: tournamentId, p_division_id: divisionId,
    p_expected_revision: expectedRevision, p_confirmation_name: confirmationName,
  });
  if (error) {
    console.error('[divisions] atomic division delete failed:', error.code, error.message);
    return { ok: false, error: databaseWriteError(error) };
  }
  return readDeleteDivisionResponse(data);
}

export type AtomicCopyDivisionResult =
  | { ok: true; revision: number; divisionId: string; divisionOrder: number; name: string }
  | { ok: false; error: string };

const COPY_DIVISION_NAME_EXHAUSTED_ERROR = '複本名稱已用完，請先修改幾個複本的名稱後再試。';

/**
 * `copy_division_v1` 的回應。成功時鍵必須剛好是這五個；多一個、少一個或型別
 * 不對都當作失敗，不把資料庫回來的任何字串直接顯示。
 */
export function readCopyDivisionResponse(raw: unknown): AtomicCopyDivisionResult {
  if (!isRpcRecord(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: GENERIC_WRITE_ERROR };
  if (!raw.ok) {
    return readAtomicError(raw, {
      ...COMMON_ATOMIC_MESSAGES,
      name_exhausted: COPY_DIVISION_NAME_EXHAUSTED_ERROR,
      division_conflict: DIVISION_CONFLICT_ERROR,
    });
  }
  if (!hasExactRpcKeys(raw, ['ok', 'revision', 'division_id', 'division_order', 'name'])
    || !isNonNegativeInteger(raw.revision)
    || typeof raw.division_id !== 'string' || parseResourceId(raw.division_id) === null
    || !isPositiveInteger(raw.division_order)
    || typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }
  return {
    ok: true,
    revision: raw.revision,
    divisionId: raw.division_id,
    divisionOrder: raw.division_order,
    name: raw.name,
  };
}

/**
 * `copy_division_v1` 還沒有進 `database.types.ts`（那個檔不在本片範圍），所以用
 * 結構型別描述這一支 RPC；參數名稱與型別照 migration。
 */
interface CopyDivisionRpcClient {
  rpc(
    fn: 'copy_division_v1',
    args: { p_tournament_id: string; p_source_division_id: string; p_expected_revision: number },
  ): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
}

/**
 * 在同一個交易裡複製一個組別（比賽日與時段、場地、規程資訊）。名稱與順位都由資料
 * 庫產生，這裡不接受也不傳。
 */
export async function copyDivisionAtomically(
  tournamentId: string,
  sourceDivisionId: string,
  expectedRevision: number,
): Promise<AtomicCopyDivisionResult> {
  if (!validExpectedRevision(expectedRevision)) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = (await createClient()) as unknown as CopyDivisionRpcClient;
  const { data, error } = await supabase.rpc('copy_division_v1', {
    p_tournament_id: tournamentId,
    p_source_division_id: sourceDivisionId,
    p_expected_revision: expectedRevision,
  });
  if (error) {
    console.error('[divisions] atomic division copy failed:', error.code, error.message);
    return {
      ok: false,
      error: databaseWriteError(error, error.code === UNIQUE_VIOLATION ? DIVISION_CONFLICT_ERROR : GENERIC_WRITE_ERROR),
    };
  }
  return readCopyDivisionResponse(data);
}

async function owns(tournamentId: string, ownerId: string): Promise<boolean> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('tournaments')
    .select('id')
    .eq('id', tournamentId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) {
    console.error('[divisions] ownership check failed:', error.code, error.message);
    return false;
  }

  return data !== null;
}

/**
 * `event_days.breaks` 讀回引擎的 `Break[]`。
 *
 * 這一欄是 `jsonb`，資料庫只保證它是陣列（見遷移檔的 CHECK），所以形狀是這裡
 * 驗的。讀不出來的一筆直接丟掉而不是補預設值：一段時間不明的休息，比沒有休息
 * 更危險——它會把比賽排到一個沒有人在場的時段。
 */
function readBreaks(raw: unknown): EventDay['breaks'] {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];

    const record = entry as Record<string, unknown>;
    const startMinute = record.startMinute;
    const durationMinutes = record.durationMinutes;

    if (typeof startMinute !== 'number' || !Number.isSafeInteger(startMinute) || startMinute < 0) {
      return [];
    }

    if (
      typeof durationMinutes !== 'number' ||
      !Number.isSafeInteger(durationMinutes) ||
      durationMinutes <= 0
    ) {
      return [];
    }

    return [
      {
        startMinute,
        durationMinutes,
        label: typeof record.label === 'string' ? record.label : '休息',
      },
    ];
  });
}

/**
 * 賽事的比賽日，依 `day_order` 排列。
 *
 * 出錯就丟例外而不是回傳空陣列：空陣列是一個真實的狀態（賽事還沒排定日期），
 * 有它自己的說明文字，在查詢失敗之後拿它去畫面上，等於告訴主辦方比賽日不見了。
 */
export async function listEventDays(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<EventDay[]> {
  const supabase = client ?? (await createClient());

  const { data, error } = await supabase
    .from('event_days')
    .select(DAY_COLUMNS)
    .eq('tournament_id', tournamentId)
    .order('day_order', { ascending: true });

  if (error) {
    console.error('[divisions] day list failed:', error.code, error.message);
    throw new Error('無法載入比賽日。');
  }

  return (data ?? []).map(eventDayFromRow);
}

/** One `event_days` row as selected by `DAY_COLUMNS` — also one `get_public_board_v1` element. */
export type EventDayRow = Pick<
  Tables<'event_days'>,
  'id' | 'day_date' | 'day_order' | 'start_minute' | 'end_minute' | 'breaks'
>;

export function eventDayFromRow(row: EventDayRow): EventDay {
  return {
    id: row.id,
    date: row.day_date,
    dayOrder: row.day_order,
    startMinute: row.start_minute,
    endMinute: row.end_minute,
    breaks: readBreaks(row.breaks),
  };
}

/** 賽事的場地池，依號碼排列。 */
export async function listCourts(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<Court[]> {
  const supabase = client ?? (await createClient());

  const { data, error } = await supabase
    .from('courts')
    .select(COURT_COLUMNS)
    .eq('tournament_id', tournamentId)
    .order('court_no', { ascending: true });

  if (error) {
    console.error('[divisions] court list failed:', error.code, error.message);
    throw new Error('無法載入場地。');
  }

  return (data ?? []).map(courtFromRow);
}

/** One `courts` row as selected by `COURT_COLUMNS` — also one `get_public_board_v1` element. */
export type CourtRow = Pick<Tables<'courts'>, 'id' | 'court_no' | 'name'>;

export function courtFromRow(row: CourtRow): Court {
  return {
    id: row.id,
    courtNo: row.court_no,
    name: row.name,
  };
}

export async function insertEventDay(
  tournamentId: string,
  expectedRevision: number,
  input: EventDayInput & { date: string },
): Promise<{ ok: true; revision: number } | { ok: false; error: string; conflict?: true }> {
  if (!validExpectedRevision(expectedRevision)) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('insert_event_day_v1', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
    p_day_date: input.date,
    p_start_minute: input.startMinute,
    p_end_minute: input.endMinute,
    p_breaks: buildEventDayBreakPayload(input.breaks),
  });
  if (error) {
    console.error('[divisions] atomic day insert failed:', error.code, error.message);
    return { ok: false, error: databaseWriteError(error) };
  }
  if (!isRpcRecord(data) || typeof data.ok !== 'boolean') return { ok: false, error: GENERIC_WRITE_ERROR };
  if (!data.ok) return readEventDayError(data);
  if (!hasExactRpcKeys(data, ['ok', 'revision']) || !isNonNegativeInteger(data.revision)) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }
  return { ok: true, revision: data.revision };
}

/** Add the next numbered court to the owner-scoped pool. */
export async function insertCourt(
  tournamentId: string,
  ownerId: string,
  name: string | null,
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  let courts: Court[];

  try {
    courts = await listCourts(tournamentId);
  } catch {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const nextCourtNo = courts.reduce((max, court) => Math.max(max, court.courtNo), 0) + 1;

  if (nextCourtNo > LIMITS.courts.max) {
    return {
      ok: false,
      error: `場地數量不得超過 ${LIMITS.courts.max} 面。`,
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('courts')
    .insert({ tournament_id: tournamentId, court_no: nextCourtNo, name })
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[divisions] court insert failed:', error.code, error.message);

    return {
      ok: false,
      error: databaseWriteError(error, error.code === UNIQUE_VIOLATION ? RESOURCE_CONFLICT_ERROR : GENERIC_WRITE_ERROR),
    };
  }

  if (data === null) return { ok: false, error: GENERIC_WRITE_ERROR };

  return { ok: true };
}

/** Insert a consecutive court batch in one statement so a number race rolls back all rows. */
export async function insertCourts(
  tournamentId: string,
  ownerId: string,
  count: number,
  namePrefix: string | null,
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  if (!Number.isSafeInteger(count) || count < LIMITS.courts.min || count > LIMITS.courts.max) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  let courts: Court[];
  try {
    courts = await listCourts(tournamentId);
  } catch {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const nextCourtNo = courts.reduce((max, court) => Math.max(max, court.courtNo), 0) + 1;
  if (courts.length + count > LIMITS.courts.max || nextCourtNo + count - 1 > LIMITS.courts.max) {
    return { ok: false, error: `場地數量不得超過 ${LIMITS.courts.max} 面。` };
  }

  const rows: TablesInsert<'courts'>[] = [];
  for (let index = 0; index < count; index += 1) {
    const courtNo = nextCourtNo + index;
    // One court keeps a typed name as-is; otherwise the number tells courts apart.
    const name = count === 1 && namePrefix !== null
      ? validateCourtName(namePrefix)
      : batchCourtName(namePrefix, courtNo);
    if (!name.ok) return name;
    rows.push({ tournament_id: tournamentId, court_no: courtNo, name: name.value });
  }

  const supabase = await createClient();
  const { error } = await supabase.from('courts').insert(rows);
  if (error) {
    console.error('[divisions] court batch insert failed:', error.code, error.message);
    return {
      ok: false,
      error: databaseWriteError(error, error.code === UNIQUE_VIOLATION ? RESOURCE_CONFLICT_ERROR : GENERIC_WRITE_ERROR),
    };
  }

  return { ok: true };
}

/** Rename one court without changing its number or tournament. */
export async function updateCourtName(
  tournamentId: string,
  ownerId: string,
  courtId: string,
  name: string | null,
  expectedName?: string | null,
): Promise<{ ok: true } | { ok: false; error: string; conflict?: true }> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  let query = supabase
    .from('courts')
    .update({ name })
    .eq('id', courtId)
    .eq('tournament_id', tournamentId);
  if (expectedName !== undefined) {
    query = expectedName === null ? query.is('name', null) : query.eq('name', expectedName);
  }
  const { data, error } = await query.select('id').maybeSingle();

  if (error) {
    console.error('[divisions] court update failed:', error.code, error.message);
    return { ok: false, error: databaseWriteError(error) };
  }

  if (data === null) {
    return expectedName === undefined
      ? { ok: false, error: GENERIC_WRITE_ERROR }
      : { ok: false, error: RESOURCE_CONFLICT_ERROR, conflict: true };
  }

  return { ok: true };
}

/**
 * 賽事的組別，依 `division_order` 排列。
 *
 * `days` 由呼叫端傳進來而不是在這裡再讀一次，理由和
 * `src/lib/teams/repository.ts` 的 `appendTeams` 一樣：呼叫端已經讀過了，讀第
 * 二次只會開出一個兩個答案不一致的窗口。而且 `dayIndexes` 是**對著這一份順序**
 * 的索引，用另一份清單算出來的索引沒有意義。
 */
export async function listDivisions(
  tournamentId: string,
  days: readonly EventDay[],
  client?: DatabaseClient,
): Promise<Division[]> {
  const supabase = client ?? (await createClient());

  const { data, error } = await supabase
    .from('divisions')
    .select(DIVISION_COLUMNS)
    .eq('tournament_id', tournamentId)
    .order('division_order', { ascending: true });

  if (error) {
    console.error('[divisions] list failed:', error.code, error.message);
    throw new Error('無法載入組別。');
  }

  const indexByDayId = new Map(days.map((day, index) => [day.id, index]));

  return (data ?? []).map((row) => divisionFromRow(row, indexByDayId));
}

/** `listDivisions` 讀到的一列（`DIVISION_COLUMNS` 的形狀）。 */
export interface DivisionRow {
  id: string;
  division_order: number;
  name: string;
  team_cap: number | null;
  play_format: string | null;
  play_format_custom: string | null;
  target_distance_min: number | null;
  target_distance_max: number | null;
  division_courts: { court_no: number }[];
  division_days: {
    event_day_id: string;
    start_minute: number | null;
    end_minute: number | null;
    window_no: number;
  }[];
}

/**
 * 規程資訊欄位。資料庫的 CHECK 已經保證形狀；認不得的比賽型式（不該發生）當作沒填，
 * 連同自訂文字一起，免得畫面拿到半套資料。
 */
function divisionDetailsFromRow(row: DivisionRow): DivisionRulesDetails {
  const playFormat =
    row.play_format === 'doubles' || row.play_format === 'triples' || row.play_format === 'custom'
      ? row.play_format
      : null;

  return {
    teamCap: row.team_cap,
    playFormat,
    playFormatCustom: playFormat === 'custom' ? row.play_format_custom : null,
    targetDistanceMin: row.target_distance_min,
    targetDistanceMax: row.target_distance_max,
  };
}

/**
 * 一列組別轉成 `Division`。一天可以有多列（多段時段）：
 *  - `dayIndexes` 去重後由小到大——一天兩段仍然只是一個比賽日。
 *  - `dayWindows` 依（比賽日順序、`event_day_id`、`window_no`）排序，讀取順序
 *    固定。認不出來的比賽日排在最後。
 */
export function divisionFromRow(
  row: DivisionRow,
  indexByDayId: ReadonlyMap<string, number>,
): Division {
  const dayOrderOf = (eventDayId: string) => indexByDayId.get(eventDayId) ?? Number.MAX_SAFE_INTEGER;

  return {
    id: row.id,
    divisionOrder: row.division_order,
    name: row.name,
    details: divisionDetailsFromRow(row),
    courtNos: row.division_courts.map((entry) => entry.court_no).sort((x, y) => x - y),
    // 認不出來的 `event_day_id` 直接丟掉。它只可能來自一份和 `days` 不同步的
    // 讀取，而一個不存在的日子沒有索引可言——猜一個索引會把比賽排到別天。
    dayIndexes: [
      ...new Set(
        row.division_days.flatMap((entry) => {
          const index = indexByDayId.get(entry.event_day_id);

          return index === undefined ? [] : [index];
        }),
      ),
    ].sort((x, y) => x - y),
    dayWindows: [...row.division_days]
      .sort(
        (a, b) =>
          dayOrderOf(a.event_day_id) - dayOrderOf(b.event_day_id) ||
          (a.event_day_id < b.event_day_id ? -1 : a.event_day_id > b.event_day_id ? 1 : 0) ||
          a.window_no - b.window_no,
      )
      .map((entry) => ({
        eventDayId: entry.event_day_id,
        startMinute: entry.start_minute,
        endMinute: entry.end_minute,
      })),
  };
}

/**
 * 一場賽事的組別、比賽日與場地。
 *
 * 三個讀取，但比賽日必須先到位——`listDivisions` 要拿它把 `event_day_id` 換成索
 * 引，所以組別這一段沒辦法和它平行。場地和它無關，所以和它一起發出去。
 */
export async function readEventSchedule(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<EventSchedule> {
  const [days, courts] = await Promise.all([
    listEventDays(tournamentId, client),
    listCourts(tournamentId, client),
  ]);

  return { days, courts, divisions: await listDivisions(tournamentId, days, client) };
}

/**
 * 共用場地排法（#44）。只給主辦方端（已授權的 client）用；查詢列出欄位名稱，
 * 不用 `select('*')`。
 *
 * **不併進 `readEventSchedule`**：公開頁用 anon 呼叫那支函式，而 anon 沒有這兩欄
 * 的 SELECT 權限。改設定會 bump `schedule_revision`，所以呼叫端要把它放進讀 CAS
 * token 的同一個夾讀範圍內（plan §5.2），試排與寫入才擋得住中途改設定。
 */
export async function readSchedulePolicy(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<CourtSharing> {
  const supabase = client ?? (await createClient());

  const { data, error } = await supabase
    .from('tournaments')
    .select('court_sharing, fill_idle_courts')
    .eq('id', tournamentId)
    .maybeSingle();

  if (error || data === null) {
    console.error('[divisions] schedule policy read failed:', error?.code ?? 'not_found', error?.message ?? '');
    throw new Error('無法載入共用場地排法。');
  }

  const policy = courtSharingFromRow(data);

  if (policy === null) {
    console.error('[divisions] schedule policy has unexpected values');
    throw new Error('無法載入共用場地排法。');
  }

  return policy;
}

/**
 * 單一組別接縫：這場賽事唯一的組別，沒有就建一個。
 *
 * 引擎與資料庫都已經是多組別的了，但還沒有任何畫面能建立或選擇組別，所以每一個
 * 需要 `division_id` 的寫入都會走到這裡。它做的事和 `0003_divisions.sql` 的
 * step 2 一模一樣：一個叫「預設組別」、順序 1 的組別。遷移過來的賽事早就有了，
 * 這條路只有在遷移之後才建立的賽事上才會真的插入。
 *
 * 兩個人同時按下匯入時，`unique (tournament_id, division_order)` 會擋掉第二筆；
 * 那不是錯誤，是「別人剛剛建好了」，所以收到 23505 就回頭再讀一次。
 *
 * 組別真的有畫面之後，要換掉的是這個函式的呼叫端，不是它們對 `division_id` 的
 * 處理——那一路上每一列都已經帶著組別了。
 */
export async function ensureDefaultDivision(
  tournamentId: string,
  ownerId: string,
): Promise<Division | null> {
  if (!(await owns(tournamentId, ownerId))) return null;

  const days = await listEventDays(tournamentId);
  const existing = await listDivisions(tournamentId, days);

  if (existing.length > 0) return existing[0];

  const supabase = await createClient();

  const { error } = await supabase.from('divisions').insert({
    tournament_id: tournamentId,
    name: DEFAULT_DIVISION_NAME,
    division_order: 1,
  });

  if (error && error.code !== UNIQUE_VIOLATION) {
    console.error('[divisions] default insert failed:', error.code, error.message);
    return null;
  }

  const created = await listDivisions(tournamentId, days);

  return created[0] ?? null;
}

/** 新增一個組別，接在最後面。 */
export async function insertDivision(
  tournamentId: string,
  ownerId: string,
  name: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  const { data: existing, error: listError } = await supabase
    .from('divisions')
    .select('division_order')
    .eq('tournament_id', tournamentId);

  if (listError) {
    console.error('[divisions] order read failed:', listError.code, listError.message);
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const nextOrder =
    (existing ?? []).reduce((max, division) => Math.max(max, division.division_order), 0) + 1;

  const { data, error } = await supabase
    .from('divisions')
    .insert({ tournament_id: tournamentId, name, division_order: nextOrder })
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[divisions] insert failed:', error.code, error.message);

    return {
      ok: false,
      error: databaseWriteError(error, error.code === UNIQUE_VIOLATION ? DIVISION_CONFLICT_ERROR : GENERIC_WRITE_ERROR),
    };
  }

  if (data === null) return { ok: false, error: GENERIC_WRITE_ERROR };

  return { ok: true, id: data.id };
}

/**
 * 一次新增好幾個組別，依傳進來的順序接在最後面。
 *
 * 給隊伍匯入用的：一份涵蓋整場賽事的檔案可能一口氣帶進三個還不存在的組別，而
 * 這個批次寫入由呼叫端提供它已經讀到的輕量順序清單；順序在這裡一次算完，也一次
 * 送出去，避免同一批中的第二個和第三個撞上 `unique (tournament_id, division_order)`。
 *
 * 一次 INSERT 也讓它變成全有全無：三個組別要嘛都在，要嘛一個都不在，不會留下一個
 * 「建到一半」的賽事讓主辦方自己收拾。
 *
 * 名字重複由 `unique (tournament_id, name)` 擋下來，而不是先查再插——先查再插中間
 * 那個窗口，正是另一個分頁同時按下匯入時會踩到的地方。
 */
export async function insertDivisions(
  tournamentId: string,
  ownerId: string,
  names: readonly string[],
  // 只要 `divisionOrder`，不要整個 `Division`：呼叫端（隊伍匯入）讀的是一份帶著階
  // 段數、不帶場地與比賽日的輕量清單，逼它去湊出完整的 `Division` 只是為了滿足一
  // 個這個函式從來沒有看過的型別。
  existing: readonly { divisionOrder: number }[],
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  if (names.length === 0) return { ok: true };

  const supabase = await createClient();
  const baseOrder = existing.reduce((max, division) => Math.max(max, division.divisionOrder), 0);

  const { error } = await supabase.from('divisions').insert(
    names.map((name, index) => ({
      tournament_id: tournamentId,
      name,
      division_order: baseOrder + index + 1,
    })),
  );

  if (error) {
    console.error('[divisions] bulk insert failed:', error.code, error.message);

    return {
      ok: false,
      error:
        databaseWriteError(
          error,
          error.code === UNIQUE_VIOLATION
            ? '無法匯入組別，因為其中一個組別名稱已存在於這場賽事。請重新整理頁面後再匯入。'
            : GENERIC_WRITE_ERROR,
        ),
    };
  }

  return { ok: true };
}

/** 改一個組別的名稱。順序由 `division_order` 管，不在這裡動。 */
export async function updateDivision(
  tournamentId: string,
  ownerId: string,
  divisionId: string,
  name: string,
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from('divisions')
    .update({ name })
    .eq('id', divisionId)
    // `tournament_id` 和 `id` 一起下：id 是從表單欄位來的，持有頁面的人改得動。
    .eq('tournament_id', tournamentId)
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[divisions] update failed:', error.code, error.message);

    return {
      ok: false,
      error: databaseWriteError(error, error.code === UNIQUE_VIOLATION ? DIVISION_CONFLICT_ERROR : GENERIC_WRITE_ERROR),
    };
  }

  if (data === null) return { ok: false, error: GENERIC_WRITE_ERROR };

  return { ok: true };
}

/**
 * 改一個組別的規程資訊（隊數上限、比賽型式、目標球距離；#14 計畫 §2.2）。
 *
 * `details` 由呼叫端先經 `validateDivisionRulesDetails` 驗過；資料庫的 CHECK 是第二道。
 * 和 `updateDivision` 一樣同時帶 `id` 與 `tournament_id`。發布後仍可改（發布鎖放行
 * 這五欄）。副作用：`divisions_schedule_revision` 會 bump `schedule_revision`，所以
 * 呼叫端要在用載入時 revision 做 CAS 的寫入（`replaceDivisionResources`）之後才呼叫。
 */
export async function updateDivisionDetails(
  tournamentId: string,
  ownerId: string,
  divisionId: string,
  details: DivisionRulesDetails,
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from('divisions')
    .update({
      team_cap: details.teamCap,
      play_format: details.playFormat,
      play_format_custom: details.playFormat === 'custom' ? details.playFormatCustom : null,
      target_distance_min: details.targetDistanceMin,
      target_distance_max: details.targetDistanceMax,
    })
    .eq('id', divisionId)
    .eq('tournament_id', tournamentId)
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[divisions] details update failed:', error.code, error.message);

    return { ok: false, error: databaseWriteError(error) };
  }

  if (data === null) return { ok: false, error: GENERIC_WRITE_ERROR };

  return { ok: true };
}
