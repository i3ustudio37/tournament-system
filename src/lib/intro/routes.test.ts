import '@/lib/configured-deployment.fixture';
import { SITE_ORIGIN } from '@/lib/public/site';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/public', () => ({
  createPublicClient: () => ({
    rpc: (...args: unknown[]) => {
      const response = rpc(...args);
      return Object.assign(response, { abortSignal: () => response });
    },
  }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('404'); },
  redirect: (path: string) => { throw new Error(`307 ${path}`); },
}));
vi.mock('@/app/p/[slug]/intro/IntroPageContent', () => ({ IntroPageContent: () => null }));

import IntroPage, { dynamic, generateMetadata } from '@/app/p/[slug]/intro/page';
import robots, { dynamic as robotsDynamic } from '@/app/robots';
import sitemap, { dynamic as sitemapDynamic } from '@/app/sitemap';
import { readPublicIntroPath } from '@/lib/public/intro-read';
import { safeRegistrationHref } from '@/lib/rules/registration-draft';

const slug = 'starfield-cup';
const context = (code = slug) => ({ params: Promise.resolve({ slug: code }) });
const intro = { code: slug, name: '星芽盃', venue: null, dates: [], divisionNames: [], units: {}, rulesPublic: false,
  schedulePublished: false, hideAt: '2026-12-21T00:00:00+08:00', indexable: true,
  registration: { opensAt: null, opensImmediately: null, closesAt: null, url: null, entryFee: null,
    contacts: [], phase: 'none', open: false } };

describe('intro routing', () => {
  beforeEach(() => rpc.mockReset());

  it('renders public intro and gives it a fixed canonical URL only when indexable', async () => {
    rpc.mockResolvedValue({ data: intro, error: null });
    await expect(IntroPage(context())).resolves.toMatchObject({ props: { intro } });
    await expect(generateMetadata(context())).resolves.toMatchObject({
      title: '星芽盃 · 賽事介紹', robots: { index: true, follow: true },
      alternates: { canonical: `${SITE_ORIGIN}/p/starfield-cup/intro` },
    });
    rpc.mockResolvedValue({ data: { ...intro, indexable: false }, error: null });
    const metadata = await generateMetadata(context());
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.alternates).toBeUndefined();
  });

  it('normalizes the URL before querying and preserves the intro suffix', async () => {
    await expect(IntroPage(context('STARFIELD-CUP'))).rejects.toThrow('307 /p/starfield-cup/intro');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('temporarily redirects hidden intro to published scores', async () => {
    rpc.mockResolvedValue({ data: { redirect: true, code: slug }, error: null });
    await expect(IntroPage(context())).rejects.toThrow('307 /p/starfield-cup');
    await expect(readPublicIntroPath(slug)).resolves.toBeNull();
  });

  it('uses 404 for a miss and propagates errors only for the intro route', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(IntroPage(context())).rejects.toThrow('404');
    rpc.mockResolvedValue({ data: null, error: { code: '08000' } });
    await expect(IntroPage(context())).rejects.toThrow('無法載入賽事介紹');
    await expect(readPublicIntroPath(slug)).resolves.toBeNull();
    rpc.mockResolvedValue({ data: intro, error: null });
    await expect(readPublicIntroPath(slug)).resolves.toBe('/p/starfield-cup/intro');
  });

  it('lists only codes from the RPC, capped at 50,000, and lets crawlers see public status codes', async () => {
    rpc.mockResolvedValue({ data: [{ code: slug, updatedAt: '2026-11-30T03:00:00Z' }], error: null });
    expect(await sitemap()).toEqual([{ url: `${SITE_ORIGIN}/p/starfield-cup/intro`, lastModified: '2026-11-30T03:00:00Z' }]);
    expect(rpc).toHaveBeenCalledWith('list_public_intro_codes_v1');
    rpc.mockResolvedValue({ data: Array.from({ length: 50_001 }, () => ({ code: slug, updatedAt: '2026-11-30T03:00:00Z' })), error: null });
    expect(await sitemap()).toHaveLength(50_000);
    expect(robots()).toMatchObject({ sitemap: `${SITE_ORIGIN}/sitemap.xml`, rules: { allow: '/' } });
    expect(JSON.stringify(robots())).not.toContain('/p/');
    expect([dynamic, sitemapDynamic, robotsDynamic]).toEqual(Array(3).fill('force-dynamic'));
  });

  it.each([null, 'javascript:alert(1)', 'http://example.test', 'https://user@example.test', 'https://example.test/has space'])(
    'suppresses an invalid registration destination %s', (value) => expect(safeRegistrationHref(value)).toBeNull(),
  );
});
