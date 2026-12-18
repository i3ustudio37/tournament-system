import { afterEach, expect, it, vi } from 'vitest';
import { alignmentFixture } from '@/app/style-check/web-align/fixture';
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('404'); } }));
afterEach(() => vi.unstubAllEnvs());
it('never serves the alignment fixture in production', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const { default: Page } = await import('@/app/style-check/web-align/page');
  await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('404');
});
it('includes a complete podium and more than one stage in the alignment data', () => {
  const snapshot = alignmentFixture();
  expect(snapshot.results.overallPlacements?.find(entry => entry.divisionId === 'align-div-1')?.complete).toBe(true);
  expect(snapshot.matches.length).toBeGreaterThan(100);
  expect(snapshot.stages.filter(stage => stage.divisionId === 'align-div-5')).toHaveLength(2);
});
