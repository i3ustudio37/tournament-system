import type { MetadataRoute } from 'next';
import { SITE_ORIGIN } from '@/lib/public/site';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/', disallow: ['/t/', '/board/', '/login'] }, ...(SITE_ORIGIN && { sitemap: `${SITE_ORIGIN}/sitemap.xml` }) };
}
