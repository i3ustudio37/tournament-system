import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ViewerFrame } from '@/app/_viewer/ViewerFrame';

describe('single-column viewer frame', () => {
  it('preserves content and refresh scope without sidebar or collapse controls', () => {
    const html = renderToStaticMarkup(createElement(ViewerFrame, null, '賽事內容'));
    expect(html).toContain('data-viewer-frame');
    expect(html).toContain('data-viewer-content');
    expect(html).toContain('data-refresh-scope');
    expect(html).toContain('賽事內容');
    expect(html).not.toMatch(/aside|button|sidebar|data-collapsed|data-home/);
  });
});
