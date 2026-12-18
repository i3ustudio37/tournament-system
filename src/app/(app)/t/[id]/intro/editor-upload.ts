import { INTRO_IMAGE_BYTES, INTRO_IMAGE_SIDE, isIntroAssetId } from '@/lib/intro/content';
import { staticIntroImageMime } from '@/lib/intro/image-format';

export const uploadMessages: Record<string, string> = {
  full: '已達 20 張上限，請先刪除其他圖片', size: '縮小後仍超過 1 MB',
  format: '請選擇靜態 JPG、PNG 或 WebP 圖片', dimensions: '原圖每邊最多 4096 像素',
  busy: '目前正在處理其他圖片，請稍後再試', decode_timeout: '圖片處理逾時，請重試',
};

export async function resizeIntroFile(file: File): Promise<{ body: Blob; extension: string }> {
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  const mime = staticIntroImageMime(new Uint8Array(await file.arrayBuffer()));
  const expected = extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : `image/${extension}`;
  if (!mime || mime !== expected || (file.type && mime !== file.type)) throw new Error('format');
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new Error('format'); });
  try {
    const side = Math.max(image.width, image.height);
    if (side > 4096) throw new Error('dimensions');
    if (side <= INTRO_IMAGE_SIDE && file.size <= INTRO_IMAGE_BYTES && file.type === mime) return { body: file, extension };
    const ratio = Math.min(1, INTRO_IMAGE_SIDE / side);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('format');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.86, 0.7, 0.55]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
      if (blob && blob.type === mime && blob.size <= INTRO_IMAGE_BYTES) return { body: blob, extension };
      if (mime === 'image/png') break;
    }
    throw new Error('size');
  } finally {
    image.close();
  }
}

export async function introUploadRequest(path: string, headers: Record<string, string>) {
  const response = await fetch(path, { method: 'POST', headers, cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.code ?? 'unavailable');
  return result as { assetId?: string; count?: number };
}

export function sendIntroImage(path: string, assetId: string, body: Blob, extension: string, progress: (percent: number) => void) {
  const request = new XMLHttpRequest();
  const result = new Promise<{ assetId: string; count: number }>((done, fail) => {
    request.open('POST', path);
    request.responseType = 'json';
    request.timeout = 35_000;
    request.setRequestHeader('Content-Type', body.type);
    request.setRequestHeader('x-intro-extension', extension);
    request.setRequestHeader('x-intro-asset', assetId);
    request.setRequestHeader('x-intro-batch', crypto.randomUUID());
    request.upload.onprogress = ({ loaded, lengthComputable, total }) => {
      if (lengthComputable) progress(Math.min(99, Math.round(loaded / total * 100)));
    };
    request.onload = () => {
      const response = request.response;
      if (request.status === 200 && isIntroAssetId(response?.assetId) && Number.isInteger(response.count)) done(response);
      else fail(new Error(response?.code ?? 'unavailable'));
    };
    request.onerror = request.ontimeout = request.onabort = () => fail(new Error('unavailable'));
    request.send(body);
  });
  return { result, abort: () => request.abort() };
}
