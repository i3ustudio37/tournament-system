'use server';

/**
 * 頒獎名額 (M17): the one write of the 「頒獎名額（選填）」 field on the stages page.
 *
 * Independent of the stage plan: it is not part of the apply flow, and the
 * database accepts it at any time (draft, published, during play) because it
 * changes no score or placement. `requireUser()` and the owner re-read come
 * first; the RPC checks ownership and the 1–512 range again and is the only
 * write path.
 */

import { revalidatePath } from 'next/cache';

import {
  AWARD_PLACES_ERRORS,
  parseAwardPlacesInput,
} from '@/lib/divisions/award-places';
import { setDivisionAwardPlaces } from '@/lib/divisions/award-settings';
import { parseDivisionId } from '@/lib/divisions/routing';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listDivisionTargets } from '@/lib/teams/repository';
import { publicPath } from '@/lib/tournaments/format';
import { parseTournamentId } from '@/lib/tournaments/validate';

export interface AwardPlacesState {
  error: string | null;
  /** The saved value (`null` = cleared), set only after a successful save. */
  saved: { value: number | null; at: number } | null;
}

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';

function fail(error: string): AwardPlacesState {
  return { error, saved: null };
}

/** Empty clears the setting; 1–512 sets it. */
export async function saveDivisionAwardPlaces(
  _previous: AwardPlacesState,
  formData: FormData,
): Promise<AwardPlacesState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const divisionId = parseDivisionId(formData.get('divisionId'));
  if (tournamentId === null || divisionId === null) return fail(NOT_FOUND_ERROR);

  const detail = await getTournamentDetail(tournamentId, user.id);
  if (detail === null) return fail(NOT_FOUND_ERROR);
  const divisions = await listDivisionTargets(detail.id);
  if (!divisions.some((division) => division.id === divisionId)) return fail(NOT_FOUND_ERROR);

  const parsed = parseAwardPlacesInput(formData.get('awardPlaces'));
  if (!parsed.ok) return fail(parsed.error);

  const code = await setDivisionAwardPlaces(divisionId, parsed.value);
  if (code !== 'ok') return fail(AWARD_PLACES_ERRORS[code]);

  for (const path of ['standings', 'stages']) {
    revalidatePath(`/t/${detail.id}/d/${divisionId}/${path}`);
    revalidatePath(`/t/${detail.id}/${path}`);
  }
  revalidatePath(`/t/${detail.id}/public`);
  revalidatePath(publicPath(detail.publicSlug));

  return { error: null, saved: { value: parsed.value, at: Date.now() } };
}
