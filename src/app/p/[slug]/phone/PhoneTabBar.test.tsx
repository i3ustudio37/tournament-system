// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { PhoneTabBar, type PhoneTab } from './PhoneTabBar';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TABS: PhoneTab[] = [
  { value: 'now', label: '現在', href: '/p/x' }, { value: 'schedule', label: '賽程', href: '/p/x?view=schedule' },
  { value: 'bracket', label: '賽程圖', href: '/p/x?view=bracket' }, { value: 'standings', label: '排名', href: '/p/x?view=standings' },
  { value: 'info', label: '資訊', href: '/p/x?view=info' },
];
let root: Root | null = null, host: HTMLDivElement;
afterEach(async () => { await act(async () => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const realTabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
const bar = (active: PhoneTab['value']) => <PhoneTabBar tabs={TABS} active={active} />;
async function mount(active: PhoneTab['value']) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  host.addEventListener('click', event => event.preventDefault()); // jsdom cannot navigate
  await act(async () => root!.render(bar(active)));
}

it('server markup has one tab bar with five labels and paints the selected tab before measurement', () => {
  const html = renderToString(bar('schedule'));
  const dom = document.createElement('div'); dom.innerHTML = html;
  const nav = dom.querySelector('nav[data-phone-tab-bar]');
  expect(nav?.getAttribute('aria-label')).toBe('賽事分頁');
  expect([...nav!.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(TABS.map(tab => tab.label));
  const selected = dom.querySelector('[aria-selected="true"]')!;
  expect(selected.id).toBe('phone-tab-schedule');
  expect(selected.getAttribute('data-visual-selected')).toBe('true');
  expect(dom.querySelector('[role="tablist"]')!.hasAttribute('data-indicator-ready')).toBe(false);
  expect(dom.querySelector<HTMLElement>('[data-segment-indicator]')!.style.visibility).toBe('hidden');
});

it('places a hidden, non-interactive pill and a selected-colour label layer once measured', async () => {
  await mount('now');
  const track = host.querySelector<HTMLElement>('[role="tablist"]')!, indicator = track.querySelector<HTMLElement>('[data-segment-indicator]')!;
  expect(track.getAttribute('data-indicator-ready')).toBe('true');
  expect(indicator.getAttribute('aria-hidden')).toBe('true'); expect(indicator.style.pointerEvents).toBe('none'); expect(indicator.style.visibility).toBe('visible');
  expect(realTabs().every(tab => tab.getAttribute('data-visual-selected') === 'false')).toBe(true);
  const copies = [...track.querySelectorAll<HTMLElement>('[data-segment-labels] > *')];
  expect(copies.map(copy => copy.textContent)).toEqual(TABS.map(tab => tab.label));
  expect(copies.every(copy => !copy.hasAttribute('href') && !copy.hasAttribute('role') && !copy.hasAttribute('tabindex'))).toBe(true);
});

it('selection updates on click, before the address bar catches up, and follows active afterwards', async () => {
  await mount('now');
  const standings = realTabs()[3];
  await act(async () => { standings.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
  expect(standings.getAttribute('aria-selected')).toBe('true'); expect(standings.getAttribute('aria-current')).toBe('page');
  expect(realTabs()[0].getAttribute('aria-selected')).toBe('false');
  await act(async () => root!.render(bar('standings')));
  expect(realTabs().filter(tab => tab.getAttribute('aria-selected') === 'true').map(tab => tab.id)).toEqual(['phone-tab-standings']);
  await act(async () => root!.render(bar('info')));
  expect(realTabs().filter(tab => tab.getAttribute('aria-selected') === 'true').map(tab => tab.id)).toEqual(['phone-tab-info']);
});

it('keeps the same tab bar instance when active changes', async () => {
  await mount('now');
  const track = host.querySelector('[role="tablist"]'), first = realTabs()[0];
  await act(async () => root!.render(bar('schedule')));
  expect(host.querySelector('[role="tablist"]')).toBe(track); expect(realTabs()[0]).toBe(first);
});

it.each(['spring', 'reduce', 'fallback'])('%s: animates the pill and labels, or does nothing without Element.animate', async mode => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: mode === 'reduce' }) });
  const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => { void _frames; void _options; return { cancel: vi.fn() }; });
  if (mode === 'fallback') delete (Element.prototype as { animate?: unknown }).animate;
  else Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
  await mount('now');
  await act(async () => root!.render(bar('standings')));
  if (mode === 'fallback') return;
  expect(animate).toHaveBeenCalledTimes(2);
  if (mode === 'reduce') expect(animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' });
  else { expect(animate.mock.calls[0][1]).toEqual({ duration: 480, easing: 'linear' }); expect(animate.mock.calls[1][0].at(-1)).toHaveProperty('clipPath'); }
});
