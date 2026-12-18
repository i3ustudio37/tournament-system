import 'server-only';

import sharp from 'sharp';
import { INTRO_IMAGE_BYTES, INTRO_IMAGE_SIDE, type IntroImageMime } from './content';
import { staticIntroImageMime } from './image-format';

const inputSide = 4096;
const pixels = inputSide ** 2;
const format = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' } as const;
let decoding = 0;

export class IntroImageError extends Error {
  constructor(readonly code: 'size' | 'format' | 'dimensions' | 'busy' | 'decode_timeout') { super(code); }
}

export async function readIntroImage(request: Pick<Request, 'body' | 'headers'>): Promise<Buffer<ArrayBuffer>> {
  const length = request.headers.get('Content-Length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > INTRO_IMAGE_BYTES)) throw new IntroImageError('size');
  const reader = request.body?.getReader();
  if (!reader) throw new IntroImageError('format');
  const output = Buffer.alloc(INTRO_IMAGE_BYTES);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > INTRO_IMAGE_BYTES) {
        await reader.cancel();
        throw new IntroImageError('size');
      }
      output.set(value, offset);
      offset += value.byteLength;
    }
    return output.subarray(0, offset);
  } finally {
    reader.releaseLock();
  }
}

async function reencode(input: Buffer, mime: IntroImageMime) {
  const pipeline = sharp(input, { limitInputPixels: pixels, failOn: 'warning', animated: false });
  const metadata = await pipeline.metadata();
  if (metadata.format !== format[mime] || (metadata.pages ?? 1) !== 1) throw new IntroImageError('format');
  if (!metadata.width || !metadata.height || metadata.width > inputSide || metadata.height > inputSide
    || metadata.width * metadata.height > pixels) throw new IntroImageError('dimensions');
  const resized = pipeline.autoOrient().resize({ width: INTRO_IMAGE_SIDE, height: INTRO_IMAGE_SIDE, fit: 'inside', withoutEnlargement: true });
  const encoded = mime === 'image/jpeg' ? resized.jpeg({ quality: 85 })
    : mime === 'image/webp' ? resized.webp({ quality: 85 }) : resized.png({ compressionLevel: 9 });
  const { data, info } = await encoded.timeout({ seconds: 5 }).toBuffer({ resolveWithObject: true });
  if (data.byteLength > INTRO_IMAGE_BYTES) throw new IntroImageError('size');
  return { data: Uint8Array.from(data), mime, width: info.width, height: info.height };
}

export async function normalizeIntroImage(input: Buffer, declared: string | null) {
  if (input.byteLength > INTRO_IMAGE_BYTES) throw new IntroImageError('size');
  const mime = staticIntroImageMime(input);
  if (!mime || declared !== mime) throw new IntroImageError('format');
  return withIntroImageSlot(() => reencode(input, mime));
}

export async function withIntroImageSlot<T>(decode: () => Promise<T>): Promise<T> {
  if (decoding >= 2) throw new IntroImageError('busy');
  decoding++;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const work = Promise.resolve().then(decode).catch((error: unknown) => {
    if (error instanceof IntroImageError) throw error;
    const message = error instanceof Error ? error.message : '';
    throw new IntroImageError(message.includes('pixel limit') ? 'dimensions' : /timeout/i.test(message) ? 'decode_timeout' : 'format');
  }).finally(() => { decoding--; });
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new IntroImageError('decode_timeout')), 5000);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timeout);
  }
}
