// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { jsx } from 'react/jsx-runtime';
import { describe, expect, it, vi } from 'vitest';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { ForgotPassword } from '@/components/auth/ForgotPassword';

vi.mock('next/link', () => ({ default: 'a' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('auth layout at every viewport width', () => {
  it('offers a public return link and password help for login without the device gate', () => {
    const html = renderToStaticMarkup(jsx(AuthLayout, {
      title: '賽事資訊', description: '主辦方登入', children: 'login form',
    } satisfies ComponentProps<typeof AuthLayout>));
    expect(html).toContain('href="/"');
    expect(html).toContain('觀看賽事');
    expect(html).toContain('忘記密碼');
    expect(html).not.toContain('data-organizer-notice');
    expect(html).not.toContain('請改用電腦');
  });

  it('keeps reset available without a return link or password help', () => {
    const html = renderToStaticMarkup(jsx(AuthLayout, {
      mode: 'reset', title: '設定新密碼', description: '', children: 'reset form',
    } satisfies ComponentProps<typeof AuthLayout>));
    expect(html).not.toContain('觀看賽事');
    expect(html).not.toContain('href="/"');
    expect(html).not.toContain('忘記密碼');
    expect(html).not.toContain('data-organizer-notice');
  });

  it('reveals help without requests and assigns distinct controlled IDs', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      act(() => root.render(createElement('div', null,
        createElement(ForgotPassword), createElement(ForgotPassword))));
      const buttons = [...container.querySelectorAll('button')];
      const ids = buttons.map(button => button.getAttribute('aria-controls'));
      expect(new Set(ids).size).toBe(2);
      expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelectorAll('p')[0].hidden).toBe(true);
      act(() => buttons[0].click());
      expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
      const note = [...container.querySelectorAll('p')].find(p => p.id === ids[0])!;
      expect(note.hidden).toBe(false);
      expect(note.getAttribute('role')).toBe('status');
      expect(note.textContent).toBe('請聯絡系統管理員重設密碼');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
