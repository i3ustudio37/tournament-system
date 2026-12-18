// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { InfoTab } from '@/app/(board)/board/[id]/InfoTab';
import { delayedBoardRefresh } from './mutation-interaction-harness';
import type { InfoView } from './info-model';

const actions = vi.hoisted(() => ({ previewWithdrawTeam: vi.fn(), withdrawTeam: vi.fn(), reinstateTeam: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/actions', () => actions);
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('browses divisions independently and expands matching groups for each team search', async () => {
  const info: InfoView = {
    teams: [
      { divisionId: 'open', divisionName: '公開組', teams: [
        { id: 'a', name: 'Alpha 隊', withdrawn: false },
        { id: 'b', name: 'Beta 隊', withdrawn: false },
      ] },
      { divisionId: 'junior', divisionName: '少年組', teams: [{ id: 'c', name: '旋風隊', withdrawn: false }] },
    ],
    pages: {}, awards: [],
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const headings = () => Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-expanded][aria-controls]'));
  const list = (heading: HTMLButtonElement) => document.getElementById(heading.getAttribute('aria-controls')!)!;

  try {
    await act(async () => root.render(createElement(InfoTab, { info, division: '' })));
    const groups = () => [...host.querySelectorAll<HTMLButtonElement>('nav[aria-label="組別"] button')];
    const teamNames = () => [...host.querySelectorAll('[aria-pressed]')].map((team) => team.textContent);
    expect(groups().map((group) => group.getAttribute('aria-current'))).toEqual(['true', null]);
    expect(teamNames()).toEqual(['Alpha 隊', 'Beta 隊']);
    await act(async () => groups()[1].click());
    expect(groups().map((group) => group.getAttribute('aria-current'))).toEqual([null, 'true']);
    expect(teamNames()).toEqual(['旋風隊']);

    const input = host.querySelector<HTMLInputElement>('input[aria-label="資訊頁找隊伍"]')!;
    const search = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await search('alpha');
    const [open] = headings();
    expect(headings().map((heading) => heading.textContent)).toEqual(['公開組']);
    expect(groups().every((group) => !group.hasAttribute('aria-current'))).toBe(true);
    expect(list(open).hidden).toBe(false);
    expect(list(open).textContent).toBe('Alpha 隊');
    await act(async () => open.click());
    expect(list(open).hidden).toBe(true);
    await search('beta');
    expect(list(open).hidden).toBe(false);
    expect(list(open).textContent).toBe('Beta 隊');
    await search('');
    expect(headings()).toEqual([]);
    expect(teamNames()).toEqual(['旋風隊']);
    await act(async () => groups()[0].click());
    expect(teamNames()).toEqual(['Alpha 隊', 'Beta 隊']);

    await act(async () => root.render(createElement(InfoTab, { info, division: 'junior' })));
    expect(groups().map((group) => group.textContent)).toEqual(['少年組']);
    expect(teamNames()).toEqual(['旋風隊']);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([false, true])('keeps team withdrawal controls locked through refresh (reinstate=%s)', async (reinstate) => {
  vi.resetAllMocks();
  actions.previewWithdrawTeam.mockResolvedValue({ ok: true, revision: 2, matches: [] });
  actions.withdrawTeam.mockResolvedValue({ ok: true });
  actions.reinstateTeam.mockResolvedValue({ ok: true });
  function teamInfo(withdrawn: boolean): InfoView {
    const team = { id: 'alpha', name: 'Alpha 隊', withdrawn };
    return {
      teams: [{ divisionId: 'open', divisionName: '公開組', teams: [team] }],
      pages: { alpha: { ...team, divisionId: 'open', label: '公開組', matches: [], record: { won: 0, lost: 0, drawn: 0 }, pointsFor: 0, pointsAgainst: 0, next: null } },
      awards: [],
    };
  }
  const route = delayedBoardRefresh((fresh) => createElement(InfoTab, { tournamentId: 'test', info: teamInfo(fresh !== reinstate), division: '', initialTeam: 'alpha', onRefresh: () => route.refresh() }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll('button')].find((control) => control.textContent === text)!;
  const dialog = () => host.querySelector('[role=dialog]');
  try {
    await act(async () => root.render(createElement(route.BoardUnderTest)));
    const trigger = reinstate ? '取消退賽' : '整隊退賽';
    await act(async () => button(trigger).click());
    if (!reinstate) {
      await act(async () => dialog()!.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
      await act(async () => button('確定退賽').click());
    }
    const pending = button(reinstate ? trigger : '確定退賽');
    expect(pending.disabled).toBe(true);
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect(pending.querySelector('.lucide-loader-circle')).not.toBeNull();
    if (!reinstate) {
      expect(host.querySelector<HTMLButtonElement>('button[aria-label="關閉"]')!.disabled).toBe(true);
      await act(async () => dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect(dialog()).not.toBeNull();
      expect(button('取消').disabled).toBe(true);
    }
    await act(async () => pending.click());
    expect(reinstate ? actions.reinstateTeam : actions.withdrawTeam).toHaveBeenCalledOnce();
    await act(async () => route.finish());
    expect(dialog()).toBeNull();
    expect(button(reinstate ? '整隊退賽' : '取消退賽').disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('restores focus to 整隊退賽 when closing the withdrawal preview dialog via Escape or 取消', async () => {
  vi.resetAllMocks();
  actions.previewWithdrawTeam.mockResolvedValue({ ok: true, revision: 2, matches: [] });
  const team = { id: 'alpha', name: 'Alpha 隊', withdrawn: false };
  const info: InfoView = {
    teams: [{ divisionId: 'open', divisionName: '公開組', teams: [team] }],
    pages: { alpha: { ...team, divisionId: 'open', label: '公開組', matches: [], record: { won: 0, lost: 0, drawn: 0 }, pointsFor: 0, pointsAgainst: 0, next: null } },
    awards: [],
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 0; });
  const button = (text: string) => [...host.querySelectorAll('button')].find((control) => control.textContent === text)!;
  try {
    await act(async () => root.render(createElement(InfoTab, { tournamentId: 'test', info, division: '', initialTeam: 'alpha' })));
    await act(async () => button('整隊退賽').click());
    await act(async () => host.querySelector('[role=dialog]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.querySelector('[role=dialog]')).toBeNull();
    expect(document.activeElement).toBe(button('整隊退賽'));
    await act(async () => button('整隊退賽').click());
    await act(async () => button('取消').click());
    expect(host.querySelector('[role=dialog]')).toBeNull();
    expect(document.activeElement).toBe(button('整隊退賽'));
  } finally {
    raf.mockRestore();
    await act(async () => root.unmount());
    host.remove();
  }
});
