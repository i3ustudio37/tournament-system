import 'server-only';

import { cache } from 'react';
import { createPublicClient } from '@/lib/supabase/public';
import { introPath, isIntroCode, parsePublicIntro } from '@/lib/intro/model';
import { PUBLIC_SECONDARY_READ_TIMEOUT_MS, withAbortTimeout } from './timeout';

async function readIntro(slug: string, signal?: AbortSignal) {
  if (!isIntroCode(slug)) return null;
  const query = createPublicClient().rpc('get_public_tournament_intro_v1', { p_slug: slug });
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw new Error('無法載入賽事介紹。', { cause: error });
  return parsePublicIntro(data);
}

export const readPublicIntro = cache((slug: string) => readIntro(slug));

export async function readPublicIntroPath(slug: string, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) return null;
  const intro = await withAbortTimeout(
    (deadline) => readIntro(slug, signal ? AbortSignal.any([signal, deadline]) : deadline),
    PUBLIC_SECONDARY_READ_TIMEOUT_MS,
    'intro',
  ).catch(() => null);
  return intro !== null && !('redirect' in intro) ? introPath(intro.code) : null;
}

/** 比分快照專用，只查同一賽事與現碼的公開介紹入口。 */
export async function readPublicBoardIntroPath(tournamentId: string, slug: string): Promise<string | null> {
  return withAbortTimeout(async (signal) => {
    const { data, error } = await createPublicClient().rpc('get_public_tournament_intro_path_v1', {
      p_tournament_id: tournamentId,
      p_slug: slug,
    }).abortSignal(signal);
    if (error) throw new Error('無法載入賽事介紹入口。');
    return data;
  }, PUBLIC_SECONDARY_READ_TIMEOUT_MS, 'intro path');
}

export async function listPublicIntroCodes(): Promise<{ code: string; updatedAt: string }[]> {
  const { data, error } = await createPublicClient().rpc('list_public_intro_codes_v1');
  if (error) throw new Error('無法載入網站地圖。', { cause: error });
  if (!Array.isArray(data)) throw new Error('Invalid tournament intro sitemap response');

  return data.slice(0, 50_000).map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item) || !isIntroCode(item.code)
        || typeof item.updatedAt !== 'string' || !Number.isFinite(Date.parse(item.updatedAt))) {
      throw new Error('Invalid tournament intro sitemap item');
    }
    return { code: item.code, updatedAt: item.updatedAt };
  });
}
