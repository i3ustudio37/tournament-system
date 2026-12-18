import { introMedia, missingIntroMedia } from '@/lib/intro/asset-gateway';
import { authorizedIntroRequest } from '@/lib/intro/asset-request';
import { isIntroAssetId } from '@/lib/intro/content';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id, assetId } = await params;
  if (!isIntroAssetId(assetId)) return missingIntroMedia();
  try {
    const owner = await authorizedIntroRequest(id);
    return owner ? introMedia('owner-media', {
      'x-intro-event': owner.id, 'x-intro-user-token': owner.token, 'x-intro-asset': assetId.toLowerCase(),
    }) : missingIntroMedia();
  } catch {
    return missingIntroMedia();
  }
}
