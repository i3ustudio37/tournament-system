// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/app/page';
import { LoginForm } from '@/app/login/LoginForm';
import { getCurrentUser } from '@/lib/supabase/auth';

vi.mock('@/app/login/actions', () => ({
  signOut: vi.fn(),
}));
vi.mock('@/lib/supabase/auth', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/tournaments/queries', () => ({ listTournaments: vi.fn(async () => []) }));
vi.mock('@/lib/supabase/client', () => ({ createClient: vi.fn() }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...await importOriginal<typeof import('next/navigation')>(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', async () => {
  const { createElement: h } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => h('a', { href, ...props }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = (path: string) => readFileSync(join(process.cwd(), 'src/app', path), 'utf8');

async function renderHome(searchParams: Record<string, string>) {
  return renderToStaticMarkup(await HomePage({ searchParams: Promise.resolve(searchParams) }));
}

let root: Root | null = null;
let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCurrentUser).mockResolvedValue(null);
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
  vi.unstubAllGlobals();
});

describe('home organizer login', () => {
  it('redirects legacy login links to /login without forwarding untrusted params', async () => {
    await expect(renderHome({ tab: 'login', redirectTo: '//evil.example' })).rejects.toThrow('NEXT_REDIRECT');
    try { await renderHome({ tab: 'login' }); } catch (error) {
      expect((error as { digest: string }).digest).toContain('/login');
    }
    expect(source('page.tsx')).not.toMatch(/redirectTo/);
  });
  it('shows only watch content and an organizer link when signed out', async () => {
    const html = await renderHome({});
    expect(html).toContain('href="/login"');
    expect(html).not.toContain('aria-label="首頁分頁"');
    expect(html).not.toContain('name="password"');
  });
  it('links the signed-in watch header back to my tournaments without tabs', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'owner', email: 'owner@example.test' } as Awaited<ReturnType<typeof getCurrentUser>>);
    const html = await renderHome({ tab: 'watch' });
    expect(html).toContain('我的賽事');
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('header a[href="/"]')?.textContent).toBe('我的賽事');
    expect(html).not.toContain('aria-label="首頁分頁"');
    expect(html).not.toContain('主辦方登入');
    expect(await renderHome({ tab: 'login' })).toContain('我的賽事');
  });
  it('shows a watch link, no tab bar, and the revised phone notice on the signed-in default page', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'owner', email: 'owner@example.test' } as Awaited<ReturnType<typeof getCurrentUser>>);
    const html = await renderHome({});
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('header a[href="/?tab=watch"]')?.textContent).toBe('觀看賽事');
    expect(document.querySelector('header')?.textContent).toContain('登出');
    expect(html).not.toContain('aria-label="首頁分頁"');
    expect(html).not.toContain('依建立時間排序');
    const noticeWidth = 1024;
    expect(html).toContain(`主辦方工作區需要至少 ${noticeWidth}px 寬的視窗，請改用電腦開啟賽事。`);
    expect(html).not.toContain('觀看賽況請切到');
  });
  it('retains autofocus on the dedicated login form', () => {
    root = createRoot(container);
    act(() => root!.render(createElement(LoginForm, { redirectTo: '/' })));
    expect(document.activeElement?.id).toBe('email');
  });

  it('mounts RecoveryRedirect once for the whole page, on every tab and auth state', async () => {
    const pageSource = source('page.tsx');
    expect(pageSource.match(/<RecoveryRedirect \/>/g)).toHaveLength(1);
    const shell = pageSource.slice(pageSource.indexOf('return <div className={styles.shell}>'));
    expect(shell.indexOf('<RecoveryRedirect />')).toBeLessThan(shell.indexOf('<header'));
    expect(shell.slice(0, shell.indexOf('<RecoveryRedirect />'))).not.toMatch(/tab ===|user/);
  });
});
