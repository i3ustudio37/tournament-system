'use server';

/**
 * Editing one tournament's name, venue and units (賽事單位, #13), and its
 * 共用場地排法 (#44, `updateSchedulePolicy`).
 *
 * Name and venue are the fields the create form collects, checked by the same
 * validator, so the bounds an operator meets on the way in are the bounds they
 * meet on the way back. Units are only edited here: new tournaments start with
 * the column's `'{}'` default.
 *
 * `public_slug` is deliberately not editable: it is the link handed out to
 * players, and a rename that silently broke a printed QR code would be worse
 * than a stale slug.
 */

import { revalidatePath } from 'next/cache';

import { requireUser } from '@/lib/supabase/auth';
import { createClient } from '@/lib/supabase/server';
import { parseCourtSharingForm } from '@/lib/tournaments/court-sharing';
import { publicationErrorFromDatabase } from '@/lib/tournaments/publication-errors';
import {
  parseTournamentId,
  validateTournamentInput,
  validateTournamentUnitsForm,
} from '@/lib/tournaments/validate';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_WRITE_ERROR = '無法儲存，請稍後再試。';

export interface FormState {
  error: string | null;
  savedAt: number | null;
}

/**
 * Update the three editable fields.
 *
 * `owner_id` is filtered alongside `id` even though RLS already restricts the
 * update to rows this operator owns: two independent checks, one edit apart.
 *
 * The columns are listed, never spread from the form: `units` is rebuilt from
 * the repeated `units.<category>` fields after they are checked, so nothing the
 * browser sends reaches the row unexamined. Like name and venue it stays
 * editable after publishing. The only publish-locked columns on `tournaments`
 * are `court_sharing` and `fill_idle_courts` (M10 trigger
 * `tournaments_schedule_policy_guard`, #44); they are never sent from here but
 * only by `updateSchedulePolicy`, so a rename after publishing is not refused.
 */
export async function updateTournament(
  _previousState: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await requireUser();
  const id = parseTournamentId(formData.get('id'));

  if (id === null) {
    return { error: NOT_FOUND_ERROR, savedAt: null };
  }

  const validated = validateTournamentInput({
    name: formData.get('name'),
    venue: formData.get('venue'),
  });

  if (!validated.ok) {
    return { error: validated.error, savedAt: null };
  }

  const { name, venue } = validated.value;

  const units = validateTournamentUnitsForm(formData);

  if (!units.ok) {
    return { error: units.error, savedAt: null };
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from('tournaments')
    .update({ name, venue, units: units.value })
    .eq('id', id)
    .eq('owner_id', user.id)
    // Named, never `*`: `anon` holds only a column-level grant on this table,
    // so `*` here would work while signed in and fail on any public path that
    // reused the shape.
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[tournaments] update failed:', error.code, error.message);
    return { error: GENERIC_WRITE_ERROR, savedAt: null };
  }

  // No row came back: the id is not this operator's, or the row is gone. Both
  // are the same message — saying which would confirm a row exists that RLS is
  // hiding.
  if (data === null) {
    return { error: NOT_FOUND_ERROR, savedAt: null };
  }

  revalidatePath(`/t/${id}`);
  revalidatePath('/');

  return { error: null, savedAt: Date.now() };
}

export async function updateTournamentBasic(
  _previousState: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await requireUser();
  const id = parseTournamentId(formData.get('id'));
  if (id === null) return { error: NOT_FOUND_ERROR, savedAt: null };

  const validated = validateTournamentInput({ name: formData.get('name'), venue: formData.get('venue') });
  if (!validated.ok) return { error: validated.error, savedAt: null };
  const { name, venue } = validated.value;

  const supabase = await createClient();
  const { data, error } = await supabase.from('tournaments')
    .update({ name, venue })
    .eq('id', id)
    .eq('owner_id', user.id)
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[tournaments] basic update failed:', error.code, error.message);
    return { error: GENERIC_WRITE_ERROR, savedAt: null };
  }
  if (data === null) return { error: NOT_FOUND_ERROR, savedAt: null };

  revalidatePath(`/t/${id}`);
  revalidatePath('/');
  return { error: null, savedAt: Date.now() };
}

export async function updateTournamentUnits(
  _previousState: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await requireUser();
  const id = parseTournamentId(formData.get('id'));
  if (id === null) return { error: NOT_FOUND_ERROR, savedAt: null };

  const units = validateTournamentUnitsForm(formData);
  if (!units.ok) return { error: units.error, savedAt: null };

  const supabase = await createClient();
  const { data, error } = await supabase.from('tournaments')
    .update({ units: units.value })
    .eq('id', id)
    .eq('owner_id', user.id)
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('[tournaments] units update failed:', error.code, error.message);
    return { error: GENERIC_WRITE_ERROR, savedAt: null };
  }
  if (data === null) return { error: NOT_FOUND_ERROR, savedAt: null };

  revalidatePath(`/t/${id}`);
  revalidatePath('/');
  return { error: null, savedAt: Date.now() };
}

/**
 * 共用場地排法（#44）：只更新 `court_sharing` 與 `fill_idle_courts` 兩欄。
 *
 * 獨立於 `updateTournament`：這兩欄發布後被 M10 trigger 鎖住，若跟著名稱一起送
 * 出，發布後連改名都會被整筆擋下（plan §4.4）。值嚴格比對允許值（排法只收兩種、
 * 「空場往前補」只收 `'true'`／`'false'`），寫入時列出欄位名稱。
 *
 * 改值時 trigger 會 bump `schedule_revision`，所以讀設定 → 試排 → 寫入的 CAS 擋得
 * 住中途改設定；已排好的賽程不會自動改變，要到產生賽程頁重新產生。
 */
export async function updateSchedulePolicy(
  _previousState: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await requireUser();
  const id = parseTournamentId(formData.get('id'));

  if (id === null) {
    return { error: NOT_FOUND_ERROR, savedAt: null };
  }

  const policy = parseCourtSharingForm(formData.get('courtSharing'), formData.get('fillIdleCourts'));

  if (policy === null) {
    return { error: '請選擇共用場地排法。', savedAt: null };
  }

  const supabase = await createClient();

  const { data, error } = await supabase
    .from('tournaments')
    .update({ court_sharing: policy.mode, fill_idle_courts: policy.fillIdleCourts })
    .eq('id', id)
    .eq('owner_id', user.id)
    .select('id')
    .maybeSingle();

  if (error) {
    const published = publicationErrorFromDatabase(error);

    if (published !== null) return { error: published, savedAt: null };

    console.error('[tournaments] schedule policy update failed:', error.code, error.message);
    return { error: GENERIC_WRITE_ERROR, savedAt: null };
  }

  if (data === null) {
    return { error: NOT_FOUND_ERROR, savedAt: null };
  }

  revalidatePath(`/t/${id}`);

  return { error: null, savedAt: Date.now() };
}

/** #138：列入 App 列表不改賽程，發布後仍可切換；只允許更新這一欄。 */
export async function updateDirectorySetting(
  _previousState: FormState,
  formData: FormData,
): Promise<FormState> {
  const user = await requireUser();
  const id = parseTournamentId(formData.get('id'));
  if (id === null) return { error: NOT_FOUND_ERROR, savedAt: null };
  const values = formData.getAll('listedInDirectory');
  if (values.length !== 1 || (values[0] !== 'true' && values[0] !== 'false')) {
    return { error: '請選擇是否列在賽事列表。', savedAt: null };
  }
  const { data, error } = await (await createClient())
    .from('tournaments')
    .update({ listed_in_directory: values[0] === 'true' })
    .eq('id', id)
    .eq('owner_id', user.id)
    .select('id')
    .maybeSingle();
  if (error) return { error: GENERIC_WRITE_ERROR, savedAt: null };
  if (data === null) return { error: NOT_FOUND_ERROR, savedAt: null };
  revalidatePath(`/t/${id}`);
  return { error: null, savedAt: Date.now() };
}
