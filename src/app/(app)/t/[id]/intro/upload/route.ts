import { introAssetGateway } from '@/lib/intro/asset-gateway';
import { authorizedIntroRequest, introUploadResult, sameIntroOrigin } from '@/lib/intro/asset-request';
import { isIntroAssetId } from '@/lib/intro/content';
import { IntroImageError, normalizeIntroImage, readIntroImage } from '@/lib/intro/image-upload';

export const runtime = 'nodejs';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameIntroOrigin(request)) return introUploadResult({ code: 'forbidden' }, 403);
  const assetId = request.headers.get('x-intro-asset');
  const batchId = request.headers.get('x-intro-batch');
  const declared = request.headers.get('Content-Type');
  const extension = request.headers.get('x-intro-extension');
  if (!isIntroAssetId(assetId) || !isIntroAssetId(batchId)) return introUploadResult({ code: 'invalid' }, 400);
  try {
    const owner = await authorizedIntroRequest((await params).id);
    if (!owner) return introUploadResult({ code: 'not_owner' }, 404);
    if ((declared === 'image/jpeg' && extension !== 'jpg' && extension !== 'jpeg')
      || (declared !== 'image/jpeg' && declared !== `image/${extension}`)) return introUploadResult({ code: 'format' }, 400);
    const image = await normalizeIntroImage(await readIntroImage(request), declared);
    const result = await introAssetGateway('upload', {
      'x-intro-event': owner.id, 'x-intro-user-token': owner.token,
      'x-intro-asset': assetId.toLowerCase(), 'x-intro-batch': batchId.toLowerCase(),
      'Content-Type': image.mime, 'x-intro-width': String(image.width), 'x-intro-height': String(image.height),
    }, image.data);
    return introUploadResult(await result.json(), result.status);
  } catch (error) {
    if (error instanceof IntroImageError) return introUploadResult({ code: error.code }, error.code === 'busy' ? 503 : 400);
    return introUploadResult({ code: 'unavailable' }, 503);
  }
}
