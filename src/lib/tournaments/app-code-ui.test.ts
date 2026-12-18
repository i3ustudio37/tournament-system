import '@/lib/configured-deployment.fixture';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PublishShareActions } from '@/app/(app)/PublishShareActions';
import { PosterSheet } from '@/app/(app)/t/[id]/publish/poster/PosterSheet';

const SLUG = '2026-open-k3m9px';

describe('App 賽事代碼 on the publish page and the poster (APP-010)', () => {
  it('shows the slug as the app code, with a copy button, once published', () => {
    const html = renderToStaticMarkup(createElement(PublishShareActions, {
      isPublic: true, name: '夏季公開賽', slug: SLUG, expanded: true,
    }));

    expect(html).toContain('賽事代碼：');
    expect(html).toMatch(new RegExp(`<code[^>]*data-app-code[^>]*>${SLUG}</code>`));
    expect(html).toContain('aria-label="複製「夏季公開賽」的賽事代碼"');
    expect(html).toContain('複製代碼');
  });

  it('shows nothing while the tournament is not public', () => {
    expect(renderToStaticMarkup(createElement(PublishShareActions, {
      isPublic: false, name: '夏季公開賽', slug: SLUG, expanded: true,
    }))).toBe('');
  });

  it('keeps the compact share row free of the code', () => {
    const html = renderToStaticMarkup(createElement(PublishShareActions, {
      isPublic: true, name: '夏季公開賽', slug: SLUG,
    }));

    expect(html).not.toContain('App 賽事代碼');
  });

  it('prints the code on the poster, without a copy button', () => {
    const html = renderToStaticMarkup(createElement(PosterSheet, {
      tournamentId: '7a1f0c1e-0000-4000-8000-000000000001',
      name: '夏季公開賽',
      slug: SLUG,
      subtitle: '',
    }));

    expect(html).toMatch(new RegExp(`賽事代碼</span><code[^>]*data-app-code[^>]*><span[^>]*>${SLUG}</span></code>`));
    expect(html).toContain('掃描看賽程與成績');
    expect(html).toContain('掃描下載 App');
    expect(html).toContain('aria-label="下載 App QR code"');
    expect(html).toContain('「新增賽事」點「QR Code」');
    expect(html).not.toContain('複製代碼');
  });
});
