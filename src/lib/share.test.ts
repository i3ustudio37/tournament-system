// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it.each([true, false])('uses configured sharing and attribution when enabled: %s', async enabled => {
  const site = enabled ? 'https://events.example.org' : '';
  const store = enabled ? 'https://store.example.org/app' : '';
  vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', site);
  vi.stubEnv('NEXT_PUBLIC_APP_STORE_URL', store);
  vi.stubEnv('NEXT_PUBLIC_CREDIT', enabled ? 'Example Studio' : '');
  vi.stubEnv('NEXT_PUBLIC_SHOW_LOGO', '');
  vi.stubEnv('NEXT_PUBLIC_LEGACY_ORIGIN', '');
  const config = await vi.importActual<typeof import('./deployment')>('./deployment');
  vi.doMock('@/lib/deployment', () => config);
  const { createAppStoreShare, createIntroShare, createPublicShare } = await import('@/lib/tournaments/share');
  const { tournamentShareUrl } = await import('@/lib/public/share');
  const { BrandFooter } = await import('@/components/AppIdentity');
  const { shareOrigin, SITE_HOSTS } = await import('@/lib/public/site');
  expect(SITE_HOSTS).not.toContain('');
  const origin = site || location.origin;
  expect(shareOrigin(location.origin, 'production')).toBe(origin);
  expect(tournamentShareUrl('abc123')).toBe(origin + '/p/abc123');
  expect(createIntroShare('abc123').svg).toBe(createPublicShare(origin, 'abc123/intro').svg);
  expect(createAppStoreShare()?.url ?? '').toBe(store);
  const { PosterSheet } = await import('@/app/(app)/t/[id]/publish/poster/PosterSheet');
  const poster = renderToStaticMarkup(createElement(PosterSheet, { tournamentId: 'demo', name: '測試', slug: 'abc123', subtitle: '' }));
  expect(poster.includes('aria-label="下載 App"')).toBe(enabled);
  expect(poster.includes('下載 App QR code')).toBe(enabled);
  const footer = renderToStaticMarkup(createElement(BrandFooter));
  if (enabled) expect(footer).toContain('Example Studio');
  else expect(footer).toBe('');
  expect(footer).not.toContain('<img');
});
