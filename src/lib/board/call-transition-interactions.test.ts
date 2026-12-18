// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boardFixture } from '@/app/style-check/board/fixture';
import styles from '@/app/(board)/board/[id]/board.module.css';
import { readFileSync } from 'node:fs';
const boardCss = readFileSync('src/app/(board)/board/[id]/board.module.css', 'utf8');
const mocks = vi.hoisted(() => ({ apply: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/ui/server-clock', () => ({ observeServerTime: vi.fn(), getServerNow: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/(app)/t/[id]/scoring/actions', () => ({ saveScore: vi.fn(), setMatchStart: vi.fn(), forfeitMatch: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/actions', () => ({ applyCalls: mocks.apply, setCourtDisabled: vi.fn() }));
vi.mock('@/app/(board)/board/[id]/CourtFire', () => ({ CourtFire: () => null }));
vi.mock('@/app/(board)/board/[id]/OpsTab', () => ({ OpsTab: () => null }));
vi.mock('@/app/(board)/board/[id]/InfoTab', () => ({ InfoTab: () => null }));
vi.mock('@/app/(board)/board/[id]/Announcements', () => ({ Announcements: () => null }));
import { Board } from '@/app/(board)/board/[id]/Board';

let host: HTMLDivElement, root: Root;
let reduce = false;
let preference: (() => void) | undefined;
const animations: { element: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; cancel: ReturnType<typeof vi.fn> }[] = [];
const base = boardFixture(16);
const query = (name: string) => host.querySelector<HTMLElement>(`.${styles[name]}`)!;
const click = async (element: HTMLElement) => act(async () => element.click());
const advance = async (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const cancel = () => [...host.querySelectorAll('button')].find((button) => button.textContent === '取消')!;
const board = () => host.querySelector<HTMLElement>('[data-board]')!;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers(); reduce = false; animations.length = 0; preference = undefined;
  vi.stubGlobal('matchMedia', () => ({ get matches() { return reduce; }, addEventListener: (_: string, callback: () => void) => { preference = callback; }, removeEventListener: vi.fn() }));
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    // jsdom has no pseudo layout; use its ordinary computed paint for snapshots.
    return originalComputed(element);
  });
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const animation = { element: this, frames, options, cancel: vi.fn() }; animations.push(animation); return animation;
  } });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const square = this.classList.contains(styles.courtSquare) || Boolean(this.closest(`.${styles.courtSquare}`));
    const width = square ? 72 : 600, height = square ? 72 : 48;
    const left = square ? 16 : 12, top = square ? 152 : 120;
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
const originalComputed = window.getComputedStyle.bind(window);
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});
async function render(previewOnly = true) {
  await act(async () => root.render(createElement(Board, { data: base, tournamentId: base.tournamentId, features: { announce: false, courtDisable: false }, previewOnly })));
}
it.each(['batch', 'court', 'match'])('routes %s entry through the slide and synchronized reverse morph', async (entry) => {
  await render();
  const trigger = entry === 'batch' ? query('batchButton') : entry === 'court'
    ? host.querySelector<HTMLElement>(`.${styles.court}.${styles.gy}`)!
    : host.querySelector<HTMLElement>(`.${styles.scheduleRow}.${styles.no}`)!;
  trigger.focus();
  await click(trigger);
  expect(board().dataset.callTransition).toBe('entering');
  expect(board().dataset.callMorphing).toBe('true');
  expect(query('callBody')).toBeTruthy();
  expect(animations.some(({ frames, options }) => options.duration === 280 && frames[0].width === `${600}${'px'}` && frames[1].width === `${72}${'px'}` && frames[1].left === `${16}${'px'}`)).toBe(true);
  expect(host.querySelector(`.${styles.callRowEntering}`)).toBeNull();
  expect(animations.some(({ element, options, frames }) => element.classList.contains(styles.callMiddle) && options.delay === undefined && options.duration === 280 && frames[0].transform)).toBe(true);
  expect(animations.some(({ element, options, frames }) => element.classList.contains(styles.subgroup) && options.duration === 280 && frames[0].height === `${0}${'px'}` && frames[1].height === 'var(--tap-min)')).toBe(true);
  expect(animations.every(({ options }) => options.duration === 280 && options.easing === 'cubic-bezier(0.16, 1, 0.3, 1)')).toBe(true);
  await advance(279); expect(board().dataset.callMorphing).toBe('true');
  await advance(1); expect(board().dataset.callTransition).toBeUndefined();
  if (entry === 'court') expect(document.activeElement).toBe(host.querySelector(`.${styles.courtSquare}[data-court="${trigger.dataset.court}"]`));
  else if (entry === 'match') expect(document.activeElement).toBe(trigger);
  else expect(query('callMiddle').contains(document.activeElement)).toBe(true);
  await click(cancel());
  expect(board().dataset.callTransition).toBe('leaving');
  expect(host.querySelector(`.${styles.callBody}`)).toBeNull();
  expect(board().dataset.callMorphing).toBe('true');
  expect(animations.some(({ frames }) => frames[0].transform === 'translateX(0)' && frames[1].transform === `translateX(${600}px)`)).toBe(true);
  await advance(279); expect(board().dataset.callMorphing).toBe('true');
  await advance(1); expect(board().dataset.callTransition).toBeUndefined();
  expect(host.querySelector(`.${styles.callMorph}`)).toBeNull();
  expect(animations.every((animation) => animation.cancel.mock.calls.length === 1)).toBe(true);
});
it.each(['reduce', 'unsupported'])('switches without animation when %s', async (fallback) => {
  if (fallback === 'reduce') reduce = true;
  else delete (Element.prototype as unknown as { animate?: unknown }).animate;
  await render(); await click(query('batchButton'));
  expect(query('callBody')).toBeTruthy(); expect(board().dataset.callTransition).toBeUndefined();
  await click(cancel()); expect(host.querySelector(`.${styles.callBody}`)).toBeNull();
  expect(animations).toHaveLength(0);
});
it('finishes superseded entry/exit and does not strand a shield on rapid clicks', async () => {
  await render(); await click(query('batchButton')); await click(cancel());
  await advance(120);
  await click(query('batchButton'));
  await advance(400);
  expect(query('callBody')).toBeTruthy(); expect(board().dataset.callTransition).toBeUndefined();
  await click(cancel()); await advance(400);
  expect(host.querySelector(`.${styles.callMorph}`)).toBeNull(); expect(board().dataset.callTransition).toBeUndefined();
});
it('cleans animations on a preference change, resize and unmount', async () => {
  await render(); await click(query('batchButton'));
  reduce = true; await act(async () => preference?.());
  expect(host.querySelector(`.${styles.callMorph}`)).toBeNull(); expect(board().dataset.callTransition).toBeUndefined();
  reduce = false; await click(cancel());
  await act(async () => window.dispatchEvent(new Event('resize')));
  expect(host.querySelector(`.${styles.callBody}`)).toBeNull(); expect(board().dataset.callTransition).toBeUndefined();
  await click(query('batchButton'));
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(animations.every((animation) => animation.cancel.mock.calls.length === 1)).toBe(true);
});

it('uses the same exit transition after a successful submit', async () => {
  mocks.apply.mockResolvedValue({ ok: true, revision: base.revision + 1 });
  await render(false);
  await click(host.querySelector<HTMLElement>(`.${styles.scheduleRow}.${styles.no}`)!);
  await advance(300);
  const submit = host.querySelector<HTMLButtonElement>(`.${styles.callFooter} > button:last-child`)!;
  expect(submit.disabled).toBe(false);
  await click(submit);
  expect(mocks.apply).toHaveBeenCalledOnce();
  expect(board().dataset.callTransition).toBe('leaving');
  await advance(400);
  expect(host.querySelector(`.${styles.callBody}`)).toBeNull();
  expect(board().dataset.callTransition).toBeUndefined();
});

it('does not clamp the select-all height while the call-mode layout is entering', async () => {
  await render(); await click(query('batchButton'));
  const subgroup = query('subgroup');
  expect(board().classList.contains(styles.callMode)).toBe(true);
  // Check the higher-specificity rule too: jsdom does not model the browser's
  // WAAPI layout or CSS specificity well enough to detect a 44px min-height.
  const callModeRule = boardCss.match(/\.callMode \.subgroup\s*\{([^}]+)\}/)![1];
  const sheet = document.createElement('style');
  sheet.textContent = `.${styles.callMode} .${styles.subgroup} { ${callModeRule} }`;
  document.head.append(sheet);
  try {
    expect(getComputedStyle(subgroup).minHeight).toBe('0');
    const grow = animations.find(({ element, frames }) => element === subgroup && frames[0].height === `${0}${'px'}`)!;
    expect(grow.options).toMatchObject({ duration: 280, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    expect(grow.frames[1].height).toBe('var(--tap-min)');
  } finally { sheet.remove(); }
});

it('keeps the call list open and requires a check before resubmitting a rest warning', async () => {
  mocks.apply.mockClear().mockResolvedValueOnce({
    status: 'needs_confirmation', revision: base.revision, warningKey: 'call-rest',
    warnings: [{ message: '甲隊在第 4 場後休息不足，最早 23:10 可開始', earliestStartAt: '2099-12-06T15:10:00Z' }],
  }).mockResolvedValueOnce({ ok: true, revision: base.revision + 1 });
  await render(false);
  await click(host.querySelector<HTMLElement>(`.${styles.scheduleRow}.${styles.no}`)!);
  await advance(300);
  const submit = host.querySelector<HTMLButtonElement>(`.${styles.callFooter} > button:last-child`)!;
  await click(submit);
  expect(query('callBody').textContent).toContain('甲隊在第 4 場後休息不足');
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(mocks.apply).toHaveBeenCalledOnce();
  await click(host.querySelector<HTMLInputElement>('input[aria-label="我已確認以上情況，仍要叫場"]')!);
  expect(submit.disabled).toBe(false);
  await click(submit);
  expect(mocks.apply.mock.calls[1][0].get('warningKey')).toBe('call-rest');
  expect(board().dataset.callTransition).toBe('leaving');
});

it('disables batch call controls immediately and delays the submit spinner while applyCalls is unresolved', async () => {
  let finish!: () => void;
  mocks.apply.mockClear().mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ ok: false, code: 'unknown' });
  }));
  await render(false);
  await click(query('batchButton'));
  await click(host.querySelector<HTMLElement>(`.${styles.scheduleRow}.${styles.no}`)!);
  await advance(300);
  const submit = host.querySelector<HTMLButtonElement>(`.${styles.callFooter} > button:last-child`)!;
  expect(submit.textContent).toBe('叫場（1 場）');
  expect(submit.disabled).toBe(false);
  try {
    await click(submit);
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect.soft(submit.disabled, '叫場確認按鈕立即停用').toBe(true);
    expect.soft(cancel().disabled, '叫場取消按鈕立即停用').toBe(true);
    expect(submit.getAttribute('aria-busy')).toBeNull();
    expect(submit.querySelector('svg')).toBeNull();
    await click(submit);
    expect(mocks.apply).toHaveBeenCalledOnce();
    await advance(151);
    expect.soft(submit.disabled, '等待期間叫場確認按鈕持續停用').toBe(true);
    expect.soft(submit.getAttribute('aria-busy'), '超過 150 毫秒後叫場確認按鈕為處理中').toBe('true');
    expect.soft(submit.querySelector('svg'), '超過 150 毫秒後顯示叫場載入圖示').not.toBeNull();

    await act(async () => finish());
    await advance(300);
    expect(submit.disabled).toBe(false);
    expect(cancel().disabled).toBe(false);
    expect(submit.getAttribute('aria-busy')).toBeNull();
    expect(submit.querySelector('svg')).toBeNull();
  } finally {
    await act(async () => finish?.());
  }
});
