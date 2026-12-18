'use server';

import { revalidatePath } from 'next/cache';
import { introPath, isIntroCode } from '@/lib/intro/model';
import { isIntroAssetId, validateIntroContent } from '@/lib/intro/content';
import { scheduleIntroAssetCleanup } from '@/lib/intro/asset-gateway';
import { requireUser } from '@/lib/supabase/auth';
import { createClient } from '@/lib/supabase/server';
import { parseTournamentId } from '@/lib/tournaments/validate';

const NOT_FOUND = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '無法儲存公開設定，請稍後再試。';
const ERRORS = {
  no_event_days: '請先設定比賽日',
  hide_at_passed: '最後比賽日已超過 7 天，無法公開',
  stale: '資料已在其他地方更新，請重新整理',
  not_owner: NOT_FOUND,
} as const;

export async function setIntroPublic(rawId: unknown, revision: unknown, enabled: unknown) {
  const user = await requireUser();
  const id = parseTournamentId(rawId);
  if (id === null) return { ok: false as const, error: NOT_FOUND };
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision > 2147483646
      || typeof enabled !== 'boolean') return { ok: false as const, error: GENERIC_ERROR };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('set_tournament_intro_public_v1', {
    p_tournament_id: id, p_expected_revision: revision, p_enabled: enabled,
  });
  if (error || data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false as const, error: GENERIC_ERROR };
  }
  if (data.ok === false) {
    const code = typeof data.code === 'string' && Object.hasOwn(ERRORS, data.code) ? data.code as keyof typeof ERRORS : null;
    return { ok: false as const, error: code ? ERRORS[code] : GENERIC_ERROR };
  }
  const { revision: confirmedRevision, enabled: confirmedEnabled, hideAt } = data;
  const confirmedHideAt = typeof hideAt === 'string' && Number.isFinite(Date.parse(hideAt)) ? hideAt : null;
  if (data.ok !== true || confirmedRevision !== revision + 1 || confirmedEnabled !== enabled
      || (enabled ? confirmedHideAt === null : hideAt !== null)) {
    return { ok: false as const, error: GENERIC_ERROR };
  }

  revalidatePath(`/t/${id}`);
  revalidatePath(`/t/${id}/intro/preview`);

  // Resolve the current canonical code independently of the acknowledged intro revision.
  let code: string | null = null;
  try {
    const { data: tournament, error: codeError } = await supabase.from('tournaments')
      .select('public_slug').eq('id', id).eq('owner_id', user.id).maybeSingle();
    if (!codeError && isIntroCode(tournament?.public_slug)) code = tournament.public_slug;
  } catch { /* The write is already confirmed. */ }
  if (code) {
    revalidatePath(introPath(code));
    revalidatePath(`/p/${code}`);
  } else {
    revalidatePath('/p/[slug]/intro', 'page');
    revalidatePath('/p/[slug]', 'page');
  }

  return { ok: true as const, revision: confirmedRevision, enabled: confirmedEnabled, hideAt: confirmedHideAt, code };
}

export async function saveIntroContent(rawId: unknown, revision: unknown, raw: unknown) {
  await requireUser();
  const id = parseTournamentId(rawId);
  if (!id) return { ok: false as const, error: NOT_FOUND };
  const content = validateIntroContent(raw);
  if (!content || typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision > 2147483646) {
    return { ok: false as const, error: '請檢查內文長度、格式或連結。' };
  }
  const db = await createClient();
  const { data, error } = await db.rpc('save_tournament_intro_content_v1', {
    p_tournament_id: id, p_expected_revision: revision, p_content: content as unknown as import('@/lib/supabase/database.types').Json,
  });
  if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false as const, error: '無法儲存內文，請稍後再試。' };
  }
  if (data.ok !== true || typeof data.revision !== 'number') {
    return { ok: false as const, error: data.code === 'stale' ? ERRORS.stale : data.code === 'not_owner' ? NOT_FOUND
      : data.code === 'invalid_asset' ? '內文有無法使用的圖片，請移除後再儲存。' : '請檢查內文長度、格式或連結。' };
  }
  scheduleIntroAssetCleanup();
  revalidatePath(`/t/${id}/intro/preview`);
  return { ok: true as const, revision: data.revision };
}

export async function countIntroAssets(rawId: unknown): Promise<number | null> {
  await requireUser();
  const id = parseTournamentId(rawId);
  if (!id) return null;
  const { data } = await (await createClient()).rpc('count_tournament_intro_assets_v1', { p_tournament_id: id });
  return data;
}

export async function saveIntroHero(rawId: unknown, revision: unknown, assetId: unknown) {
  await requireUser();
  const id = parseTournamentId(rawId);
  if (!id) return { ok: false as const, error: NOT_FOUND };
  const unavailable = '無法儲存主視覺，請稍後再試。';
  if ((assetId !== null && !isIntroAssetId(assetId)) || typeof revision !== 'number'
      || !Number.isInteger(revision) || revision < 0 || revision > 2147483646) {
    return { ok: false as const, error: unavailable };
  }
  const db = await createClient();
  const { data, error } = await db.rpc('set_tournament_intro_hero_v1', {
    p_tournament_id: id, p_expected_revision: revision, p_asset_id: assetId,
  });
  if (error || !data || typeof data !== 'object' || Array.isArray(data)) return { ok: false as const, error: unavailable };
  if (data.ok !== true || typeof data.revision !== 'number') {
    return { ok: false as const, error: data.code === 'stale' ? ERRORS.stale : data.code === 'not_owner' ? NOT_FOUND : unavailable };
  }
  scheduleIntroAssetCleanup();
  revalidatePath(`/t/${id}/intro/preview`);
  return { ok: true as const, revision: data.revision };
}
