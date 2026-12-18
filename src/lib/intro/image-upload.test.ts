import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { staticIntroImageMime } from './image-format';
import { normalizeIntroImage, readIntroImage } from './image-upload';

vi.mock('server-only', () => ({}));

describe('intro image intake', () => {
  it('enforces streaming maximum without trusting the length header', async () => {
    const readable = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); controller.close(); } });
    const request = new Response(readable, { headers: { 'Content-Length': '2' } });
    await expect(readIntroImage(request as unknown as Request)).rejects.toMatchObject({ code: 'size' });
  });
  it('normalizes orientation and strips GPS/EXIF and XMP during reencoding', async () => {
    const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>';
    const jpg = await sharp({ create: { width: 1820, height: 92, channels: 3, background: 'red' } })
      .withMetadata({ orientation: 6, exif: { IFD3: { GPSLatitudeRef: 'N', GPSLongitudeRef: 'E' } } }).withXmp(xmp).jpeg().toBuffer();
    const original = await sharp(jpg).metadata();
    expect(original.orientation).toBe(6);
    expect(original.exif).toBeDefined();
    const result = await normalizeIntroImage(jpg, 'image/jpeg');
    const metadata = await sharp(result.data).metadata();
    expect(result.height).toBe(1600);
    expect(result.width).toBeLessThan(100);
    expect(metadata.orientation).toBeUndefined();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(metadata.iptc).toBeUndefined();
  });
  it('rejects MIME mismatch, oversized dimensions, fake JPEG and animated headers', async () => {
    const png = await sharp({ create: { width: 4097, height: 5, channels: 3, background: 'red' } }).png().toBuffer();
    await expect(normalizeIntroImage(png, 'image/png')).rejects.toMatchObject({ code: 'dimensions' });
    await expect(normalizeIntroImage(png, 'image/jpeg')).rejects.toMatchObject({ code: 'format' });
    await expect(normalizeIntroImage(Buffer.from([255, 216, 255, 4]), 'image/jpeg')).rejects.toMatchObject({ code: 'format' });
    const animated = Buffer.from(png);
    const data = animated.indexOf('IDAT');
    animated.write('acTL', data);
    expect(staticIntroImageMime(animated)).toBeNull();
    expect(staticIntroImageMime(new Uint8Array(Buffer.from('RIFF0000WEBPANIM0000')))).toBeNull();
  });
  it('rejects a third decoding job while two native jobs hold their slots', async () => {
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'red' } }).png().toBuffer();
    const a = normalizeIntroImage(png, 'image/png');
    const b = normalizeIntroImage(png, 'image/png');
    await expect(normalizeIntroImage(png, 'image/png')).rejects.toMatchObject({ code: 'busy' });
    await expect(Promise.all([a, b])).resolves.toHaveLength(2);
    await expect(normalizeIntroImage(png, 'image/png')).resolves.toMatchObject({ mime: 'image/png' });
  });
});
