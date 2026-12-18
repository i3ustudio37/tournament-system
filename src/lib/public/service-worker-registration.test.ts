import { readFileSync, readdirSync } from 'node:fs';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../../../next.config';
import { version } from '../../../package.json';

const client = vi.hoisted(() => ({ effects: [] as (() => void)[], user: null as null | { id: string; email: string } }));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useEffect: (effect: () => void) => { client.effects.push(effect); },
}));
vi.mock('@/lib/supabase/auth', () => ({ getCurrentUser: async () => client.user }));
vi.mock('@/lib/tournaments/queries', () => ({ listTournaments: vi.fn() }));
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }));
vi.mock('@/ds', () => ({ Button: 'button', Icon: 'span' }));
vi.mock('@/components/AppIdentity', () => ({ AppIdentity: 'div', BrandFooter: 'footer' }));
vi.mock('@/components/Skeleton', () => ({ Skeleton: 'div' }));
vi.mock('@/components/ThemeToggle', () => ({ ThemeToggle: 'button' }));
vi.mock('@/app/(app)/TournamentRow', () => ({ TournamentList: 'div' }));
vi.mock('@/app/_home/WatchPanel', () => ({ WatchPanel: 'section' }));

import HomePage from '@/app/page';
import PublicViewerLayout from '@/app/p/layout';
import { ViewerServiceWorker } from '@/app/_viewer/ViewerServiceWorker';

beforeEach(() => {
  client.effects = []; client.user = null;
  vi.stubEnv('NEXT_PUBLIC_APP_VERSION', String(nextConfig.env!.NEXT_PUBLIC_APP_VERSION));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function registrations(node: ReactNode): number {
  if (Array.isArray(node)) return node.reduce<number>((count, child) => count + registrations(child), 0);
  if (!isValidElement<{ children?: ReactNode }>(node)) return 0;
  return (node.type === ViewerServiceWorker ? 1 : 0) + registrations(node.props.children);
}

describe('S4 viewer service worker registration', () => {
  it('registers on mount with the package version and root scope, rendering no UI', () => {
    const register = vi.fn().mockResolvedValue({}); vi.stubGlobal('navigator', { serviceWorker: { register } });
    expect(renderToStaticMarkup(createElement(ViewerServiceWorker))).toBe('');
    expect(register).not.toHaveBeenCalled();
    client.effects.forEach((effect) => effect());
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js?v=' + version, { scope: '/' });
  });

  it('silently skips browsers without service workers', () => {
    vi.stubGlobal('navigator', {});
    renderToStaticMarkup(createElement(ViewerServiceWorker));
    expect(() => client.effects.forEach((effect) => effect())).not.toThrow();
  });

  it('handles registration rejection without an unhandled promise', async () => {
    const rejection = vi.fn(); const promise = Promise.reject(new Error('Registration unavailable'));
    const catchSpy = vi.spyOn(promise, 'catch');
    vi.stubGlobal('navigator', { serviceWorker: { register: () => promise } });
    renderToStaticMarkup(createElement(ViewerServiceWorker));
    client.effects.forEach((effect) => effect());
    expect(catchSpy).toHaveBeenCalledOnce();
    await promise.catch(rejection);
    expect(rejection).toHaveBeenCalledOnce();
  });

  it.each([
    [false, undefined, 1], [false, 'watch', 1], [false, 'login', 0],
    [true, undefined, 0], [true, 'watch', 1], [true, 'mine', 0], [true, 'login', 0],
  ] as const)('homepage loggedIn=%s tab=%s renders %i registrations', async (loggedIn, tab, count) => {
    client.user = loggedIn ? { id: 'owner', email: 'owner@example.com' } : null;
    if (!loggedIn && tab === 'login') {
      await expect(HomePage({ searchParams: Promise.resolve({ tab }) })).rejects.toThrow('NEXT_REDIRECT');
      return;
    }
    const page = await HomePage({ searchParams: Promise.resolve({ tab }) });
    expect(registrations(page)).toBe(count);
  });

  it('registers throughout /p/* through its layout and preserves the page', () => {
    const page = createElement('div', null, '公開觀眾頁');
    const layout = PublicViewerLayout({ children: page });
    expect(registrations(layout)).toBe(1);
    expect(layout.props.children).toContain(page);
  });

  it('mounts only in the watch homepage and public layout, excluding organizer previews and backend', () => {
    const root = new URL('../../app/', import.meta.url);
    function mountingFiles(directory: URL, prefix = ''): string[] {
      return readdirSync(directory, { withFileTypes: true }).flatMap((entry): string[] => {
        const relative = prefix + entry.name;
        if (entry.isDirectory()) return mountingFiles(new URL(entry.name + '/', directory), relative + '/');
        if (!entry.name.endsWith('.tsx')) return [];
        return /<ViewerServiceWorker\b/.test(readFileSync(new URL(entry.name, directory), 'utf8')) ? [relative] : [];
      });
    }
    expect(mountingFiles(root).sort()).toEqual(['p/layout.tsx', 'page.tsx']);
  });
});

describe('S4 Next config', () => {
  it('provides the package version to the registration client', () => {
    expect(nextConfig.env?.NEXT_PUBLIC_APP_VERSION).toBe(version);
  });

  it('sets all three SW headers and preserves the existing global headers', async () => {
    const rules = await nextConfig.headers!();
    expect(rules.find((rule) => rule.source === '/sw.js')?.headers).toEqual(expect.arrayContaining([
      { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
      { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
      { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
    ]));
    expect(rules.find((rule) => rule.source === '/(.*)')?.headers).toEqual([
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
    ]);
  });
});
