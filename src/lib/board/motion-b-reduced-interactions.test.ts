// @vitest-environment jsdom
import { act, createElement as h, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dialog } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import { SwissChart as BoardSwissChart } from '@/app/(board)/board/[id]/charts/SwissChart';
import { SwissChart as OrganizerSwissChart } from '@/app/(app)/t/[id]/schedule-step/bracket/SwissChart';
import { EliminationChart as BoardEliminationChart } from '@/app/(board)/board/[id]/charts/EliminationChart';
import { EliminationChart as OrganizerEliminationChart } from '@/app/(app)/t/[id]/schedule-step/bracket/EliminationChart';
import { chartFixture } from '@/app/style-check/board/chart-fixture';

const reducedQuery = '(prefers-reduced-motion: reduce)';
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function preference(reduce: boolean) {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: reduce && media === reducedQuery, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
}

function pointer(target: Element, type: string) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
}

it.each([['DS', Dialog], ['Product', ProductDialog]] as const)('%s dialog only closes from a pointer press and click on the scrim', async (_, Component) => {
  const onClose = vi.fn();
  await act(async () => root.render(h<Required<Pick<ComponentProps<typeof ProductDialog>, 'open' | 'title' | 'onClose'>>>(Component, { open: true, title: '編輯', onClose }, h('input', { defaultValue: '未存內容' }))));
  const input = host.querySelector('input')!;
  const scrim = host.querySelector('[role="dialog"]')!.parentElement!;
  await act(async () => {
    pointer(input, 'pointerdown');
    pointer(scrim, 'pointerup');
    scrim.click();
    pointer(scrim, 'pointerdown');
    pointer(input, 'pointerup');
    scrim.click();
    pointer(scrim, 'pointerdown');
    pointer(scrim, 'pointercancel');
    scrim.click();
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(input.value).toBe('未存內容');

  await act(async () => {
    pointer(scrim, 'pointerdown');
    pointer(scrim, 'pointerup');
    scrim.click();
    scrim.click();
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('preserves Escape through the existing ProductDialog keyboard handler', async () => {
  const onClose = vi.fn();
  await act(async () => root.render(h(ProductDialog, { open: true, title: '編輯', onClose }, h('input'))));
  await act(async () => host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(onClose).toHaveBeenCalledOnce();
});

function scrollFixture() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(550);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(260);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(2000);
  const scroll = vi.fn();
  const prototype = HTMLElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'scrollTo');
  Object.defineProperty(prototype, 'scrollTo', { value: scroll, configurable: true });
  return {
    scroll,
    restore() {
      if (descriptor) Object.defineProperty(prototype, 'scrollTo', descriptor);
      else Reflect.deleteProperty(prototype, 'scrollTo');
    },
  };
}

async function assertScroll(selector: string, scroll: ReturnType<typeof vi.fn>, behavior: ScrollBehavior) {
  const button = host.querySelector<HTMLButtonElement>(selector);
  expect(button).not.toBeNull();
  scroll.mockClear();
  await act(async () => button!.click());
  expect(scroll).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ left: expect.any(Number), behavior }));
}

it.each([['board', BoardSwissChart], ['organizer', OrganizerSwissChart]] as const)('%s Swiss chart snaps from dots and arrows with reduced motion', async (_, Chart) => {
  const fixture = chartFixture('247')!.ops.charts![0];
  if (fixture.kind !== 'swiss') throw new Error('Expected a Swiss chart fixture');
  const { scroll, restore } = scrollFixture();
  try {
    preference(true);
    await act(async () => root.render(h<ComponentProps<typeof BoardSwissChart>>(Chart, { rounds: fixture.rounds, nextRound: null, onMatch: vi.fn(), onDrawNext: vi.fn() })));
    for (const selector of ['[aria-label="瑞士制輪次"] button:last-child', 'button[aria-label="下一輪"]']) {
      await assertScroll(selector, scroll, 'instant');
      preference(false);
      await assertScroll(selector, scroll, 'smooth');
      preference(true);
    }
  } finally { restore(); }
});

it.each([['board', BoardEliminationChart], ['organizer', OrganizerEliminationChart]] as const)('%s elimination chart still snaps with reduced motion', async (_, Chart) => {
  const fixture = chartFixture('239')!.ops.charts![0];
  if (fixture.kind !== 'elimination') throw new Error('Expected an elimination chart fixture');
  const { scroll, restore } = scrollFixture();
  try {
    preference(true);
    await act(async () => root.render(h<ComponentProps<typeof BoardEliminationChart>>(Chart, { chart: fixture, onMatch: vi.fn() })));
    await assertScroll('[aria-label="輪次"] button:last-child', scroll, 'instant');
    preference(false);
    await assertScroll('[aria-label="輪次"] button:last-child', scroll, 'smooth');
  } finally { restore(); }
});
