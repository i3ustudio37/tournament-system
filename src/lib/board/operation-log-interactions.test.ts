// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { InfoTab } from '@/app/(board)/board/[id]/InfoTab';
import type { OperationLogRow } from './operation-log';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('view=log') }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it('initially presses only All; supports multi-select, deselect, reset and missing-table disable', async () => {
 const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
 const rows: OperationLogRow[] = Array.from({ length: 600 }, (_, id) => ({ id, created_at: '2026-11-12T02:42:00Z', action: id % 2 ? 'call' : 'start', division_id: 'd', match_no: id, court_no: 3, detail: {} }));
 try {
  await act(async () => root.render(createElement(InfoTab, { division: '', operationLog: { available: true, rows, truncated: false } })));
  const pressed = () => [...host.querySelectorAll('[aria-pressed=true]')].map((b) => b.textContent);
  const click = async (text: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click());
  expect(pressed()).toEqual(['全部']); expect(host.querySelectorAll('li')).toHaveLength(600);
  await click('叫場'); expect(pressed()).toEqual(['叫場']); expect(host.querySelectorAll('li')).toHaveLength(300);
  await click('開始'); expect(pressed()).toEqual(['叫場', '開始']); expect(host.querySelectorAll('li')).toHaveLength(600);
  await click('叫場'); await click('開始'); expect(pressed()).toEqual(['全部']);
  await click('記分'); expect(host.querySelectorAll('li')).toHaveLength(0); await click('全部'); expect(host.querySelectorAll('li')).toHaveLength(600);
  await act(async () => root.render(createElement(InfoTab, { division: '', operationLog: { available: false, rows: [], truncated: false } })));
  expect([...host.querySelectorAll('button')].find((b) => b.textContent === '操作紀錄')?.disabled).toBe(true);
  expect(host.querySelector('[data-info-view]')?.getAttribute('data-info-view')).toBe('team');
 } finally { await act(async () => root.unmount()); host.remove(); }
});

it('keeps the other info tabs usable when operation-log loading is unavailable', async () => {
 const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
 try {
  await act(async () => root.render(createElement(InfoTab, { division: 'd', operationLog: { available: false, rows: [], truncated: false } })));
  const buttons = [...host.querySelectorAll('nav button')];
  expect(buttons.map((button) => (button as HTMLButtonElement).disabled)).toEqual([false, false, false, true]);
  expect(host.querySelector('[data-info-view]')?.getAttribute('data-info-view')).toBe('team');
 } finally { await act(async () => root.unmount()); host.remove(); }
});

it('shows non-schedule-date operations, Taipei date headings, score filters and truncation last', async () => {
 const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
 const rows: OperationLogRow[] = [
  { id: 2, created_at: '2026-11-12T16:00:00Z', action: 'undo_score', division_id: 'd', match_no: 1, court_no: 3, detail: { score_a: 13, score_b: 5 } },
  { id: 1, created_at: '2026-11-12T15:59:59Z', action: 'future', division_id: 'd', match_no: null, court_no: null, detail: {} },
 ];
 try {
  await act(async () => root.render(createElement(InfoTab, { division: 'd', operationLog: { available: true, rows, truncated: true } })));
  expect([...host.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['11/13', '11/12']);
  expect(host.textContent).toContain('復原#1原 13：5');
  expect(host.querySelector('li time')?.textContent).toBe('00:00');
  expect(host.querySelector('p')?.textContent).toBe('更早的紀錄未顯示');
  expect(host.querySelector('p')?.nextElementSibling).toBeNull();
  const click = async (text: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click());
  await click('記分'); expect(host.querySelectorAll('li')).toHaveLength(1);
  await click('全部'); await click('更正'); expect(host.querySelectorAll('li')).toHaveLength(0);
  await click('全部'); await click('其他'); expect(host.querySelector('li')?.textContent).toContain('future');
 } finally { await act(async () => root.unmount()); host.remove(); }
});

it('keeps only the four info tabs in the non-printing nav', async () => {
 const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
 try {
  await act(async () => root.render(createElement(InfoTab, { tournamentId: 'tournament-396', division: '' })));
  const nav = host.querySelector('nav')!;
  expect(nav.classList.contains('no-print')).toBe(true);
  expect([...nav.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['隊伍', '成績總表', '賽制', '操作紀錄']);
  expect(nav.querySelector('a')).toBeNull();
 } finally { await act(async () => root.unmount()); host.remove(); }
});
