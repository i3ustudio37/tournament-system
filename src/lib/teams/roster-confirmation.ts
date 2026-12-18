/**
 * 隊伍名單確認（S07，TEAM1/TEAM2）— 讀取與寫入 `division_roster_confirmations`。
 *
 * Server modules only。資料表與 RPC 由
 * `supabase/migrations/20261128090000_roster_confirmation.sql` 新增；契約見
 * `docs/organizer-setup-impl-plan.md` §5f 與安全審查處置 SR1–SR11。
 *
 * 給畫面（B 部分）用的 API：
 *
 *   readRosterConfirmations(tournamentId, client?)
 *     : Promise<RosterConfirmations>
 *       一次讀出一場賽事所有組別的確認列，只選 `division_id, confirmed_at, legacy`
 *       （不選 `confirmed_by`，SR11）。**永遠不丟錯**：查詢失敗、資料表不存在
 *       （程式早於 migration 上線）、回傳形狀不對、參數不是 UUID，一律回
 *       `{ readable: false, confirmations: [] }`（SR1）。
 *       `loadTournamentRenderSnapshot` 不查這張表，主控板因此不受影響。
 *
 *   rosterConfirmedFor(state, divisionId): boolean | undefined
 *       可讀時回 true／false；無法讀取時回 undefined，直接放進
 *       `OrganizerFlowSnapshot.divisions[].rosterConfirmed`（可選欄位）就等於
 *       「不帶這個欄位」。無法讀取時畫面應：隊伍步驟不打勾、左側清單用現況文字、
 *       隱藏確認鈕（§5f 畫面與行為第 5 點）。
 *
 *   setRosterConfirmationAtomically(tournamentId, divisionId, confirmed)
 *     : Promise<SetRosterConfirmationResult>
 *       呼叫 `set_division_roster_confirmation_v1`。只給 Server Action 用
 *       （`src/app/(app)/t/[id]/teams/confirmation-actions.ts` 的
 *       `setRosterConfirmation`），畫面不要直接呼叫。
 *
 *   type RosterConfirmationActionState
 *       `setRosterConfirmation` 的 `useActionState` 狀態。Client Component 只能
 *       `import type`（本檔是 server-only）；初始值寫成
 *       `{ error: null, savedAt: null, confirmed: null }`。
 *
 * Server Action 的表單欄位：`tournamentId`、`divisionId`、`confirmed`（字串
 * `'true'` 確認、`'false'` 取消確認；其他值一律拒絕）。
 *
 * 錯誤句子都是固定字串，不顯示資料庫或 PostgREST 回來的任何訊息。
 */

import 'server-only';

import { createClient, type DatabaseClient } from '@/lib/supabase/server';

export interface RosterConfirmation {
  divisionId: string;
  /** ISO 時間字串，照資料庫原樣。 */
  confirmedAt: string;
  /** migration 回填的舊賽事確認（沒有確認人）。 */
  legacy: boolean;
}

export type RosterConfirmations =
  | { readable: true; confirmations: readonly RosterConfirmation[] }
  | { readable: false; confirmations: readonly [] };

/** 無法讀取：全部視為未確認，且畫面要隱藏確認鈕。 */
export const UNREADABLE_ROSTER_CONFIRMATIONS: RosterConfirmations = Object.freeze({
  readable: false,
  confirmations: Object.freeze([]) as readonly [],
});

export type SetRosterConfirmationResult =
  | { ok: true; confirmed: boolean }
  | { ok: false; error: string };

export interface RosterConfirmationActionState {
  error: string | null;
  savedAt: number | null;
  /** 成功後的狀態；尚未送出或失敗時為 null。 */
  confirmed: boolean | null;
}

/** 與 `teams/actions.ts` 的 `authoriseDivision` 相同的 404 句子。 */
export const ROSTER_NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
export const ROSTER_NO_TEAMS_ERROR = '無法確認名單，這個組別尚無隊伍。';
export const ROSTER_CONFIRM_ERROR = '無法確認名單，請稍後再試。';
export const ROSTER_UNCONFIRM_ERROR = '無法取消確認，請稍後再試。';
export const ROSTER_INVALID_REQUEST_ERROR = '無法修改名單確認，請稍後再試。';

/** 只有這三欄（SR11：不選 `confirmed_by`）。 */
const READ_COLUMNS = 'division_id, confirmed_at, legacy' as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PostgrestError = { code?: string; message?: string } | null;

/**
 * 新資料表與 RPC 還沒有進 `database.types.ts`（那個檔不在本片範圍），所以用
 * 結構型別描述這裡用到的最小介面；名稱與欄位照 migration。
 */
interface RosterConfirmationReadClient {
  from(table: 'division_roster_confirmations'): {
    select(columns: typeof READ_COLUMNS): {
      eq(column: 'tournament_id', value: string): PromiseLike<{ data: unknown; error: PostgrestError }>;
    };
  };
}

interface RosterConfirmationRpcClient {
  rpc(
    fn: 'set_division_roster_confirmation_v1',
    args: { p_tournament_id: string; p_division_id: string; p_confirmed: boolean },
  ): PromiseLike<{ data: unknown; error: PostgrestError }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function readRow(raw: unknown): RosterConfirmation | null {
  if (!isRecord(raw) || !hasExactKeys(raw, ['division_id', 'confirmed_at', 'legacy'])) return null;
  if (typeof raw.division_id !== 'string' || !UUID_PATTERN.test(raw.division_id)) return null;
  if (typeof raw.confirmed_at !== 'string' || raw.confirmed_at.length === 0) return null;
  if (typeof raw.legacy !== 'boolean') return null;
  return { divisionId: raw.division_id, confirmedAt: raw.confirmed_at, legacy: raw.legacy };
}

/** 回傳的列；任何一列形狀不對就整批當作無法讀取。 */
export function readRosterConfirmationRows(raw: unknown): RosterConfirmations {
  if (!Array.isArray(raw)) return UNREADABLE_ROSTER_CONFIRMATIONS;
  const confirmations: RosterConfirmation[] = [];
  for (const entry of raw) {
    const row = readRow(entry);
    if (row === null) return UNREADABLE_ROSTER_CONFIRMATIONS;
    confirmations.push(row);
  }
  return { readable: true, confirmations };
}

/**
 * 一場賽事所有組別的名單確認。失敗不丟錯（見檔頭）。RLS 只讓擁有者讀到自己的
 * 列，`tournament_id` 篩選再把範圍限定在這一場。
 */
export async function readRosterConfirmations(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<RosterConfirmations> {
  if (typeof tournamentId !== 'string' || !UUID_PATTERN.test(tournamentId)) {
    return UNREADABLE_ROSTER_CONFIRMATIONS;
  }

  try {
    const supabase = (client ?? (await createClient())) as unknown as RosterConfirmationReadClient;
    const { data, error } = await supabase
      .from('division_roster_confirmations')
      .select(READ_COLUMNS)
      .eq('tournament_id', tournamentId);

    if (error) {
      console.error('[teams] roster confirmation read failed:', error.code, error.message);
      return UNREADABLE_ROSTER_CONFIRMATIONS;
    }

    const state = readRosterConfirmationRows(data);
    if (!state.readable) console.error('[teams] roster confirmation read returned an unexpected shape');
    return state;
  } catch (thrown) {
    console.error('[teams] roster confirmation read threw:', thrown instanceof Error ? thrown.name : typeof thrown);
    return UNREADABLE_ROSTER_CONFIRMATIONS;
  }
}

/** 可讀時回 true／false；無法讀取時回 undefined（＝不帶 `rosterConfirmed`）。 */
export function rosterConfirmedFor(
  state: RosterConfirmations,
  divisionId: string,
): boolean | undefined {
  if (!state.readable) return undefined;
  return state.confirmations.some((confirmation) => confirmation.divisionId === divisionId);
}

/** 表單的 `confirmed` 欄位：只接受字串 `'true'`／`'false'`。 */
export function parseRosterConfirmedField(raw: unknown): boolean | null {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return null;
}

function genericError(requested: boolean): string {
  return requested ? ROSTER_CONFIRM_ERROR : ROSTER_UNCONFIRM_ERROR;
}

/**
 * `set_division_roster_confirmation_v1` 的回應。成功必須剛好是
 * `{ok: true, confirmed}` 且 `confirmed` 等於這次要求的值；失敗必須剛好是
 * `{ok: false, code}`。其他形狀一律當作失敗。
 */
export function readSetRosterConfirmationResponse(
  raw: unknown,
  requested: boolean,
): SetRosterConfirmationResult {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: genericError(requested) };

  if (raw.ok) {
    if (!hasExactKeys(raw, ['ok', 'confirmed']) || raw.confirmed !== requested) {
      return { ok: false, error: genericError(requested) };
    }
    return { ok: true, confirmed: requested };
  }

  if (!hasExactKeys(raw, ['ok', 'code']) || typeof raw.code !== 'string') {
    return { ok: false, error: genericError(requested) };
  }
  if (raw.code === 'not_found') return { ok: false, error: ROSTER_NOT_FOUND_ERROR };
  if (raw.code === 'no_teams' && requested) return { ok: false, error: ROSTER_NO_TEAMS_ERROR };
  return { ok: false, error: genericError(requested) };
}

/** 確認或取消確認一個組別的名單。不丟錯；錯誤一律是固定句子。 */
export async function setRosterConfirmationAtomically(
  tournamentId: string,
  divisionId: string,
  confirmed: boolean,
): Promise<SetRosterConfirmationResult> {
  if (typeof confirmed !== 'boolean') return { ok: false, error: ROSTER_INVALID_REQUEST_ERROR };
  if (!UUID_PATTERN.test(tournamentId) || !UUID_PATTERN.test(divisionId)) {
    return { ok: false, error: ROSTER_NOT_FOUND_ERROR };
  }

  try {
    const supabase = (await createClient()) as unknown as RosterConfirmationRpcClient;
    const { data, error } = await supabase.rpc('set_division_roster_confirmation_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
      p_confirmed: confirmed,
    });

    if (error) {
      console.error('[teams] roster confirmation write failed:', error.code, error.message);
      return { ok: false, error: genericError(confirmed) };
    }

    return readSetRosterConfirmationResponse(data, confirmed);
  } catch (thrown) {
    console.error('[teams] roster confirmation write threw:', thrown instanceof Error ? thrown.name : typeof thrown);
    return { ok: false, error: genericError(confirmed) };
  }
}
