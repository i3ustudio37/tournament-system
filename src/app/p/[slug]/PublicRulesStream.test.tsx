// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { clone } from '@participant/__fixtures__/snapshots';
import { InfoBody } from './phone/info/InfoBody';
import { PublicInfoTabs } from './PublicInfoTabs';
import { PublicRulesStream, type RulesContent } from './PublicRulesStream';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let query = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(query) }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  query = '';
});

function mount(initial: Promise<RulesContent>, retryRulesAction = vi.fn<() => Promise<RulesContent>>()) {
  return act(async () => root.render(
    <PublicRulesStream stream={{ initial, retryRulesAction }}>
      <PublicInfoTabs roster={<p>隊伍名單內容</p>} event={<p>賽事資訊內容</p>} />
    </PublicRulesStream>,
  ));
}

function button(text: string) {
  const control = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === text);
  if (!control) throw new Error(`Missing button: ${text}`);
  return control;
}

function status() {
  return Array.from(container.querySelectorAll('[role="status"]'))
    .find((node) => !node.closest('[style*="display: none"]'))?.textContent;
}

it('shows loading, keeps retry available after failure, and replaces it with loaded rules', async () => {
  const initial = Promise.withResolvers<RulesContent>();
  const attempt = Promise.withResolvers<RulesContent>();
  const retry = vi.fn(() => attempt.promise);
  await mount(initial.promise, retry);
  await act(async () => button('競賽規程').click());
  expect(status()).toBe('載入競賽規程中');

  await act(async () => initial.resolve({ status: 'failed' }));
  expect(status()).toBe('無法載入競賽規程');
  await act(async () => button('重試').click());
  expect(retry).toHaveBeenCalledOnce();
  expect(status()).toBe('載入競賽規程中');

  await act(async () => attempt.resolve({ status: 'available', desktop: <p>規程內容</p>, phone: null }));
  expect(container.textContent).toContain('規程內容');
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(button('競賽規程').getAttribute('aria-pressed')).toBe('true');
});

it('returns to the roster and transfers focus if the selected rules are absent', async () => {
  const initial = Promise.withResolvers<RulesContent>();
  await mount(initial.promise);
  const rules = button('競賽規程');
  await act(async () => {
    rules.focus();
    rules.click();
  });
  await act(async () => initial.resolve({ status: 'absent' }));

  expect(rules.isConnected).toBe(false);
  const roster = button('隊職員名單');
  expect(roster.getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(roster);
});

it('keeps the active rules attempt when a scoreboard refresh supplies another result', async () => {
  const initial = Promise.withResolvers<RulesContent>();
  const refreshed = Promise.resolve<RulesContent>({ status: 'available', desktop: <p>輪詢取得的規程</p>, phone: null });
  const renewed = Promise.resolve<RulesContent>({ status: 'available', desktop: <p>重試取得的規程</p>, phone: null });
  const retry = vi.fn(() => renewed);
  await mount(initial.promise, retry);
  await act(async () => button('競賽規程').click());

  await mount(refreshed, retry);
  expect(status()).toBe('載入競賽規程中');
  await act(async () => initial.resolve({ status: 'failed' }));
  expect(status()).toBe('無法載入競賽規程');
  expect(container.textContent).not.toContain('輪詢取得的規程');

  await act(async () => button('重試').click());
  expect(container.textContent).toContain('重試取得的規程');
  expect(status()).toBeUndefined();
});

it.each(['legacy', 'wide'] as const)('keeps the %s rules tab out of the DOM after three absent refreshes and restores it on publication', async (layout) => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
  const retryRulesAction = vi.fn<() => Promise<RulesContent>>();
  const render = (initial: Promise<RulesContent>) => act(async () => root.render(
    <PublicRulesStream stream={{ initial, retryRulesAction }}>
      {layout === 'wide' ? <InfoBody snapshot={clone()} /> : <PublicInfoTabs roster={null} event={null} />}
    </PublicRulesStream>,
  ));
  const rulesTabs = () => [...container.querySelectorAll('button')].filter(node => node.textContent === '競賽規程');
  await render(Promise.resolve({ status: 'absent' }));
  expect(rulesTabs()).toHaveLength(0);
  const inserted: Node[] = [];
  const observer = new MutationObserver(records => {
    for (const record of records) {
      inserted.push(...[...record.addedNodes].filter(node => node.textContent?.includes('競賽規程')));
    }
  });
  observer.observe(container, { childList: true, subtree: true });
  try {
    for (let i = 0; i < 3; i++) {
      await render(Promise.resolve({ status: 'absent' }));
      expect(rulesTabs()).toHaveLength(0);
    }
    expect(inserted).toHaveLength(0);
  } finally {
    observer.disconnect();
  }
  await render(Promise.resolve({ status: 'available', desktop: <p>已公開</p>, phone: <p>已公開</p> }));
  expect(rulesTabs()).toHaveLength(1);
});

it('opens a wide rules deep link immediately and focuses Other when no rules are published', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
  query = 'info=rules';
  const initial = Promise.withResolvers<RulesContent>();
  await mountInfo(initial.promise);
  expect(button('競賽規程').getAttribute('aria-selected')).toBe('true');
  expect(status()).toBe('載入競賽規程中');
  await act(async () => initial.resolve({ status: 'absent' }));
  const other = button('其他資訊');
  expect(other.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(other);
  expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain('日期');
});

it('keeps a narrow rules deep link on Other with the rules at the bottom', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  query = 'info=rules';
  await mountInfo(Promise.resolve({ status: 'available', desktop: null, phone: <p>頁尾規程</p> }));
  expect(button('其他資訊').getAttribute('aria-selected')).toBe('true');
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3);
  expect(container.querySelector('[role="tabpanel"]')?.lastElementChild?.textContent).toBe('頁尾規程');
});

function mountInfo(initial: Promise<RulesContent>) {
  return act(async () => root.render(
    <PublicRulesStream stream={{ initial, retryRulesAction: vi.fn() }}>
      <InfoBody snapshot={clone()} />
    </PublicRulesStream>,
  ));
}
