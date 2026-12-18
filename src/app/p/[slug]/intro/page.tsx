import { SITE_ORIGIN } from '@/lib/public/site';
import type { Metadata, Viewport } from 'next';
import { notFound, redirect } from 'next/navigation';
import { introUrl } from '@/lib/intro/model';
import { readPublicIntro } from '@/lib/public/intro-read';
import { redirectToLowercaseSlug } from '@/lib/public/slug-case';
import { IntroPageContent } from './IntroPageContent';

export const dynamic = 'force-dynamic';
export const viewport: Viewport = { viewportFit: 'cover' };

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  redirectToLowercaseSlug(slug, '/intro');
  const intro = await readPublicIntro(slug);
  if (intro === null || 'redirect' in intro) {
    return { title: '賽事介紹 · 賽事資訊', robots: { index: false, follow: false } };
  }
  return {
    title: `${intro.name} · 賽事介紹`,
    robots: { index: intro.indexable, follow: intro.indexable },
    ...(SITE_ORIGIN && {
      openGraph: { images: [{ url: `${introUrl(intro.code)}/og`, width: 1200, height: 628 }] },
      twitter: { card: 'summary_large_image', images: [`${introUrl(intro.code)}/og`] },
      ...(intro.indexable && { alternates: { canonical: introUrl(intro.code) } }),
    }),
  };
}

export default async function IntroPage({ params }: Props) {
  const { slug } = await params;
  redirectToLowercaseSlug(slug, '/intro');
  const intro = await readPublicIntro(slug);
  if (intro === null) notFound();
  if ('redirect' in intro) redirect(`/p/${intro.code}`);
  return <IntroPageContent intro={intro} />;
}
