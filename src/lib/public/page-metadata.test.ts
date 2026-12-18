import { beforeEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({
  getPublicTournament: vi.fn(),
  readPublicBoard: vi.fn(),
}));

const rules = vi.hoisted(() => ({ readPublicRules: vi.fn() }));
const page = vi.hoisted(() => ({ readPublicPage: vi.fn() }));

vi.mock('@/lib/public/read', () => read);
vi.mock('@/lib/public/rules', () => rules);
vi.mock('@/lib/public/page-data', () => page);
vi.mock('@/lib/public/intro-read', () => ({ readPublicIntroPath: vi.fn() }));
vi.mock('@/app/p/[slug]/LiveStatus', () => ({ LiveStatus: () => null }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND'); },
  useSearchParams: () => null,
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));

import { generateMetadata, viewport } from '@/app/p/[slug]/page';
import { metadata as notFoundMetadata } from '@/app/p/[slug]/not-found';

const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

describe('public board metadata', () => {
  beforeEach(() => {
    read.getPublicTournament.mockReset();
    rules.readPublicRules.mockReset();
    rules.readPublicRules.mockResolvedValue(null);
  });

  it('stays noindex, nofollow for a published tournament with the five tabs', async () => {
    read.getPublicTournament.mockResolvedValue({ name: '秋季公開賽' });

    const metadata = await generateMetadata(params('autumn-cup'));

    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.title).toBe('秋季公開賽 · 賽況');
  });

  it('stays noindex, nofollow with the generic title for an unknown or failing slug', async () => {
    read.getPublicTournament.mockResolvedValueOnce(null);
    expect((await generateMetadata(params('missing-cup'))).robots).toEqual({ index: false, follow: false });

    read.getPublicTournament.mockRejectedValueOnce(new Error('offline'));
    const failed = await generateMetadata(params('broken-cup'));
    expect(failed.robots).toEqual({ index: false, follow: false });
    expect(failed.title).toBe('賽況 · 賽事資訊');
  });

  it('#14: names the rules (tournament name only) for an unpublished tournament with public rules', async () => {
    read.getPublicTournament.mockResolvedValue(null);
    rules.readPublicRules.mockResolvedValue({ name: '秋季公開賽', rendered: { chapters: [{ body: '不應出現在標題' }] } });

    const metadata = await generateMetadata(params('autumn-cup'));

    expect(metadata.title).toBe('秋季公開賽 · 競賽規程');
    expect(metadata.description).toBe('秋季公開賽 競賽規程');
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(JSON.stringify(metadata)).not.toContain('不應出現');
  });

  it('#14: a published tournament keeps the board title and does not ask for the rules', async () => {
    read.getPublicTournament.mockResolvedValue({ name: '秋季公開賽' });

    const metadata = await generateMetadata(params('autumn-cup'));

    expect(metadata.description).toBe('秋季公開賽 的公開賽程表、賽程圖、排名與最終名次。');
    expect(rules.readPublicRules).not.toHaveBeenCalled();
  });

  it('#14: falls back to the generic title when the rules read fails too', async () => {
    read.getPublicTournament.mockResolvedValue(null);
    rules.readPublicRules.mockRejectedValue(new Error('offline'));

    const metadata = await generateMetadata(params('broken-cup'));

    expect(metadata.title).toBe('賽況 · 賽事資訊');
    expect(metadata.description).toBeUndefined();
  });

  it('keeps the not-found page noindex too', () => {
    expect(notFoundMetadata.robots).toEqual({ index: false, follow: false });
  });

  it('extends the page under the home indicator so the bottom tabs can use the safe area', () => {
    expect(viewport).toEqual({ viewportFit: 'cover' });
  });
});
