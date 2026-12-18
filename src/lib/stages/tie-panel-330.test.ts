// @vitest-environment jsdom
/** #330: the open 加賽紀錄 form has no 加賽／抽籤 choice and always sends `playoff`. */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/t/[id]/standings/tie-actions', () => ({
  recordTieResolution: vi.fn(async () => ({ error: null, savedAt: null })),
  deleteTieResolution: vi.fn(async () => ({ error: null, savedAt: null })),
}));

import { TieResolutionPanel } from '@/app/(app)/t/[id]/standings/TieResolutionPanel';
import { recordTieResolution } from '@/app/(app)/t/[id]/standings/tie-actions';
import { TIE_PLAYOFF_NOTICE } from './ranking-text';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe('TieResolutionPanel (issue 330)', () => {
  it('opens a form that only orders the teams and records a play-off', () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(TieResolutionPanel, {
      scope: { tournamentId: 't', divisionId: 'd', stageId: 's1', groupNo: 1 },
      ties: [{ rank: 1, teams: [{ teamId: 'a', name: 'T1' }, { teamId: 'b', name: 'T2' }] }],
      records: [],
      frozen: false, revision: 7,
    })));
    const open = [...host.querySelectorAll('button')].find((button) => button.textContent === '記錄加賽結果');
    expect(open).toBeDefined();
    act(() => open!.click());

    const form = host.querySelector('form')!;
    expect(form.textContent).toContain('第 1 名並列：T1、T2');
    // The sentence lives once under the table, not again in the panel.
    expect(form.textContent).not.toContain(TIE_PLAYOFF_NOTICE);
    expect(form.textContent).not.toContain('請依加賽');
    expect(form.textContent).not.toContain('決定方式');
    expect(form.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(new FormData(form).getAll('method')).toEqual(['playoff']);
    expect(form.querySelectorAll('select[name="order"]')).toHaveLength(2);
    expect(form.querySelector('input[name="note"]')).not.toBeNull();
  });
});

it.each([
  ['lot', '抽籤結果', 'lot'],
  ['playoff', '加賽結果', 'playoff'],
  [null, '加賽結果', 'playoff'],
] as const)('submits the standings form with end=%s', async (end, label, method) => {
  vi.mocked(recordTieResolution).mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(TieResolutionPanel, {
    scope: { tournamentId: 't', divisionId: 'd', stageId: 's1', groupNo: 1 },
    ties: [{ rank: 1, teams: [{ teamId: 'a', name: 'T1' }, { teamId: 'b', name: 'T2' }] }],
    records: [], frozen: false, revision: 7, end,
  })));
  act(() => [...host!.querySelectorAll('button')].find((button) => button.textContent === `記錄${label}`)!.click());

  const form = host.querySelector('form')!;
  expect(form.getAttribute('aria-label')).toBe(`記錄第 1 名並列的${label}`);
  expect(form.querySelector('[type="submit"]')?.textContent).toBe(`儲存${label}`);
  await act(async () => form.requestSubmit());
  expect(recordTieResolution).toHaveBeenCalledOnce();
  expect(vi.mocked(recordTieResolution).mock.calls[0][1].get('method')).toBe(method);
});

it.each([
  ['lot', '抽籤結果'],
  ['playoff', '加賽結果'],
  [null, '加賽結果'],
] as const)('uses the stage ending %s in the frozen and unused record notices', (end, label) => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const render = (frozen: boolean) => act(() => root!.render(createElement(TieResolutionPanel, {
    scope: { tournamentId: 't', divisionId: 'd', stageId: 's1', groupNo: 1 },
    ties: [],
    records: [{ id: 'old', method: 'playoff', names: ['T1', 'T2'], note: null, used: false }],
    frozen, revision: 7, end,
  })));

  render(false);
  expect(host.querySelector('h5')?.textContent).toBe(label);
  expect(host.textContent).toContain(`這筆${label}目前沒有用到（並列的隊伍已經不同），可以刪除。`);
  render(true);
  expect(host.textContent).toContain(`晉級送出後無法再新增或刪除${label}。`);
});

it('keeps the version at form opening when another entry refreshes the division', () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const render = (revision: number) => act(() => root!.render(createElement(TieResolutionPanel, {
    scope: { tournamentId: 't', divisionId: 'd', stageId: 's1', groupNo: null },
    ties: [{ rank: 1, teams: [{ teamId: 'a', name: 'T1' }, { teamId: 'b', name: 'T2' }] }],
    records: [{ id: 'existing', method: 'lot', names: ['T4', 'T3'], note: null, used: true }],
    frozen: false, revision,
  })));
  render(7);
  act(() => [...host!.querySelectorAll('button')].find((b) => b.textContent === '記錄加賽結果')!.click());
  render(8);
  const [add, remove] = [...host.querySelectorAll('form')].map((form) => new FormData(form));
  expect(add.getAll('schedule_revision')).toEqual(['7']);
  expect(remove.getAll('schedule_revision')).toEqual(['8']);
});
