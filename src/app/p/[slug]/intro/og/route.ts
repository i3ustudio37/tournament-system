import { introAssetGateway, missingIntroMedia } from '@/lib/intro/asset-gateway';
import { isIntroImageMime } from '@/lib/intro/content';
import { composeDefaultHero, composeHeroImage } from '@/lib/intro/hero-image';
import { readIntroImage } from '@/lib/intro/image-upload';
import { isIntroCode } from '@/lib/intro/model';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function parseDefault(bytes: Buffer) {
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  if (!value || typeof value !== 'object' || !('name' in value) || typeof value.name !== 'string'
      || value.name.length === 0 || [...value.name].length > 120
      || !('dates' in value) || !Array.isArray(value.dates)
      || !value.dates.every((date: unknown) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
    throw new Error('invalid_intro_og_projection');
  }
  return { name: value.name, dates: value.dates as string[] };
}

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isIntroCode(slug)) return missingIntroMedia();
  try {
    const upstream = await introAssetGateway('public-og', { 'x-intro-slug': slug });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      if (upstream.status === 404) return missingIntroMedia();
      return new Response(null, { status: 503, headers });
    }
    const mime = upstream.headers.get('Content-Type');
    let image: Buffer;
    if (isIntroImageMime(mime)) {
      image = await composeHeroImage(await readIntroImage(upstream), mime);
    } else if (mime?.split(';')[0] === 'application/json') {
      const { name, dates } = parseDefault(await readIntroImage(upstream));
      image = await composeDefaultHero(name, dates);
    } else {
      await upstream.body?.cancel();
      return new Response(null, { status: 503, headers });
    }
    return new Response(Uint8Array.from(image), { headers: { ...headers, 'Content-Type': 'image/png' } });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
