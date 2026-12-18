import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FormError } from '@/app/(app)/FormError';

describe('UI closure contracts', () => {
  it('announces failed writes without competing with the page primary action', () => {
    const html = renderToStaticMarkup(createElement(FormError, { message: '儲存失敗，請重試' }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('儲存失敗，請重試');
    expect(html).not.toMatch(/--danger|--accent|--border-accent/);
  });

  for (const path of [
    'src/app/(app)/t/[id]/schedule/print.css',
    'src/app/(app)/t/[id]/standings/print.css',
    'src/app/(app)/t/[id]/summary/print.css',
    'src/app/p/[slug]/print.css',
  ]) {
    it(`preserves print content and removes controls: ${path}`, () => {
      const css = readFileSync(path, 'utf8');
      expect(css).toContain('@media print');
      expect(css).toContain('background: var(--n-0)');
      expect(css).toMatch(/\.no-print[\s\S]*?display: none !important/);
      expect(css).toContain('max-width: none !important');
      if (!path.includes('/summary/')) {
        expect(css).toMatch(/\.data-table\s*\{[^}]*overflow: visible !important/);
        expect(css).toContain('min-width: 0 !important');
      }
    });
  }
});
