'use server';

/**
 * 隊伍名單確認（S07）— 唯一的寫入動作。
 *
 * Server Action 是公開的 HTTP 端點，瀏覽器送來的兩個 id 都不可信：照
 * `teams/actions.ts` 的 `authoriseDivision`，先 `requireUser()`，再用登入者的
 * 資料重新讀出賽事（`getTournamentDetail(id, user.id)`）與它的組別
 * （`listDivisionTargets`），組別不在這場賽事裡就回同一個 404 句子。資料庫的
 * `set_division_roster_confirmation_v1` 再獨立檢查一次擁有者與組別。
 *
 * 已發布的賽事照樣可以確認與取消確認（不影響賽程或公開內容）。不需要額外的
 * CSRF 機制：Next 內建 Server Action 的同源檢查，`next.config.ts` 沒有設
 * `allowedOrigins`。
 *
 * 這個檔只匯出 `setRosterConfirmation`。狀態型別在
 * `@/lib/teams/roster-confirmation`（`RosterConfirmationActionState`）。
 */

import { revalidatePath } from 'next/cache';

import { parseDivisionId } from '@/lib/divisions/routing';
import { requireUser } from '@/lib/supabase/auth';
import {
  getTournamentDetail,
  listDivisionTargets,
  type DivisionRosterTarget,
  type TournamentDetail,
} from '@/lib/teams/repository';
import {
  parseRosterConfirmedField,
  ROSTER_CONFIRM_ERROR,
  ROSTER_INVALID_REQUEST_ERROR,
  ROSTER_NOT_FOUND_ERROR,
  ROSTER_UNCONFIRM_ERROR,
  setRosterConfirmationAtomically,
  type RosterConfirmationActionState,
} from '@/lib/teams/roster-confirmation';
import { parseTournamentId } from '@/lib/tournaments/validate';

function failure(error: string): RosterConfirmationActionState {
  return { error, savedAt: null, confirmed: null };
}

/**
 * 表單欄位：`tournamentId`、`divisionId`、`confirmed`（`'true'` 確認名單、
 * `'false'` 取消確認）。
 */
export async function setRosterConfirmation(
  _previousState: RosterConfirmationActionState,
  formData: FormData,
): Promise<RosterConfirmationActionState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));

  if (tournamentId === null || divisionId === null) return failure(ROSTER_NOT_FOUND_ERROR);

  const confirmed = parseRosterConfirmedField(formData.get('confirmed'));
  if (confirmed === null) return failure(ROSTER_INVALID_REQUEST_ERROR);

  const readError = confirmed ? ROSTER_CONFIRM_ERROR : ROSTER_UNCONFIRM_ERROR;

  let detail: TournamentDetail | null;
  try {
    detail = await getTournamentDetail(tournamentId, user.id);
  } catch {
    return failure(readError);
  }
  if (detail === null) return failure(ROSTER_NOT_FOUND_ERROR);

  let divisions: DivisionRosterTarget[];
  try {
    divisions = await listDivisionTargets(detail.id);
  } catch {
    return failure(readError);
  }
  const division = divisions.find((entry) => entry.id === divisionId);
  if (division === undefined) return failure(ROSTER_NOT_FOUND_ERROR);

  const result = await setRosterConfirmationAtomically(detail.id, division.id, confirmed);
  if (!result.ok) return failure(result.error);

  // The same places a roster change is visible (`revalidateRoster` in
  // `teams/actions.ts`): the roster, the tournament pages and step bar, the list.
  revalidatePath(`/t/${detail.id}/d/${division.id}/teams`);
  revalidatePath(`/t/${detail.id}/teams`);
  revalidatePath(`/t/${detail.id}`);
  revalidatePath('/');

  return { error: null, savedAt: Date.now(), confirmed: result.confirmed };
}
