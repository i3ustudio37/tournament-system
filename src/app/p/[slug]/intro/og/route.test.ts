import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { gateway } = vi.hoisted(() => ({ gateway: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/intro/asset-gateway', () => ({
  introAssetGateway: gateway,
  missingIntroMedia: () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }),
}));

import { GET } from './route';

const code = 'hero-tournament';
const run = (slug = code) => GET(new Request(`https://untrusted.test/p/${slug}/intro/og`), { params: Promise.resolve({ slug }) });

function checkHeaders(response: Response) {
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}

async function readImage(response: Response) {
  expect(response.status).toBe(200);
  checkHeaders(response);
  expect(response.headers.get('content-type')).toBe('image/png');
  const image = sharp(Buffer.from(await response.arrayBuffer()));
  expect(await image.metadata()).toMatchObject({ format: 'png', width: 1200, height: 628 });
  return image;
}

describe('current introduction OG', () => {
  beforeEach(() => { gateway.mockReset(); });

  it('keeps the whole image centered and pads with the artwork background', async () => {
    const png = await sharp({ create: { width: 120, height: 320, channels: 3, background: { r: 26, g: 185, b: 119 } } }).png().toBuffer();
    gateway.mockResolvedValue(new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } }));
    const image = await readImage(await run());
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([26, 26, 25]);
    const middle = (314 * 1200 + 600) * info.channels;
    expect([...data.subarray(middle, middle + 3)]).toEqual([26, 185, 119]);
    expect(gateway).toHaveBeenCalledExactlyOnceWith('public-og', { 'x-intro-slug': code });
  });

  it('renders a long Traditional Chinese title and real nonconsecutive dates using local fonts', async () => {
    const name = `${'全國城市盃滾球公開賽臺灣選手國際交流邀請賽'.repeat(5)} 🥇`;
    const originalFetch = globalThis.fetch;
    const destinations: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith('data:')) return originalFetch(input, init);
      destinations.push(url);
      throw new Error('unexpected network request');
    });
    try {
      gateway.mockResolvedValueOnce(Response.json({ name, dates: ['2026-12-04', '2026-12-05', '2026-12-07'] }));
      const image = await readImage(await run());
      gateway.mockResolvedValueOnce(Response.json({ name, dates: ['2026-12-04', '2026-12-05', '2026-12-06'] }));
      const other = await readImage(await run());
      expect((await image.clone().stats()).isOpaque).toBe(true);
      expect(await image.png().toBuffer()).not.toEqual(await other.png().toBuffer());
      expect(destinations).toEqual([]);
    } finally { fetchSpy.mockRestore(); }
  });

  it.each(['unknown code', 'closed introduction', 'auto-hidden introduction'])('uses the same no-cache 404 for %s', async () => {
    gateway.mockResolvedValue(new Response(null, { status: 404 }));
    const response = await run();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
    checkHeaders(response);
  });

  it('rejects an invalid code without contacting the gateway', async () => {
    expect((await run('BAD-code')).status).toBe(404);
    expect(gateway).not.toHaveBeenCalled();
  });

  it.each(['corrupt bytes', 'oversized stream', 'upstream timeout'])('fails closed for %s', async (failure) => {
    if (failure === 'upstream timeout') gateway.mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    else gateway.mockResolvedValue(new Response(new Uint8Array(failure === 'oversized stream' ? 1048577 : 100), {
      headers: { 'Content-Type': 'image/png' },
    }));
    const response = await run();
    expect(response.status).toBe(503);
    checkHeaders(response);
  });
});
