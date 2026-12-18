// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DivisionPrintButton } from '@/app/(app)/t/[id]/printing/OrganizerPrintButtons';
import { defaultPrintSelection, organizerPrintTitle, printSelectionState, printStageNames, type PrintDivision } from './organizer-print';
import { printInFrame } from './print-frame';

vi.mock('./print-frame', () => ({ printInFrame: vi.fn() }));

const divisions = [
  { id: 'open', name: '公開組', printStages: [{ name: '決賽', format: 'single_elim' }] },
  { id: 'all-age', name: '全齡組', printStages: [{ name: '預賽', format: 'round_robin' }, { name: '決賽', format: 'single_elim' }] },
  { id: 'junior', name: '青年組', printStages: [{ name: '預賽', format: 'round_robin' }] },
] satisfies PrintDivision[];

it('defaults to all divisions except when opened from a known division', () => {
  expect(defaultPrintSelection(divisions)).toEqual(['open', 'all-age', 'junior']);
  expect(defaultPrintSelection(divisions, 'all-age')).toEqual(['all-age']);
  expect(defaultPrintSelection(divisions, 'removed')).toEqual(['open', 'all-age', 'junior']);
});

it('makes filenames in print order without the tournament name and deduplicates stage names', () => {
  expect(organizerPrintTitle('schedule', [divisions[0], divisions[1]])).toBe('賽程表 公開組 全齡組');
  expect(organizerPrintTitle('bracket', [divisions[0]])).toBe('賽程圖 公開組');
  expect(organizerPrintTitle('roster', divisions)).toBe('隊伍名單 公開組 全齡組 青年組');
  expect(organizerPrintTitle('poster')).toBe('QR 海報');
  expect(printStageNames(divisions)).toEqual(['決賽', '預賽']);
});

it('reports the native checkbox state for zero, some and all choices', () => {
  expect(printSelectionState(0, 0)).toEqual({ checked: false, indeterminate: false });
  expect(printSelectionState(3, 0)).toEqual({ checked: false, indeterminate: false });
  expect(printSelectionState(3, 1)).toEqual({ checked: false, indeterminate: true });
  expect(printSelectionState(3, 3)).toEqual({ checked: true, indeterminate: false });
});

it('syncs the master round-robin options while preserving per-division choices and stage filters', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = (element: HTMLElement) => act(() => { element.click(); });
  const input = (selector: string) => container.querySelector<HTMLInputElement>(selector)!;
  const choice = (group: string, index: number) =>
    container.querySelectorAll<HTMLInputElement>(`[aria-label="${group}"] input`)[index];

  try {
    await act(() => root.render(createElement(DivisionPrintButton, {
      tournamentId: 'test', kind: 'bracket', divisionId: 'all-age', fallbackDivisions: divisions,
    }, '列印入口')));
    await click(container.querySelector('button')!);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('對戰圖 · 全齡組');
    expect(input('fieldset[aria-label="選擇組別"] input').indeterminate).toBe(true);
    expect(choice('所有循環賽組別', 0)).toBeUndefined();

    await click(input('input[aria-label="青年組"]'));
    const master = '所有循環賽組別';
    expect(choice(master, 0).checked).toBe(true);
    expect(choice(master, 1).checked).toBe(false);
    await click(choice('青年組循環賽印法', 1));
    expect(choice(master, 1).indeterminate).toBe(true);

    await click(choice(master, 1));
    expect(choice('全齡組循環賽印法', 1).checked).toBe(true);
    expect(choice(master, 1).indeterminate).toBe(false);
    await click(choice(master, 0));
    await click(choice('全齡組循環賽印法', 1));
    expect(container.textContent).toContain('都沒勾，循環賽不印');
    expect(choice(master, 1).indeterminate).toBe(true);
    const stage = [...container.querySelectorAll<HTMLLabelElement>('label')].find(label => label.textContent === '預賽')!;
    await click(stage.querySelector('input')!);

    const button = [...container.querySelectorAll('button')].find(element => element.textContent === '列印')!;
    expect(button.disabled).toBe(false);
    vi.mocked(printInFrame).mockResolvedValue();
    await click(button);
    const [href, title] = vi.mocked(printInFrame).mock.calls.at(-1)!;
    const query = new URL(href, 'http://localhost').searchParams;
    expect(query.getAll('stage')).toEqual(['決賽']);
    expect(query.getAll('crossTable')).toEqual([]);
    expect(query.getAll('blankDiagram')).toEqual([]);
    expect(query.getAll('division')).toEqual(['all-age']);
    expect(title).toBe('賽程圖 全齡組');
  } finally {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('omits a round-robin-only division from the filename when both output types are unchecked', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = (element: HTMLElement) => act(() => { element.click(); });
  const print = vi.mocked(printInFrame).mockResolvedValue();
  print.mockClear();

  try {
    await act(() => root.render(createElement(DivisionPrintButton, {
      tournamentId: 'test', kind: 'bracket', preparation: true, fallbackDivisions: divisions,
    }, '列印入口')));
    await click(container.querySelector('button')!);
    await click(container.querySelector<HTMLInputElement>('[aria-label="所有循環賽組別"] input')!);
    expect(container.textContent).toContain('都沒勾，這組不印');
    const button = [...container.querySelectorAll('button')].find(element => element.textContent === '列印')!;
    await click(button);
    const [href, title] = print.mock.calls[0];
    expect(new URL(href, 'http://localhost').searchParams.getAll('division')).toEqual(['open', 'all-age']);
    expect(title).toBe('賽程圖 公開組 全齡組');
  } finally {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
