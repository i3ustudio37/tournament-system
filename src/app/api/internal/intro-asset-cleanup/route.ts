import { drainIntroAssetDeletes, secretMatches } from '@/lib/intro/asset-gateway';
import { introUploadResult } from '@/lib/intro/asset-request';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !secretMatches(request.headers.get('Authorization'), `Bearer ${secret}`)) {
    return introUploadResult({ code: 'unauthorized' }, 401);
  }
  const counts = await drainIntroAssetDeletes();
  return counts ? introUploadResult(counts) : introUploadResult({ code: 'unavailable' }, 503);
}
