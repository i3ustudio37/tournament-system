import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/public/page-data', () => ({ readPublicPage: vi.fn() }));
vi.mock('@/lib/public/read', () => ({ getPublicTournament: vi.fn() }));
vi.mock('@/lib/public/rules', () => ({ readPublicRules: vi.fn() }));

import PublicBoardPage, { generateMetadata as boardMetadata } from '@/app/p/[slug]/page';
import PublicRulesPage, { generateMetadata as rulesMetadata } from '@/app/p/[slug]/rules/page';
import { readPublicPage } from '@/lib/public/page-data';
import { getPublicTournament } from '@/lib/public/read';
import { readPublicRules } from '@/lib/public/rules';

import { lowercasePublicPath } from './slug-case';

/** `redirect()` throws a NEXT_REDIRECT error whose digest carries the target. */
async function redirectTarget(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const digest = (error as { digest?: string }).digest ?? '';
    const [kind, , url] = digest.split(';');
    if (kind === 'NEXT_REDIRECT') return url;
    throw error;
  }
  throw new Error('did not redirect');
}

describe('lowercasePublicPath', () => {
  it('is null for an already-lowercase slug, and a lowercase path otherwise', () => {
    expect(lowercasePublicPath('2026-open-k3m9px')).toBeNull();
    expect(lowercasePublicPath('2026-OPEN-K3M9PX')).toBe('/p/2026-open-k3m9px');
    expect(lowercasePublicPath('2026-OPEN-K3M9PX', '/rules')).toBe('/p/2026-open-k3m9px/rules');
  });
});

describe('#54: uppercase slug redirects before any database read', () => {
  beforeEach(() => {
    vi.mocked(readPublicPage).mockReset();
    vi.mocked(getPublicTournament).mockReset();
    vi.mocked(readPublicRules).mockReset();
  });

  const params = (slug: string) => Promise.resolve({ slug });

  it('/p/[slug]: page and generateMetadata redirect without reading; any code looks the same', async () => {
    const searchParams = Promise.resolve({});

    for (const slug of ['ABCDEF', '0921-S788JR']) {
      expect(await redirectTarget(() => PublicBoardPage({ params: params(slug), searchParams }))).toBe(
        `/p/${slug.toLowerCase()}`,
      );
      expect(await redirectTarget(() => boardMetadata({ params: params(slug) }))).toBe(`/p/${slug.toLowerCase()}`);
    }

    expect(readPublicPage).not.toHaveBeenCalled();
    expect(getPublicTournament).not.toHaveBeenCalled();
    expect(readPublicRules).not.toHaveBeenCalled();
  });

  it('/p/[slug]/rules: page and generateMetadata redirect without reading', async () => {
    expect(await redirectTarget(() => PublicRulesPage({ params: params('ABCDEF') }))).toBe('/p/abcdef/rules');
    expect(await redirectTarget(() => rulesMetadata({ params: params('ABCDEF') }))).toBe('/p/abcdef/rules');
    expect(readPublicRules).not.toHaveBeenCalled();
  });

  it('a lowercase slug still reads', async () => {
    vi.mocked(getPublicTournament).mockResolvedValue(null as never);
    vi.mocked(readPublicRules).mockResolvedValue(null as never);

    await boardMetadata({ params: params('abcdef') });

    expect(getPublicTournament).toHaveBeenCalledWith('abcdef');
  });
});
