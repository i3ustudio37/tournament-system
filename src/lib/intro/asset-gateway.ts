import 'server-only';

import { timingSafeEqual } from 'node:crypto';
import { after } from 'next/server';
import { supabaseEnv } from '@/lib/supabase/env';
import { isIntroImageMime } from './content';

export function secretMatches(value: string | null, expected: string | undefined): boolean {
  if (value === null || !expected) return false;
  const actualBytes = Buffer.from(value);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

type GatewayOperation = 'reserve' | 'upload' | 'owner-media' | 'public-media' | 'public-og' | 'drain';

export async function introAssetGateway(operation: GatewayOperation, fields: Record<string, string> = {}, body?: Uint8Array<ArrayBuffer>) {
  const secret = operation === 'drain' ? process.env.INTRO_ASSET_CLEANUP_SECRET : process.env.INTRO_ASSET_GATEWAY_SECRET;
  if (!secret) throw new Error('intro_gateway_unavailable');
  const url = new URL('/functions/v1/intro-assets', supabaseEnv().url);
  const headers = new Headers({ 'x-intro-action': operation, 'x-intro-secret': secret });
  for (const [key, value] of Object.entries(fields)) headers.set(key, value);
  const timeout = operation === 'public-og' ? 5_000 : 30_000;
  return fetch(url, { method: 'POST', headers, body, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout) });
}

export async function drainIntroAssetDeletes(): Promise<{ claimed: number; confirmed: number } | null> {
  try {
    const response = await introAssetGateway('drain');
    if (response.ok) {
      const result = await response.json();
      if (Number.isInteger(result.claimed) && Number.isInteger(result.confirmed)) return result;
    }
  } catch { /* The next scheduled run retries the durable queue. */ }
  console.warn('intro_cleanup_unavailable');
  return null;
}

const mediaHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export function missingIntroMedia(): Response {
  return new Response(null, { status: 404, headers: mediaHeaders });
}

export async function introMedia(operation: 'owner-media' | 'public-media', fields: Record<string, string>): Promise<Response> {
  try {
    const response = await introAssetGateway(operation, fields);
    const contentType = response.headers.get('Content-Type');
    if (response.ok && isIntroImageMime(contentType) && response.body) {
      return new Response(response.body, { headers: { ...mediaHeaders, 'Content-Type': contentType } });
    }
    await response.body?.cancel();
  } catch { /* Media failures have the same response as a missing asset. */ }
  return missingIntroMedia();
}

export function scheduleIntroAssetCleanup(): void {
  if (process.env.INTRO_ASSET_CLEANUP_SECRET) after(drainIntroAssetDeletes);
}
