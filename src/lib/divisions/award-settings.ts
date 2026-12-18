/**
 * 頒獎名額 (M17): database reads and the one write RPC. Server only; the public
 * contract (`src/lib/public/contract`) takes the values as data instead.
 */

import 'server-only';

import { createClient } from '@/lib/supabase/server';

import {
  readAwardSettingRow,
  readSetAwardPlacesResponse,
  type DivisionAwardSetting,
  type SetAwardPlacesCode,
} from './award-places';

const COLUMNS = 'division_id, award_places' as const;

function readRows(rows: readonly unknown[] | null): DivisionAwardSetting[] {
  return (rows ?? []).flatMap((row) => {
    const setting = readAwardSettingRow(row);
    return setting ? [setting] : [];
  });
}

/** The owner's settings of one tournament (RLS limits the rows to owned tournaments). Throws on error. */
export async function listDivisionAwardSettings(tournamentId: string): Promise<DivisionAwardSetting[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('division_award_settings')
    .select(COLUMNS)
    .eq('tournament_id', tournamentId)
    .order('division_id', { ascending: true });

  if (error) {
    console.error('[award-settings] read failed:', error.code, error.message);
    throw new Error('division award settings could not be read');
  }
  return readRows(data);
}

/** Sets X (1..512) or clears it (`null`); the RPC checks ownership and the range. */
export async function setDivisionAwardPlaces(
  divisionId: string,
  awardPlaces: number | null,
): Promise<SetAwardPlacesCode> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('set_division_award_places_v1', {
    p_division_id: divisionId,
    p_award_places: awardPlaces,
  });

  if (error) {
    console.error('[award-settings] write failed:', error.code, error.message);
    return 'unknown';
  }
  return readSetAwardPlacesResponse(data);
}
