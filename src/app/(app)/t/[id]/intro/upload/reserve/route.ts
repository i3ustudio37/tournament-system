import { introAssetGateway } from '@/lib/intro/asset-gateway';
import { authorizedIntroRequest, introUploadResult, sameIntroOrigin } from '@/lib/intro/asset-request';
import { isIntroAssetId } from '@/lib/intro/content';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameIntroOrigin(request)) return introUploadResult({ code: 'forbidden' }, 403);
  const requestId = request.headers.get('x-intro-request');
  if (!isIntroAssetId(requestId)) return introUploadResult({ code: 'invalid' }, 400);
  try {
    const owner = await authorizedIntroRequest((await params).id);
    if (!owner) return introUploadResult({ code: 'not_owner' }, 404);
    const result = await introAssetGateway('reserve', {
      'x-intro-event': owner.id, 'x-intro-user-token': owner.token, 'x-intro-request': requestId.toLowerCase(),
    });
    return introUploadResult(await result.json(), result.status);
  } catch {
    return introUploadResult({ code: 'unavailable' }, 503);
  }
}
