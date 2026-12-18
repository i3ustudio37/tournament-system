'use server';

import { revalidatePath } from 'next/cache';

import { readScheduleRevision } from '@/lib/stages/repository';
import type { ScheduleConfirmation } from '@/lib/stages/schedule';
import { normalizeAnnouncementBody } from '@/lib/public/announcements';
import { createClient } from '@/lib/supabase/server';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail } from '@/lib/teams/repository';
import {
  cancelTournamentAtomically,
  publishTournamentAtomically,
  type CancelTournamentFailureCode,
  type PublishTournamentFailureCode,
} from '@/lib/tournaments/repository';
import { publicPath } from '@/lib/tournaments/format';
import { loadPublishOverview } from '@/lib/tournaments/publication-overview';
import { SLUG_ERROR_GENERIC, slugRenameOutcome } from '@/lib/tournaments/slug-rename';
import { parseTournamentId } from '@/lib/tournaments/validate';

const GENERIC_ERROR = '無法儲存，請稍後再試。';
const PUBLISH_CONFIRM_ERROR = '請先勾選確認後再發布。';
const PUBLISH_CHECKLIST_ERROR = '發布前檢查尚未全部通過，請先完成後再發布。';
const STALE_ERROR = '賽程已變更，請重新整理後再發布。';

export interface PublishWriteState extends Partial<ScheduleConfirmation> {
  error: string | null;
  savedAt: number | null;
}

export interface CancelWriteState extends PublishWriteState {
  clearedMatchCount?: number;
  scoredMatchCount?: number;
}

const PUBLISH_ERRORS: Record<PublishTournamentFailureCode, string> = {
  not_found: GENERIC_ERROR,
  stale_revision: STALE_ERROR,
  already_published: '賽事已發布。',
  no_schedule: '無法發布，因為尚未產生賽程。',
  unplaced_matches: '無法發布，因為有場次尚未排定場地或時間。',
  court_time_clash: '有場次同時排在同一個場地，無法發布。',
  invalid_transaction_state: GENERIC_ERROR,
  unknown: GENERIC_ERROR,
};

const CANCEL_ERRORS: Record<CancelTournamentFailureCode, string> = {
  not_found: GENERIC_ERROR,
  stale_revision: STALE_ERROR,
  not_published: '賽事尚未發布。',
  confirm_mismatch: '輸入的賽事名稱不一致。',
  invalid_transaction_state: GENERIC_ERROR,
  unknown: GENERIC_ERROR,
};

async function ownedTournament(tournamentId: string, ownerId: string) {
  try {
    return await getTournamentDetail(tournamentId, ownerId);
  } catch {
    return null;
  }
}

function revalidateTournamentLifecycle(tournamentId: string, slug: string): void {
  revalidatePath('/t/[id]', 'layout');
  revalidatePath(publicPath(slug));
  revalidatePath(`/t/${tournamentId}/schedule`);
  revalidatePath(`/t/${tournamentId}/standings`);
  revalidatePath(`/t/${tournamentId}/bracket`);
}

/** Publish after a revision-bound server-side check of the complete schedule. */
export async function publishTournament(
  _previousState: PublishWriteState,
  formData: FormData,
): Promise<PublishWriteState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  if (tournamentId === null) return { error: GENERIC_ERROR, savedAt: null };

  const tournament = await ownedTournament(tournamentId, user.id);
  if (tournament === null) return { error: GENERIC_ERROR, savedAt: null };

  let expectedRevision: number;
  try {
    // D-11: capture R before loading any schedule rows; the publish RPC CASes R.
    expectedRevision = await readScheduleRevision(tournamentId);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }

  if (formData.get('confirmed') !== 'yes') {
    return { error: PUBLISH_CONFIRM_ERROR, savedAt: null };
  }

  let overview: Awaited<ReturnType<typeof loadPublishOverview>>;
  try {
    overview = await loadPublishOverview(tournamentId, user.id);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (overview === null) return { error: GENERIC_ERROR, savedAt: null };

  const submittedRevision = formData.get('warningRevision');
  if (submittedRevision !== null && submittedRevision !== String(expectedRevision)) {
    return { error: STALE_ERROR, savedAt: null };
  }

  // The overview uses the publish page's checklist and conflict calculation.
  // Keep the conflict count explicit in the write path as a server-side guard.
  if (!overview.checklist.ready || overview.conflictCount > 0) {
    const rosterCheck = overview.checklist.items.find((item) => item.key === 'roster-schedule' && !item.ready);
    return { error: rosterCheck?.detail ?? PUBLISH_CHECKLIST_ERROR, savedAt: null,
      ...(overview.warnings?.length ? { warnings: overview.warnings } : {}) };
  }

  if (overview.warnings?.length) {
    try {
      if (await readScheduleRevision(tournamentId) !== expectedRevision) {
        return { error: STALE_ERROR, savedAt: null };
      }
    } catch {
      return { error: GENERIC_ERROR, savedAt: null };
    }
    const { requireWarningConfirmation } = await import('@/lib/stages/schedule-edit-repository');
    const confirmation = requireWarningConfirmation(tournamentId, expectedRevision, 'publish', overview.warnings, formData.get('warningKey'));
    if (confirmation) return { ...confirmation, error: null, savedAt: null };
  }

  let result: Awaited<ReturnType<typeof publishTournamentAtomically>>;
  try {
    result = await publishTournamentAtomically(tournamentId, expectedRevision);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }

  if (!result.ok) {
    return { error: PUBLISH_ERRORS[result.code], savedAt: null };
  }

  revalidateTournamentLifecycle(tournamentId, tournament.publicSlug);
  return { error: null, savedAt: Date.now() };
}

/** Cancel a published tournament after the RPC verifies its exact name. */
export async function cancelTournament(
  _previousState: CancelWriteState,
  formData: FormData,
): Promise<CancelWriteState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  if (tournamentId === null) return { error: GENERIC_ERROR, savedAt: null };

  const tournament = await ownedTournament(tournamentId, user.id);
  if (tournament === null) return { error: GENERIC_ERROR, savedAt: null };

  let expectedRevision: number;
  try {
    expectedRevision = await readScheduleRevision(tournamentId);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }

  const rawConfirmName = formData.get('confirmName');
  const confirmName = typeof rawConfirmName === 'string' ? rawConfirmName : '';
  let result: Awaited<ReturnType<typeof cancelTournamentAtomically>>;
  try {
    result = await cancelTournamentAtomically(tournamentId, expectedRevision, confirmName);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }

  if (!result.ok) {
    return { error: CANCEL_ERRORS[result.code], savedAt: null };
  }

  revalidateTournamentLifecycle(tournamentId, tournament.publicSlug);
  return {
    error: null,
    savedAt: Date.now(),
    clearedMatchCount: result.clearedMatchCount,
    scoredMatchCount: result.scoredMatchCount,
  };
}

/**
 * Owner-authenticated announcement write; the RPC is the final publication/limit guard.
 * `clientKey` (H9) is one UUID per draft: a resubmit after a lost response
 * replays the first post (`replayed: true`, same success message) instead of
 * posting and pushing twice. An empty key keeps the keyless path for pages
 * loaded before this release; a malformed key is rejected before any lookup.
 */
export async function postAnnouncement(
  _previousState: PublishWriteState,
  formData: FormData,
): Promise<PublishWriteState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const failure = (error = GENERIC_ERROR): PublishWriteState => ({ error, savedAt: null });
  if (tournamentId === null) return failure();
  const rawKey = formData.get('clientKey');
  const clientKey = rawKey === null || rawKey === '' ? null : parseTournamentId(rawKey);
  if (rawKey !== null && rawKey !== '' && clientKey === null) return failure();
  const tournament = await ownedTournament(tournamentId, user.id);
  if (tournament === null) return failure();

  const invalidBody = '公告須為 1–200 字，不得含特殊控制字元。';
  const rawBody = formData.get('body');
  if (typeof rawBody !== 'string' || Array.from(rawBody).length > 1000) return failure(invalidBody);
  const body = normalizeAnnouncementBody(rawBody);
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('post_announcement_v1', {
      tournament_id: tournamentId,
      body,
      ...(clientKey === null ? {} : { client_key: clientKey }),
    });
    if (error || data === null || typeof data !== 'object' || Array.isArray(data)) return failure();
    if (data.ok !== true) {
      switch (data.code) {
        case 'not_published': return failure('賽事尚未發布。');
        case 'invalid_body': return failure(invalidBody);
        case 'daily_limit': return failure('每個賽事每天最多發 10 則公告。');
        // Same key, other body: the form makes a new key per edit, so this is a safety net.
        case 'client_key_conflict': return failure();
        default: return failure();
      }
    }
  } catch {
    return failure();
  }
  revalidatePath(publicPath(tournament.publicSlug));
  revalidatePath(`/t/${tournamentId}/publish`);
  return { error: null, savedAt: Date.now() };
}

/**
 * Soft-delete one announcement (M19 `delete_announcement_v1`). The RPC repeats
 * the owner check and also requires the announcement to belong to this
 * tournament; every failure is reported with the same generic message.
 */
export async function deleteAnnouncement(
  _previousState: PublishWriteState,
  formData: FormData,
): Promise<PublishWriteState> {
  const user = await requireUser();
  const failure: PublishWriteState = { error: GENERIC_ERROR, savedAt: null };
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  if (tournamentId === null) return failure;
  const announcementId = parseTournamentId(formData.get('announcementId'));
  if (announcementId === null) return failure;
  const tournament = await ownedTournament(tournamentId, user.id);
  if (tournament === null) return failure;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('delete_announcement_v1', {
      p_tournament_id: tournamentId,
      p_announcement_id: announcementId,
    });
    if (error || data === null || typeof data !== 'object' || Array.isArray(data) || data.ok !== true) return failure;
  } catch {
    return failure;
  }
  revalidatePath(publicPath(tournament.publicSlug));
  revalidatePath(`/t/${tournamentId}/publish`);
  return { error: null, savedAt: Date.now() };
}

export interface SlugWriteState {
  error: string | null;
  savedAt: number | null;
}

function revalidateSlugRename(tournamentId: string, oldSlug: string, newSlug: string): void {
  for (const slug of [oldSlug, newSlug]) {
    revalidatePath(publicPath(slug));
    revalidatePath(`${publicPath(slug)}/rules`);
    revalidatePath(`${publicPath(slug)}/intro`);
  }
  revalidatePath('/t/[id]', 'layout');
  revalidatePath('/');
  revalidatePath(`/t/${tournamentId}/publish`);
  revalidatePath(`/t/${tournamentId}/rules`);
}

/**
 * Change the tournament code (#410 P2). `rename_tournament_slug_v1` (M42) is
 * the authority: it checks the owner, the format, retired codes and the rate
 * limit, and logs the attempt. The code is sent as typed — validating it here
 * first would let a malformed attempt skip the attempt log. The current code
 * is read beforehand only so both old and new public paths are revalidated.
 */
export async function renameTournamentSlug(
  _previousState: SlugWriteState,
  formData: FormData,
): Promise<SlugWriteState> {
  const user = await requireUser();
  const failure = (error = SLUG_ERROR_GENERIC): SlugWriteState => ({ error, savedAt: null });
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  if (tournamentId === null) return failure();
  const slug = formData.get('slug');
  if (typeof slug !== 'string') return failure();
  const tournament = await ownedTournament(tournamentId, user.id);
  if (tournament === null) return failure();

  let code: unknown;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('rename_tournament_slug_v1', {
      p_tournament_id: tournamentId,
      p_slug: slug,
    });
    if (error) return failure();
    code = data;
  } catch {
    return failure();
  }

  const outcome = slugRenameOutcome(code);
  if (outcome.kind === 'error') return failure(outcome.message);
  if (outcome.kind === 'ok') revalidateSlugRename(tournamentId, tournament.publicSlug, slug);
  return { error: null, savedAt: Date.now() };
}
