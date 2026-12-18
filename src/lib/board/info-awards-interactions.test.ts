// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { InfoTab } from '@/app/(board)/board/[id]/InfoTab';
import type { AwardCard } from './info-model';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('view=awards') }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('uses place numbers for the cutoff and prints the same rows shown on screen', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const rows = [1, 2, 3, 3, 5, 6, 7, 8, 8, 10].map((place, index) => ({ place, teamName: `隊伍 ${index + 1}` }));
  const awards: AwardCard[] = [
    { divisionId: 'a', divisionName: '公開組', state: 'done', awardPlaces: 3, rows },
    { divisionId: 'b', divisionName: '全齡組', state: 'playing', awardPlaces: 4, rows },
    { divisionId: 'c', divisionName: '少年組', state: 'done', rows },
    { divisionId: 'd', divisionName: '第四組', state: 'done', awardPlaces: 10, rows },
  ];
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  try {
    await act(async () => root.render(createElement(InfoTab, { division: '', tournamentName: '星芽盃', info: { awards, pages: {}, teams: [] } })));
    const sheet = host.querySelector('[data-awards]')!;
    expect(sheet.previousElementSibling?.textContent).toBe('星芽盃　成績總表');
    const cards = [...host.querySelectorAll('[data-awards] article')];
    expect(cards.map((card) => [...card.querySelectorAll('li b')].map((row) => Number(row.textContent)))).toEqual([
      [1, 2, 3, 3], [], [1, 2, 3, 3, 5, 6, 7, 8, 8], [1, 2, 3, 3, 5, 6, 7, 8, 8],
    ]);
    expect(cards.map((card) => card.querySelector('header')?.textContent)).toEqual([
      '公開組取 3 名頒獎已完成', '全齡組取 4 名頒獎進行中', '少年組已完成', '第四組取 10 名頒獎已完成',
    ]);
    const printButton = [...host.querySelectorAll('button')].find((button) => button.textContent === '列印')!;
    expect(printButton.closest('.no-print')?.parentElement).toBe(sheet.parentElement);
    printButton.click();
    expect(print).toHaveBeenCalledOnce();
  } finally {
    print.mockRestore();
    await act(async () => root.unmount());
    host.remove();
  }
});

it('prints the default rank limit for both completed and ongoing divisions without award settings', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const rows = Array.from({ length: 9 }, (_, index) => ({ place: index + 1, teamName: `隊伍 ${index + 1}` }));
  const awards: AwardCard[] = [
    { divisionId: 'done', divisionName: '公開組', state: 'done', awardPlaces: null, rows },
    { divisionId: 'playing', divisionName: '全齡組', state: 'playing', awardPlaces: null, rows: [] },
  ];
  try {
    await act(async () => root.render(createElement(InfoTab, { division: '', tournamentName: '星芽盃', info: { awards, pages: {}, teams: [] } })));
    const cards = [...host.querySelectorAll('[data-print-award]')];
    const cells = (card: Element, column: number) => [...card.querySelectorAll(`tbody td:nth-child(${column})`)]
      .map(cell => cell.textContent);
    expect(cards.map(card => card.querySelector('header')?.textContent)).toEqual(['公開組已完成', '全齡組進行中']);
    const places = ['1', '2', '3', '4', '5', '6', '7', '8'];
    expect(cards.map(card => cells(card, 1))).toEqual([places, places]);
    expect(cells(cards[1], 2)).toEqual(places.map(() => ''));
  } finally {
    await act(async () => root.unmount());
  }
});
