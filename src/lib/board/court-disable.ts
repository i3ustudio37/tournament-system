import type { CourtDisableFailureCode, SetCourtDisabledResult } from '@/lib/calls/types';

/** What the board's setCourtDisabled action returns (S4 plan §4). */
export type CourtDisableState =
  /** `no_change`: the court was already in the requested state (revision unchanged). */
  | { ok: true; code: 'ok' | 'no_change'; revision: number | null; matchId: null; error: null }
  | { ok: false; code: Exclude<CourtDisableFailureCode, 'no_change'>; matchId: string | null; error: string };

const MESSAGES: Record<Exclude<CourtDisableFailureCode, 'no_change'>, string> = {
  court_occupied: '這個場地有已叫場或進行中的比賽，請先把比賽換到別的場地。',
  court_not_found: '這個場地已不存在，請重新整理。',
  stale_revision: '資料已變動，請重新確認。',
  not_found: '找不到這場賽事，或賽事已刪除。',
  invalid_payload: '操作未完成，請重新整理後確認場地狀態。',
  invalid_transaction_state: '操作未完成，請重新整理後確認場地狀態。',
  unknown: '操作未完成，請重新整理後確認場地狀態。',
};

export function courtDisableState(result: SetCourtDisabledResult): CourtDisableState {
  if (result.ok) return { ok: true, code: 'ok', revision: result.revision, matchId: null, error: null };
  if (result.code === 'no_change') return { ok: true, code: 'no_change', revision: null, matchId: null, error: null };
  return {
    ok: false, code: result.code, error: MESSAGES[result.code],
    matchId: result.code === 'court_occupied' ? result.matchId : null,
  };
}

/** The action carries only the court and the target state; the revision is read on the server. */
export function courtDisableForm(tournamentId: string, courtNo: number, disabled: boolean): FormData {
  const form = new FormData();
  form.set('tournamentId', tournamentId);
  form.set('courtNo', String(courtNo));
  form.set('disabled', disabled ? '1' : '0');
  return form;
}

export function parseCourtDisable(form: FormData): { courtNo: number; disabled: boolean } | null {
  const court = form.get('courtNo');
  const disabled = form.get('disabled');
  if (typeof court !== 'string' || !/^[1-9][0-9]{0,9}$/.test(court)) return null;
  const courtNo = Number(court);
  if (courtNo > 2147483647 || (disabled !== '1' && disabled !== '0')) return null;
  return { courtNo, disabled: disabled === '1' };
}
