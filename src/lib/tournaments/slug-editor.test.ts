// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ renameTournamentSlug: vi.fn() }));

import { SlugEditor } from '@/app/(app)/t/[id]/publish/SlugEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const INVALID = '只能用小寫英文、數字、連字號，6–64 字；連字號不能放頭尾或連用';
const HINT = '小寫英文、數字、連字號，6–64 字';
let host: HTMLDivElement;
let root: Root;

async function mount(isPublished: boolean) {
  await act(async () => root.render(createElement(SlugEditor, {
    tournamentId: 'tournament-410', slug: 'starfield-12', isPublished, saveAction: mocks.renameTournamentSlug,
  })));
}
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label)!;
const input = () => dialog()!.querySelector<HTMLInputElement>('input[aria-label="賽事代碼"]')!;
async function type(value: string) {
  const field = input();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  await act(async () => { field.dispatchEvent(new Event('input', { bubbles: true })); });
}
/** The lines under the input, in order. */
const lines = () => [...document.getElementById(input().getAttribute('aria-describedby')!)!.children].map(item => item.textContent);
async function click(label: string) { await act(async () => button(label).click()); }

beforeEach(() => {
  mocks.renameTournamentSlug.mockReset();
  host = document.createElement('div'); document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('opens prefilled with the current code, a hidden label and the rule hint', async () => {
  await mount(true);
  expect(dialog()).toBeNull();
  await click('修改');
  expect(dialog()!.querySelector('h2')!.textContent).toBe('修改賽事代碼');
  expect(input().value).toBe('starfield-12');
  expect(dialog()!.querySelector('label')).toBeNull();
  expect(lines()).toEqual([HINT]);
  expect([...dialog()!.querySelectorAll('button')].map(item => item.textContent).filter(Boolean)).toEqual(['取消', '儲存']);
});

it('lowers capitals as typed and shows the format error in place for other characters', async () => {
  await mount(true);
  await click('修改');
  await type('Spring-CUP');
  expect(input().value).toBe('spring-cup');
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
  await type('spring cup');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe(INVALID);
  expect(lines()).toEqual([INVALID]);
  expect(input().getAttribute('aria-invalid')).toBe('true');
});

it('stops a malformed code on 儲存 without calling the server', async () => {
  await mount(false);
  await click('修改');
  await type('ab--cd');
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
  await click('儲存');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe(INVALID);
  expect(mocks.renameTournamentSlug).not.toHaveBeenCalled();
  await type('ab-cd-ef');
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
});

it('closes without saving when the code is unchanged', async () => {
  await mount(true);
  await click('修改');
  await click('儲存');
  expect(dialog()).toBeNull();
  expect(mocks.renameTournamentSlug).not.toHaveBeenCalled();
});

it('before publishing, 儲存 sends the typed code without a confirmation', async () => {
  mocks.renameTournamentSlug.mockResolvedValue({ error: null, savedAt: 1 });
  await mount(false);
  await click('修改');
  await type('spring-cup-2026');
  await click('儲存');
  expect(mocks.renameTournamentSlug).toHaveBeenCalledTimes(1);
  const data = mocks.renameTournamentSlug.mock.calls[0][1] as FormData;
  expect(data.get('slug')).toBe('spring-cup-2026');
  expect(data.get('tournamentId')).toBe('tournament-410');
  expect(dialog()).toBeNull();
});

it('after publishing, 儲存 asks first; 取消 returns to the edit dialog, 改代碼 sends', async () => {
  mocks.renameTournamentSlug.mockResolvedValue({ error: null, savedAt: 1 });
  await mount(true);
  await click('修改');
  await type('spring-cup-2026');
  await click('儲存');
  expect(mocks.renameTournamentSlug).not.toHaveBeenCalled();
  expect(dialog()!.querySelector('h2')!.textContent).toBe('改賽事代碼？');
  expect(dialog()!.textContent).toContain('舊的連結、印好的 QR 和 App 裡已加入的人，都要改用新代碼。');
  await click('取消');
  expect(input().value).toBe('spring-cup-2026');
  await click('儲存');
  await click('改代碼');
  expect(mocks.renameTournamentSlug).toHaveBeenCalledTimes(1);
  expect((mocks.renameTournamentSlug.mock.calls[0][1] as FormData).get('slug')).toBe('spring-cup-2026');
  expect(dialog()).toBeNull();
});

it('shows a server error in the same line under the input, with the hint, until the code is edited', async () => {
  mocks.renameTournamentSlug.mockResolvedValue({ error: '這個代碼已被使用', savedAt: null });
  await mount(true);
  await click('修改');
  await type('spring-cup-2026');
  await click('儲存');
  await click('改代碼');
  expect(dialog()!.querySelector('h2')!.textContent).toBe('修改賽事代碼');
  expect(lines()).toEqual(['這個代碼已被使用', HINT]);
  await type('spring-cup-2027');
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
});

it('Enter saves through the same checks instead of submitting directly', async () => {
  await mount(true);
  await click('修改');
  await type('spring-cup-2026');
  await act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(mocks.renameTournamentSlug).not.toHaveBeenCalled();
  expect(dialog()!.querySelector('h2')!.textContent).toBe('改賽事代碼？');
});
