/** #194: break rows use a trash icon, short field labels with full aria names, and one-line hints with「？」details. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { EventDayFields } from '@/app/(app)/t/[id]/ResourceControls';
import type { EventDay } from '@/lib/divisions/types';

const day: EventDay = {
  id: 'day-1', date: '2026-10-24', dayOrder: 1, startMinute: 540, endMinute: 1080,
  breaks: [{ startMinute: 720, minutes: 30, label: '午休' }],
} as unknown as EventDay;

function fields() {
  return renderToStaticMarkup(createElement(EventDayFields, { day, idPrefix: 'day-1', disabled: false }));
}

describe('break rows (issue 194)', () => {
  it('uses a trash icon for removing a break, not the close icon', () => {
    const html = fields();
    const removal = html.match(/<button[^>]*aria-label="移除第 1 段休息"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';

    expect(removal).toContain('lucide-trash-2');
    expect(removal).not.toContain('lucide-x');
  });

  it('labels the fields 開始／分鐘／名稱 and keeps the full wording as the accessible name', () => {
    const html = fields();

    expect(html).toMatch(/<label[^>]*>開始</);
    expect(html).toMatch(/<label[^>]*>分鐘</);
    expect(html).toMatch(/<label[^>]*>名稱</);
    expect(html).not.toMatch(/>第 1 段開始</);
    expect(html).toContain('aria-label="第 1 段開始"');
    expect(html).toContain('aria-label="第 1 段分鐘"');
    expect(html).toContain('aria-label="第 1 段名稱"');
  });

  it('keeps each grey hint to one line, with the details behind a「？」disclosure', () => {
    const html = fields();

    expect(html).toContain('<details');
    expect(html).toContain('？');
    expect(html).toContain('名稱留空為「休息」');
    expect(html).toContain('不得重疊');
    const visibleHint = html.match(/<span id="day-1-break-hint"[^>]*>([^<]*)<\/span>/)?.[1] ?? '';
    expect(visibleHint).not.toContain('不得重疊');
  });
});
