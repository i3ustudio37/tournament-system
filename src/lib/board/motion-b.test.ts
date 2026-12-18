// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { newRowIds } from './new-row-ids';
import { unitFocusTarget } from '../tournaments/unit-focus';
import { TournamentUnitsFields } from '@/app/(app)/t/[id]/TournamentUnitsFields';
import { highlightSavedRow } from '@/app/(app)/row-success';
import feedback from '@/app/(app)/feedback.module.css';
vi.mock('server-only', () => ({}));
let host: HTMLDivElement; let root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
it('detects only inserted ids after the first snapshot', () => {
  const initial = [{ id: 'a' }];
  expect([...newRowIds(null, initial)]).toEqual([]);
  expect([...newRowIds(initial, [...initial])]).toEqual([]);
  expect([...newRowIds(initial, [{ id: 'b' }, ...initial])]).toEqual(['b']);
});
it('chooses next, previous, then add after removal', () => {
  expect(unitFocusTarget([0, 1, 2], 1)).toBe(2);
  expect(unitFocusTarget([0, 1], 1)).toBe(0);
  expect(unitFocusTarget([0], 0)).toBeNull();
});
it('animates added unit rows, focuses immediately, and transfers focus on deletion', async () => {
  await act(async () => root.render(createElement(TournamentUnitsFields, { units: {} })));
  const group = host.querySelector('fieldset')!;
  const add = group.querySelector<HTMLButtonElement>('[data-unit-add] button')!;
  expect(group.querySelector(`.${feedback.unitIn}`)).toBeNull();
  for (let i = 0; i < 3; i++) await act(async () => add.click());
  const inputs = [...group.querySelectorAll('input')];
  expect(document.activeElement).toBe(inputs[2]);
  expect(group.querySelectorAll(`.${feedback.unitIn}`)).toHaveLength(3);
  await act(async () => group.querySelectorAll<HTMLButtonElement>('li button')[1].click());
  expect(document.activeElement).toBe(inputs[2]);
  await act(async () => group.querySelectorAll<HTMLButtonElement>('li button')[1].click());
  expect(document.activeElement).toBe(inputs[0]);
  await act(async () => group.querySelector<HTMLButtonElement>('li button')!.click());
  expect(document.activeElement).toBe(add);
});
it.each(['<table><tbody><tr><td><button></button></td></tr></tbody></table>', '<article class="schedule-cell"><button></button></article>', '<div data-status="done"><button></button></div>'])('highlights only the successful containing match in each view: %s', (markup) => {
  host.innerHTML = markup;
  const button = host.querySelector('button')!;
  expect(host.querySelector(`.${feedback.rowSuccess}`)).toBeNull();
  highlightSavedRow(button);
  const row = host.querySelector(`.${feedback.rowSuccess}`)!;
  expect(row).not.toBeNull();
  row.dispatchEvent(new Event('animationend'));
  expect(host.querySelector(`.${feedback.rowSuccess}`)).toBeNull();
});
it('keeps movement off and restores organizer feedback as finite color and opacity animations', () => {
  const paths = ['src/app/(app)/feedback.module.css', 'src/app/(board)/board/[id]/notices.module.css', 'src/app/(board)/board/[id]/board.module.css'];
  const css = paths.map((path) => readFileSync(path, 'utf8'));
  const newNames = ['copySuccessIn', 'savedIn', 'feedbackSpin', 'unitIn', 'rowSuccess', 'menuIn', 'tabIn', 'announcementHighlight', 'announcementIn'];
  for (const source of css) {
    expect(source).not.toMatch(/transition:\s*all\b/);
    expect(source).toContain('prefers-reduced-motion: reduce');
    for (const match of source.matchAll(/@keyframes (\w+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
      if (!newNames.includes(match[1])) continue;
      const properties = [...match[2].matchAll(/([\w-]+)\s*:/g)].map((entry) => entry[1]);
      expect(properties.every((property) => ['transform', 'opacity', 'background-color', 'clip-path'].includes(property))).toBe(true);
    }
  }
  expect(css[0]).toContain('.copySuccess, .spinner, .unitIn { animation: none; }');
  expect(css[0]).toContain('.saved, .advanceIn { animation: savedIn 120ms var(--ease-out) 0s 1 both !important; }');
  expect(css[0]).toContain('.rowSuccess, tr.rowSuccess > td { animation: rowSuccessReduced 120ms var(--ease-standard) 300ms 1 both !important; }');
});
