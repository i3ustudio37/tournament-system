// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SeatReuseChoice } from '@/app/(app)/t/[id]/standings/SeatReuseChoice';
import type { SeatReusePreview } from '@/lib/board/advancement-preview';
import { SEAT_REUSE_COPY } from './seat-reuse-copy';
const base: SeatReusePreview = { error: null, kind: 'none', reason: null, swaps: [], seatPlanKey: 'key' };
function html(result: Partial<SeatReusePreview>, value?: 'reuse' | 'redraw') {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(SeatReuseChoice, { result: { ...base, ...result }, value, onChange: () => {} }));
  return host;
}
describe('seat reuse choice', () => {
  it('renders nothing for none', () => { expect(html({}).innerHTML).toBe(''); });
  it('renders two accessible native radios and the shared swap sentence', () => {
    const host = html({ kind: 'reuse', swaps: [{ outTeam: '甲', inTeam: '乙' }] }, 'reuse');
    expect(host.querySelectorAll('input[type=radio]')).toHaveLength(2);
    expect(host.querySelector<HTMLInputElement>('[value=reuse]')!.checked).toBe(true);
    expect(host.textContent).toContain('甲 退出晉級名單，乙 接手原籤位');
  });
  it('shows the approved unchanged sentence only when reusing', () => {
    expect(html({ kind: 'reuse' }, 'reuse').textContent).toContain(SEAT_REUSE_COPY.unchanged);
    expect(html({ kind: 'reuse' }, 'redraw').textContent).not.toContain(SEAT_REUSE_COPY.unchanged);
  });
  it.each(['bye', 'filler', 'unmatched'] as const)('renders the %s blocker with one unchecked redraw radio', (reason) => {
    const host = html({ kind: 'blocked', reason });
    expect(host.textContent).toContain(SEAT_REUSE_COPY.blocked[reason]);
    expect(host.querySelectorAll('input[type=radio]')).toHaveLength(1);
    expect(host.querySelector<HTMLInputElement>('input')!.checked).toBe(false);
    expect(host.querySelector('input')!.value).toBe('redraw');
  });
});
