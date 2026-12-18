import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/public/intro-read', () => ({
  listPublicIntroCodes: () => [{ code: 'abc123', updatedAt: '2026-01-01' }],
  readPublicIntro: () => ({ code: 'abc123', name: '測試', indexable: true }),
}));
vi.mock('@/app/p/[slug]/intro/IntroPageContent', () => ({ IntroPageContent: () => null }));
vi.mock('@/app/p/[slug]/phone/device', () => ({ useIsIphone: () => true }));
vi.mock('@/app/p/[slug]/phone/AppearanceCards', () => ({ AppearanceCards: () => null }));
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: () => ({ id: 'owner' }) }));
vi.mock('@/lib/preparation-data', () => ({
  loadPreparationData: () => ({
    snapshot: {
      tournament: { id: 'demo', name: '測試', isPublic: true },
      schedule: { divisions: [], days: [], courts: [] },
      teams: [], stages: [], matches: [],
    },
    readiness: { divisions: [] },
  }),
}));
vi.mock('@/lib/teams/roster-confirmation', () => ({ readRosterConfirmations: () => ({ readable: true }) }));
vi.mock('@/lib/stages/schedule-rail', () => ({ scheduleAllRail: () => null }));
vi.mock('@/app/(app)/t/[id]/schedule-step/overview-data', () => ({
  loadScheduleDrawSnapshots: () => ({}),
  loadScheduleOverview: () => ({ divisions: [] }),
}));
vi.mock('@/app/(app)/t/[id]/OrganizerFlowShell', () => ({
  OrganizerFlowShell: ({ children }: { children: ReactNode }) => children,
}));

afterEach(() => {
  vi.doUnmock('@/lib/deployment');
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function configure(enabled: boolean, mode: 'production' | 'development' = 'production') {
  const previous = process.env.NODE_ENV;
  vi.stubEnv('NODE_ENV', mode);
  vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', enabled ? 'https://events.example.org' : '');
  vi.stubEnv('NEXT_PUBLIC_LEGACY_ORIGIN', enabled ? 'https://old.example.org' : '');
  vi.stubEnv('NEXT_PUBLIC_APP_STORE_URL', enabled ? 'https://store.example.org/app' : '');
  vi.stubEnv('NEXT_PUBLIC_CONTACT_EMAIL', enabled ? 'report@example.org' : '');
  const config = await vi.importActual<typeof import('./deployment')>('./deployment');
  vi.stubEnv('NODE_ENV', previous);
  vi.doMock('@/lib/deployment', () => config);
}

it.each([false, true])('server output with site configured: %s', async enabled => {
  await configure(enabled);
  const { default: robots } = await import('@/app/robots');
  const { default: sitemap } = await import('@/app/sitemap');
  const { generateMetadata } = await import('@/app/p/[slug]/intro/page');
  const { default: config } = await import('@/../next.config');
  const { clientOrigin } = await import('@/lib/public/site');
  const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'abc123' }) });
  const redirects = await config.redirects!();
  expect(metadata.title).toContain('測試');
  if (enabled) {
    expect(clientOrigin()).toBe('https://events.example.org');
    expect(robots().sitemap).toBe('https://events.example.org/sitemap.xml');
    expect(await sitemap()).toEqual([{ url: 'https://events.example.org/p/abc123/intro', lastModified: '2026-01-01' }]);
    expect(metadata.alternates?.canonical).toBe('https://events.example.org/p/abc123/intro');
    expect(metadata.openGraph?.images).toMatchObject([{ url: 'https://events.example.org/p/abc123/intro/og' }]);
    expect(redirects).toMatchObject([{ destination: 'https://events.example.org/:path*' }]);
  } else {
    expect(clientOrigin()).toBe('');
    expect(robots()).not.toHaveProperty('sitemap');
    expect(await sitemap()).toEqual([]);
    expect(metadata.alternates?.canonical).toBeUndefined();
    expect(metadata.openGraph).toBeUndefined();
    expect(metadata.twitter).toBeUndefined();
    expect(redirects).toEqual([]);
  }
});

it.each([false, true])('iPhone settings and announcement links configured: %s', async enabled => {
  await configure(enabled);
  const { SettingsContent } = await import('@/app/p/[slug]/phone/SettingsContent');
  const { AnnouncementList } = await import('@/app/p/[slug]/phone/AnnouncementList');
  const settings = renderToStaticMarkup(createElement(SettingsContent, {
    code: 'abc123', announcements: [], joined: true, onOpenAll: vi.fn(),
  }));
  const list = renderToStaticMarkup(createElement(AnnouncementList, { code: 'abc123', items: [] }));
  expect(settings.includes('下載 App 收通知')).toBe(enabled);
  expect(settings.includes('https://store.example.org/app')).toBe(enabled);
  expect(list.includes('回報')).toBe(enabled);
  expect(list.includes('mailto:report@example.org')).toBe(enabled);
});

it.each([
  ['production', false, true], ['development', false, false], ['production', true, false],
] as const)('workspace warning in %s with origin configured: %s', async (mode, enabled, visible) => {
  await configure(enabled, mode);
  const { default: layout } = await import('@/app/(app)/t/[id]/layout');
  const html = renderToStaticMarkup(await layout({
    params: Promise.resolve({ id: '7a1f0c1e-0000-4000-8000-000000000001' }), children: 'workspace',
  }));
  expect(html).toContain('workspace');
  expect(html.includes('尚未設定站台網址')).toBe(visible);
});
