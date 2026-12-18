import { introMedia, missingIntroMedia } from '@/lib/intro/asset-gateway';
import { isIntroAssetId } from '@/lib/intro/content';
import { isIntroCode } from '@/lib/intro/model';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string; assetId: string }> }) {
  const { slug, assetId } = await params;
  return isIntroCode(slug) && isIntroAssetId(assetId)
    ? introMedia('public-media', { 'x-intro-slug': slug, 'x-intro-asset': assetId.toLowerCase() })
    : missingIntroMedia();
}
