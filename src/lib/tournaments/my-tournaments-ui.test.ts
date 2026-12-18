// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TournamentList, TournamentRow } from '@/app/(app)/TournamentRow';
import type { TournamentSummary } from './queries';

const { deleteTournament } = vi.hoisted(() => ({ deleteTournament: vi.fn() }));
vi.mock('@/app/(app)/actions', () => ({ deleteTournament }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => createElement('a', { href, ...props }, children) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tournament: TournamentSummary = {
  id: 'cup', name: '夏季賽', eventDate: '2026-11-14', eventEndDate: '2026-11-15',
  venue: '台北', publicSlug: 'summer-cup', isPublic: true, createdAt: '', teamCount: 12,
};
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  deleteTournament.mockReset();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const mount = (tournaments: TournamentSummary[] = []) => act(() => root.render(createElement(TournamentList, { tournaments, today: '2026-11-14' })));
const click = (label: string) => act(() => [...container.querySelectorAll('button')].find((item) => item.textContent === label)!.click());

describe('my tournaments controls', () => {
  it('shows accessible filters, default ongoing, date range, and no old explanation', () => {
    mount([tournament]);
    expect(container.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('賽事狀態');
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe('進行中');
    expect(container.textContent).toContain('11/14（六） – 11/15（日）');
    expect(container.textContent).not.toContain('依建立時間排序');
    expect(container.querySelector('[aria-label="主控板：夏季賽"]')?.getAttribute('href')).toBe('/board/cup');
    expect([...container.querySelectorAll('a')].find((link) => link.textContent === '設定')?.getAttribute('href')).toBe('/t/cup');
  });
  it('shows the resume link without published actions on an unpublished row', () => {
    act(() => root.render(createElement(TournamentRow, { tournament: { ...tournament, isPublic: false, eventDate: null, eventEndDate: null } })));
    expect(container.querySelector('a[href^="/board/"]')).toBeNull();
    expect(container.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
    expect([...container.querySelectorAll('a')].find((link) => link.textContent === '繼續設定')?.getAttribute('href')).toBe('/t/cup');
    expect(container.textContent).toContain('尚未設定比賽日');
  });
  it.each([true, false])('shows a delete icon at the end of the row (published=%s)', (isPublic) => {
    mount([{ ...tournament, isPublic }]);

    const button = container.querySelector<HTMLButtonElement>('li button[aria-label="刪除 夏季賽"]');
    expect(button).not.toBeNull();
    expect(button!.querySelector('svg')).not.toBeNull();
    expect(Array.from(container.querySelectorAll('li button')).at(-1)).toBe(button);
  });
  it('shows the deletion confirmation and announces success after the action saves', async () => {
    deleteTournament.mockResolvedValue({ error: null, savedAt: 1 });
    mount([tournament]);

    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="刪除 夏季賽"]')!.click());
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('確定要刪除「夏季賽」嗎？');
    expect(deleteTournament).not.toHaveBeenCalled();

    await act(async () => dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
    expect(deleteTournament).toHaveBeenCalledTimes(1);
    expect(deleteTournament.mock.calls[0][1].get('id')).toBe('cup');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect([...container.querySelectorAll('[role="status"]')].some(
      (status) => status.textContent === '已刪除「夏季賽」。',
    )).toBe(true);
  });
  it('shows only the selected segment and all three title-only empty states', () => {
    mount();
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe('準備中');
    for (const [label, title, icon] of [
      ['進行中', '目前沒有進行中的賽事', 'radio'],
      ['準備中', '目前沒有準備中的賽事', 'calendar'],
      ['已結束', '目前沒有已結束的賽事', 'flag'],
    ]) {
      click(label);
      const empty = container.querySelector(`section[aria-label="${title}"]`)!;
      expect(empty.textContent).toBe(title);
      expect(empty.querySelector(`svg.lucide-${icon}`)).not.toBeNull();
      expect(empty.querySelector('button')).toBeNull();
    }
    click('全部');
    expect(container.textContent).toContain('尚無賽事');
    expect(container.textContent).toContain('建立第一場賽事');
  });
  it('switches the displayed rows through the filters', () => {
    mount([tournament, { ...tournament, id: 'next', name: '未來賽', eventDate: '2026-11-20', eventEndDate: '2026-11-20' }]);
    expect(container.querySelectorAll('li')).toHaveLength(1);
    click('準備中');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('li')?.textContent).toContain('未來賽');
    click('全部');
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });
  it('preserves the failure panel and keeps filters out of it', () => {
    act(() => root.render(createElement(TournamentList, { tournaments: [], today: '2026-11-14', failed: true })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('無法載入賽事列表');
    expect(container.querySelector('[role="group"]')).toBeNull();
  });
});
