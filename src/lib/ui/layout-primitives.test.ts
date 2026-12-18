import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Page, PageHeader, Section, Stack } from '@/components/layout';

describe('product layout primitives', () => {
  it('renders a semantic page and forwards native main attributes', () => {
    const html = renderToStaticMarkup(
      createElement(Page, { id: 'main-content', 'aria-label': '賽事頁面' }, '內容'),
    );

    expect(html).toContain('<main');
    expect(html).toContain('id="main-content"');
    expect(html).toContain('aria-label="賽事頁面"');
    expect(html).toContain('內容');
    expect(html).not.toContain('style=');
  });

  it('keeps breadcrumb, heading, metadata, description, and actions in named slots', () => {
    const html = renderToStaticMarkup(
      createElement(PageHeader, {
        breadcrumb: createElement('a', { href: '/' }, '所有賽事'),
        title: '春季盃',
        meta: '2026.09.21 · 12 隊',
        description: '管理賽程與比賽結果。',
        actions: createElement('button', { type: 'button' }, '產生賽程'),
      }),
    );

    expect(html).toContain('<header');
    expect(html).toContain('<h1');
    expect(html).toContain('所有賽事');
    expect(html).toContain('2026.09.21 · 12 隊');
    expect(html).toContain('管理賽程與比賽結果。');
    expect(html).toContain('產生賽程');
    expect(html).not.toContain('style=');
  });

  it('renders the shared section label and optional description once', () => {
    const html = renderToStaticMarkup(
      createElement(
        Section,
        { title: '賽事資料', description: '先完成必要設定。' },
        createElement('p', null, '欄位'),
      ),
    );

    expect(html).toContain('<section');
    expect(html).toContain('<h2');
    expect(html).toContain('賽事資料');
    expect(html).toContain('先完成必要設定。');
    expect(html).toContain('欄位');
    expect(html).not.toContain('style=');
  });

  it('renders Stack on the server without inline layout styles', () => {
    const html = renderToStaticMarkup(
      createElement(
        Stack,
        { direction: 'row', gap: 6, align: 'center', wrap: true },
        createElement('span', null, 'A'),
        createElement('span', null, 'B'),
      ),
    );

    expect(html).toContain('<div');
    expect(html).toContain('A');
    expect(html).toContain('B');
    expect(html).not.toContain('style=');
  });

  it('keeps the layout stylesheet token-only', () => {
    const css = readFileSync(
      new URL('../../components/layout/layout.module.css', import.meta.url),
      'utf8',
    );

    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b\d+px\b/);
    expect(css).toContain('var(--container)');
    expect(css).toContain('var(--space-10) var(--space-6)');
    expect(css).toContain('var(--space-8)');
  });
});
