import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PublishShareActions } from '@/app/(app)/PublishShareActions';
import { PublicQrDialog } from '@/app/(app)/PublicQrCode';
import { createPublicShare } from './share';

describe('PublicQrDialog', () => {
  it('shows the canonical URL, QR image, and SVG download together', () => {
    const share = createPublicShare('https://scores.example.test', 'spring-cup-abc234');
    const html = renderToStaticMarkup(
      createElement(PublicQrDialog, {
        name: '春季盃',
        onClose: () => undefined,
        open: true,
        share,
      }),
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('春季盃公開連結 QR Code');
    expect(html).toContain('https://scores.example.test/p/spring-cup-abc234');
    expect(html).toContain('data-download-name="spring-cup-abc234-qr.svg"');
    expect(html).toContain('下載 SVG');
  });
});

describe('PublishShareActions', () => {
  it('offers copy and QR actions only while the tournament is public', () => {
    const props = {
      name: '春季盃',
      slug: 'spring-cup-abc234',
    };
    const publicHtml = renderToStaticMarkup(
      createElement(PublishShareActions, { ...props, isPublic: true }),
    );
    const privateHtml = renderToStaticMarkup(
      createElement(PublishShareActions, { ...props, isPublic: false }),
    );

    expect(publicHtml).toContain('複製連結');
    expect(publicHtml).toContain('顯示 QR Code');
    expect(privateHtml).not.toContain('複製連結');
    expect(privateHtml).not.toContain('顯示 QR Code');
  });
});
