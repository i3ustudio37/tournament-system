// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SlidingIndicator } from '@/app/(board)/board/[id]/SlidingIndicator';
import { OpsTab } from '@/app/(board)/board/[id]/OpsTab';
import { opsFixture } from '@/app/style-check/board/ops-fixture';
import { CourtNameForm } from '@/app/(app)/t/[id]/ResourceAutosave';
import { TeamRoster } from '@/app/(app)/t/[id]/teams/TeamRoster';
import { EMPTY_TEAM_STAFF } from '@/lib/teams/staff';
import feedback from '@/app/(app)/feedback.module.css';
const mock = vi.hoisted(() => ({ phase: 'idle', query: new URLSearchParams() }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => mock.query }));
vi.mock('@/app/(app)/t/[id]/resource-actions', () => ({ renameCourt: vi.fn() }));
vi.mock('@/components/useSerialAutosave', () => ({ useSerialAutosave: () => ({ phase: mock.phase, value: 'Court', error: null, leaveMessage: null, notice: null, editor: { edit: vi.fn(), flush: vi.fn(), discard: vi.fn() } }) }));
let host: HTMLDivElement, root: Root;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
it('B5 observes the nav and each tab once, ignores unchanged callbacks, and re-aligns without interrupting a slide', async () => {
  let resize!: (entries: { target: Element }[]) => void;
  const observe = vi.fn(), unobserve = vi.fn(), disconnect = vi.fn();
  const observer = vi.fn(function (callback: (entries: { target: Element }[]) => void) { resize = callback; return { observe, unobserve, disconnect }; });
  vi.stubGlobal('ResizeObserver', observer);
  const color = 'background-color var(--dur-fast) var(--ease-standard)';
  const render = async (value: string) => act(async () => root.render(h('nav', null,
    h(SlidingIndicator, { value, className: 'indicator' }),
    h('button', { 'aria-current': value === 'a' ? 'page' : undefined }, 'A'),
    h('button', { 'aria-current': value === 'b' ? 'page' : undefined }, 'B'))));
  await render('a');
  const indicator = host.querySelector<HTMLElement>('.indicator')!;
  const nav = host.querySelector('nav')!;
  const [, b] = host.querySelectorAll('button');
  expect(indicator.style.transition).toBe(color);
  expect(observe).toHaveBeenCalledTimes(3);
  await render('b');
  resize([{ target: nav }, { target: b }]);
  expect(observer).toHaveBeenCalledOnce();
  expect(observe).toHaveBeenCalledTimes(3);
  expect(indicator.style.transition).toBe(`transform var(--dur-base) var(--ease-standard), ${color}`);
  // The selected tab grows (e.g. the 待處理 dot appears) mid-slide: re-align without restarting the running slide.
  const animations = vi.fn(() => [{ transitionProperty: 'transform', playState: 'running' }]);
  Object.defineProperty(indicator, 'getAnimations', { value: animations });
  Object.defineProperty(b, 'offsetWidth', { value: 90 });
  resize([{ target: b }]);
  expect(parseFloat(indicator.style.width)).toBe(90);
  expect(indicator.style.transition).toBe(`transform var(--dur-base) var(--ease-standard), ${color}`);
  // After the slide has ended, a resize snaps into place instead of gliding.
  animations.mockReturnValue([]);
  Object.defineProperty(nav, 'offsetWidth', { value: 200 });
  resize([{ target: nav }]);
  expect(indicator.style.transition).toBe(color);

  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const [a] = host.querySelectorAll('button');
  const offset = 32;
  Object.defineProperty(a, 'offsetLeft', { value: offset });
  await render('a');
  expect(indicator.style.transition).toBe('background-color var(--dur-fade-fast) var(--ease-standard)');
  expect(indicator.style.transform).toBe(`translateX(${offset}px)`);
});
it('B7 mounts progress directly at scaleX and updates the same bar', async () => {
  const ops = opsFixture;
  const props = { ops, onMatch: vi.fn(), initialView: 'rank' as const };
  await act(async () => root.render(h(OpsTab, props)));
  const bar = host.querySelector<HTMLElement>('[role="progressbar"] i')!;
  const value = ops.list.today.total ? Math.round(ops.list.today.played / ops.list.today.total * 100) / 100 : 0;
  expect(bar.style.transform).toBe(`scaleX(${value})`);
  expect(bar.style.animation).toBe('');
  await act(async () => root.render(h(OpsTab, { ...props, ops: { ...ops, list: { ...ops.list, today: { played: 1, total: 2 } } } })));
  expect(host.querySelector('[role="progressbar"] i')).toBe(bar);
  expect(bar.style.transform).toBe('scaleX(0.5)');
});
it('B10 keeps the live region while switching spinner to saved fade-in', async () => {
  const props = { tournamentId: 'test', court: { id: 'court', courtNo: 1, name: 'Court' } };
  mock.phase = 'idle';
  await act(async () => root.render(h(CourtNameForm, props)));
  const live = host.querySelector('[role="status"]')!;
  mock.phase = 'saving';
  await act(async () => root.render(h(CourtNameForm, props)));
  expect(host.querySelector('[role="status"]')).toBe(live);
  expect(live.querySelector(`.${feedback.spinner}`)).not.toBeNull();
  mock.phase = 'saved';
  await act(async () => root.render(h(CourtNameForm, props)));
  expect(host.querySelector('[role="status"]')).toBe(live);
  expect(live.querySelector(`.${feedback.saved}`)?.textContent).toBe('已儲存');
});
it('B9 highlights a newly inserted team through the client slot wrapper, skipping initial rows', async () => {
  const a = { id: 'a', name: 'A', teamNo: 1, seed: null, org: null, ...EMPTY_TEAM_STAFF };
  const render = async (teams: typeof a[]) => act(async () => root.render(h(TeamRoster, { teams, divisionName: 'A', renderControls: () => h('button', null, 'Controls') })));
  await render([a]);
  expect(host.querySelector(`.${feedback.rowSuccess}`)).toBeNull();
  await render([a, { ...a, id: 'b', name: 'B' }]);
  expect(host.querySelectorAll(`.${feedback.rowSuccess}`)).toHaveLength(1);
  expect(host.querySelector(`.${feedback.rowSuccess}`)?.textContent).toContain('B');
});
