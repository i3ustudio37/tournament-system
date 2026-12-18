import { SITE_ORIGIN } from '@/lib/public/site';
import type { MetadataRoute } from 'next';
import { listPublicIntroCodes } from '@/lib/public/intro-read';
import { introUrl } from '@/lib/intro/model';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!SITE_ORIGIN) return [];
  return (await listPublicIntroCodes()).map(({ code, updatedAt }) => ({ url: introUrl(code), lastModified: updatedAt }));
}
