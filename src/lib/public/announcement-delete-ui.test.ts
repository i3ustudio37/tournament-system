import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PublicAnnouncements } from '@/app/p/[slug]/PublicAnnouncements';
const announcements = [{ id: 'a1', body: '第一則', createdAt: '2026-10-15T16:01:00Z' }];
function read(path: string) { return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'); }

describe('public announcement list stays read-only', () => {
  it('has no delete control, form or button without actions', () => {
    const html = renderToStaticMarkup(createElement(PublicAnnouncements, { announcements }));
    expect(html).toContain('第一則');
    expect(html).not.toContain('刪除');
    expect(html).not.toMatch(/<form|<button|<input/);
  });
  it('adds no explanation line to the publish page (notice lives only in the dialog)', () => {
    const page = read('app/(app)/t/[id]/publish/page.tsx');
    expect(page).not.toContain('刪除');
    expect(page).not.toContain('無法收回');
  });
});
