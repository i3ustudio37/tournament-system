import { scheduleIntroAssetCleanup } from '@/lib/intro/asset-gateway';
import { authorizedIntroRequest, introUploadResult, sameIntroOrigin } from '@/lib/intro/asset-request';
import { isIntroAssetId } from '@/lib/intro/content';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameIntroOrigin(request)) return introUploadResult({ code: 'forbidden' }, 403);
  const assetId = request.headers.get('x-intro-asset');
  if (!isIntroAssetId(assetId)) return introUploadResult({ code: 'invalid' }, 400);
  try {
    const owner = await authorizedIntroRequest((await params).id);
    if (!owner) return introUploadResult({ code: 'not_owner' }, 404);
    const { data, error } = await owner.db.rpc('discard_tournament_intro_asset_v1', { p_tournament_id: owner.id, p_asset_id: assetId });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return introUploadResult({ code: 'unavailable' }, 503);
    if ('code' in data) return introUploadResult(data, 409);
    scheduleIntroAssetCleanup();
    return introUploadResult(data);
  } catch {
    return introUploadResult({ code: 'unavailable' }, 503);
  }
}
