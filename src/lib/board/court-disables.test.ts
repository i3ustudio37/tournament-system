// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CourtDisables } from '@/app/(board)/board/[id]/CourtDisables';
import { boardStates } from '@/app/style-check/board/fixture';

it('renders available switches, prevents occupied toggles, opens the matching move and blocks offline controls', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), toggle = vi.fn(), move = vi.fn();
  const props = { data: boardStates[215].data, offline: false, pending: false, error: null, onToggle: toggle, onMove: move, onClose: vi.fn() };
  try {
    await act(async () => root.render(createElement(CourtDisables, props)));
    const court = (n: number) => host.querySelector(`[data-disable-court="${n}"]`)!;
    const switchFor = (n: number) => court(n).querySelector<HTMLButtonElement>('[role=switch]')!;
    expect(court(3).querySelector('button')!.disabled).toBe(false);
    expect(host.querySelector('[role=status]')?.textContent).toBe(`可使用 ${props.data.courts.filter((court) => !court.disabled).length}／${props.data.courts.length}`);
    expect(court(1).textContent).toMatch(/進行中場次 /);
    expect(court(3).textContent).toMatch(/已叫場場次 /);
    expect(court(4).textContent).toContain('空場');
    expect(court(11).textContent).toContain('已停用');
    expect(host.querySelectorAll('button:not([role=switch])')).toHaveLength(1);
    expect(court(3).querySelector('button')!.getAttribute('aria-checked')).toBe('true');
    expect(court(11).querySelector('button')!.getAttribute('aria-checked')).toBe('false');
    await act(async () => court(3).querySelector('button')!.click());
    expect(toggle).not.toHaveBeenCalled();
    expect(switchFor(3).getAttribute('aria-checked')).toBe('true');
    expect(court(3).getAttribute('data-awaiting-move')).toBe('true');
    await act(async () => court(3).querySelector('button')!.click());
    expect(court(3).querySelectorAll('button')).toHaveLength(1);
    await act(async () => court(3).querySelector('button')!.click());
    await act(async () => court(1).querySelector('button')!.click());
    expect(court(3).querySelector('button')!.getAttribute('aria-checked')).toBe('true');
    expect(switchFor(1).getAttribute('aria-checked')).toBe('true');
    expect(court(1).getAttribute('data-awaiting-move')).toBe('true');
    expect(court(3).hasAttribute('data-awaiting-move')).toBe(false);
    expect(toggle).not.toHaveBeenCalled();
    await act(async () => court(4).querySelector('button')!.click());
    expect(toggle).toHaveBeenCalledWith(4, true);
    expect(court(1).querySelectorAll('button')).toHaveLength(1);
    const disabled4 = props.data.courts.map((court) => court.courtNo === 4 ? { ...court, disabled: true } : court);
    await act(async () => root.render(createElement(CourtDisables, { ...props, data: { ...props.data, courts: disabled4 } })));
    expect(switchFor(4).getAttribute('aria-checked')).toBe('false');
    await act(async () => switchFor(4).click());
    expect(toggle).toHaveBeenLastCalledWith(4, false);
    await act(async () => court(3).querySelector('button')!.click());
    await act(async () => court(3).querySelectorAll('button')[1].click());
    expect(move).toHaveBeenCalledWith(expect.objectContaining({ court: 3, boardStatus: 'wt' }));
    await act(async () => root.render(createElement(CourtDisables, { ...props, offline: true, error: '資料已變動，請重新確認。' })));
    expect([...host.querySelectorAll('[data-disable-court] button')].every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(host.querySelector('[role=alert]')?.textContent).toBe('資料已變動，請重新確認。');
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.disabled).toBe(false);
    await act(async () => root.render(createElement(CourtDisables, { ...props, pending: true })));
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.disabled).toBe(true);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
