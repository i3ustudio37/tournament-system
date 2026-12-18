// @vitest-environment jsdom
import '@/lib/configured-deployment.fixture';
import { deployment } from '@/lib/deployment';
import { completeSheetClose } from './test-helpers';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { twoDivisions } from '@participant/__fixtures__/snapshots';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { glyphs } from '@/ds/icons/glyphs';
import { toPublicTournamentV1 } from '@/lib/public/contract/to-v1';
import type { PublicBoardView } from '@/lib/public/board';
import { PhoneLiveProvider, usePublishOffline } from './live-context';
import { PhoneBoard } from './PhoneBoard';
import { BottomSheet } from './BottomSheet';
import { PhoneLayer } from './PhoneLayer';
import { nowIso } from './test-helpers';

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/p/2026-open-k3m9px',
}));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, ...props }: { href: string }) => createElement('a', { href, ...props }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = '2026-open-k3m9px';
const SEEN_KEY = `bocce-announcements-seen:${CODE}`;
const ANN = [
  { id: 'a3', body: '第三則', createdAt: '2026-08-01T05:30:00.000Z' },
  { id: 'a2', body: '第二則', createdAt: '2026-08-01T04:00:00.000Z' },
  { id: 'a1', body: '第一則', createdAt: '2026-08-01T01:00:00.000Z' },
];
const HREFS: Record<PublicBoardView, string> = {
  now: `/p/${CODE}`, schedule: `/p/${CODE}?view=schedule`, bracket: `/p/${CODE}?view=bracket`,
  standings: `/p/${CODE}?view=standings`, info: `/p/${CODE}?view=info`,
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36';

let root: Root | null = null;
let container: HTMLDivElement;

function snapshot(announcements = ANN) {
  return toPublicTournamentV1({ ...fixtureBoard(), announcements, readAt: nowIso() });
}

async function mount(announcements = ANN, extra?: ReactElement, view: PublicBoardView = 'now') {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <PhoneLiveProvider>
        {extra}
        <PhoneBoard snapshot={snapshot(announcements)} view={view} hrefs={HREFS} />
      </PhoneLiveProvider>,
    );
  });
}

const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const text = (selector: string) => q(selector)?.textContent ?? null;
async function click(selector: string) {
  const element = q(selector);
  if (element === null) throw new Error(`missing ${selector}`);
  await act(async () => { element.click(); });
  await completeSheetClose();
}
const join = () => click('button[aria-label="加入我的賽況"]');
const seen = () => localStorage.getItem(SEEN_KEY);
async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

beforeEach(() => {
  router.refresh.mockReset();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
  vi.restoreAllMocks();
  Object.defineProperty(window.navigator, 'userAgent', { value: 'jsdom', configurable: true });
});

describe('header and tab bar', () => {
  it('shows the name, status line, plus and menu for a tournament that is not joined', async () => {
    await mount();
    expect(text('[data-phone-header] h1')).toBe('2026 夏季公開賽');
    expect(text('[data-phone-header] p')).toMatch(/^更新於 \d\d:\d\d$/);
    const plus = q('button[aria-label="加入我的賽況"] svg');
    expect(plus?.getAttribute('width')).toBe('22');
    expect(plus?.querySelector('path')?.getAttribute('d')).toBe(glyphs.plus.elements[0].attrs.d);
    expect(q('button[aria-label="重新整理"]')).toBeNull();
    expect(q('button[aria-label="設定"]')).not.toBeNull();
    expect(q('[data-phone-bell]')).toBeNull();
  });

  it('swaps the plus for the refresh glyph once joined', async () => {
    await mount();
    await join();
    const refresh = q('button[aria-label="重新整理"] svg');
    expect(refresh?.getAttribute('width')).toBe('22');
    expect(refresh?.querySelector('path')?.getAttribute('d')).toBe(glyphs.refresh.elements[0].attrs.d);
    expect(q('button[aria-label="加入我的賽況"]')).toBeNull();
  });

  it('shows the compact wave while refreshing and restores the refresh glyph on completion', async () => {
    let finish!: () => void;
    router.refresh.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    await mount();
    await join();
    await click('button[aria-label="重新整理"]');

    expect(text('[data-phone-header] p')).toBe('更新中…');
    expect(q('button[aria-label="重新整理"]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('button[aria-label="重新整理"] svg')).toBeNull();
    const loader = q('[data-phone-header] [role="status"][data-active]');
    expect(loader?.querySelector('[aria-hidden="true"]')?.children).toHaveLength(5);
    expect(loader?.textContent).toBe('載入中');

    await act(async () => finish());
    expect(q('[data-phone-header] [role="status"]')).toBeNull();
    expect(q('button[aria-label="重新整理"] svg path')?.getAttribute('d')).toBe(glyphs.refresh.elements[0].attrs.d);
  });

  it('says the tournament is finished when every match is done', async () => {
    const done = toPublicTournamentV1({ ...fixtureBoard(), matches: fixtureBoard().matches.map((m) => ({ ...m, status: 'done', scoreA: 13, scoreB: 5 })) });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<PhoneLiveProvider><PhoneBoard snapshot={done} view="now" hrefs={HREFS} /></PhoneLiveProvider>);
    });
    expect(text('[data-phone-header] p')).toBe('全部比賽已結束');
  });

  it('says offline when the one LiveStatus reports it, and recovers', async () => {
    let setOffline: (value: boolean) => void = () => undefined;
    const { useState } = await import('react');
    function Reporter() {
      const [offline, set] = useState(false);
      setOffline = set;
      usePublishOffline(offline);
      return null;
    }
    await mount(ANN, <Reporter />);
    await act(async () => setOffline(true));
    expect(text('[data-phone-header] p')).toMatch(/^離線，資料更新於 /);
    await act(async () => setOffline(false));
    expect(text('[data-phone-header] p')).toMatch(/^更新於 /);
  });

  it('draws five tabs with phone- ids, the selected one marked', async () => {
    await mount(ANN, undefined, 'standings');
    const tabs = [...document.querySelectorAll('[data-phone-dock] > [data-phone-tab-bar] [role=tab]')];
    expect(tabs.map((t) => t.textContent)).toEqual(['現在', '賽程', '賽程圖', '排名', '資訊']);
    expect(tabs.map((t) => t.id)).toEqual(['now', 'schedule', 'bracket', 'standings', 'info'].map((v) => `phone-tab-${v}`));
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'false', 'false', 'true', 'false']);
    expect(tabs[1].getAttribute('href')).toBe(HREFS.schedule);
    expect(tabs.every(tab => tab.querySelector('svg[width="24"][stroke-width="2"] g[transform*="skewX(-10)"]'))).toBe(true);
    const copies = [...document.querySelectorAll('[data-phone-tab-bar] [data-segment-copy][data-visual-selected="true"]')];
    expect(copies.map(copy => copy.textContent)).toEqual(tabs.map(tab => tab.textContent));
    expect(copies[0]?.querySelector('svg circle')).not.toBeNull();
  });
});

describe('window scroll chrome collapse', () => {
  let frame: FrameRequestCallback | null;
  let phone: boolean;
  let mediaChange: (() => void) | undefined;

  beforeEach(() => {
    frame = null;
    phone = true;
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      get matches() { return phone; },
      addEventListener: (_: string, callback: () => void) => { mediaChange = callback; },
      removeEventListener: vi.fn(),
    })));
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frame = callback; return 1; });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => { frame = null; });
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(600);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1600);
  });

  afterEach(() => vi.unstubAllGlobals());

  async function scroll(y: number) {
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(y);
    await act(async () => {
      window.dispatchEvent(new Event('scroll'));
      const callback = frame;
      frame = null;
      callback?.(0);
    });
  }

  function expectCollapsed(value: boolean) {
    for (const selector of ['[data-phone-header]', '[data-phone-dock]']) {
      expect(q(selector)?.hasAttribute('data-collapsed')).toBe(value);
    }
  }

  it('collapses on downward window scroll, restores upward and at the top', async () => {
    await mount();
    await scroll(8);
    expectCollapsed(false);
    await scroll(9);
    expectCollapsed(true);
    expect(q('[data-phone-header]')?.hasAttribute('inert')).toBe(true);
    await scroll(1);
    expectCollapsed(true);
    await scroll(0.5);
    expectCollapsed(false);
    await scroll(100);
    expectCollapsed(true);
    await scroll(0);
    expectCollapsed(false);
  });

  it.each(['schedule', 'info'] as const)('keeps the %s sticky filters available while the header collapses and restores', async (view) => {
    await mount(ANN, undefined, view);
    const divisions = {
      all: HREFS[view],
      divisions: { 'div-1': `${HREFS[view]}&d=div-1`, 'div-2': `${HREFS[view]}&d=div-2` },
    };
    await act(async () => {
      root!.render(<PhoneLiveProvider><PhoneBoard snapshot={twoDivisions()} view={view} hrefs={HREFS}
        divisionHrefs={divisions} infoDivisionHrefs={divisions} bracketDivisionHrefs={divisions} /></PhoneLiveProvider>);
    });
    const chips = q('[role="group"][aria-label="組別"]');
    expect(chips).not.toBeNull();
    const filters = view === 'info' ? [chips!, q('[aria-label="資訊內容"]')!.parentElement!] : [chips!];
    function expectFiltersAvailable() {
      for (const filter of filters) {
        expect(filter.isConnected).toBe(true);
        expect(filter.hasAttribute('data-collapsed')).toBe(false);
        expect(filter.closest('[inert], [hidden], [aria-hidden="true"]')).toBeNull();
      }
      expect(chips!.querySelectorAll('a').length).toBeGreaterThan(0);
    }
    expectFiltersAvailable();
    await scroll(100);
    expectCollapsed(true);
    expect(q('[data-phone-header]')?.hasAttribute('inert')).toBe(true);
    expectFiltersAvailable();
    await scroll(90);
    expectCollapsed(false);
    expect(q('[data-phone-header]')?.hasAttribute('inert')).toBe(false);
    expectFiltersAvailable();
  });

  it('never collapses on the bracket tab', async () => {
    await mount(ANN, undefined, 'bracket');
    await scroll(200);
    expectCollapsed(false);
  });

  it('leaves all five tabs and the bell in the wide dock when scrolling', async () => {
    phone = false;
    await mount();
    await join();
    await scroll(200);
    expectCollapsed(false);
    const dock = q('[data-phone-dock]');
    expect(dock?.querySelectorAll('[role=tab]')).toHaveLength(5);
    expect(dock?.querySelector('[data-phone-bell]')?.nextElementSibling).toBe(q('[data-phone-tab-bar]'));
    await click('[data-phone-bell]');
    expect(text('dialog[aria-label="未讀公告"][open]')).toContain('第三則');
  });

  it('restores on a tab change and starts a fresh direction threshold', async () => {
    await mount();
    await scroll(100);
    expectCollapsed(true);
    q('#phone-tab-schedule')!.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await click('#phone-tab-schedule');
    await act(async () => {
      root!.render(<PhoneLiveProvider><PhoneBoard snapshot={snapshot()} view="schedule" hrefs={HREFS} /></PhoneLiveProvider>);
    });
    expectCollapsed(false);
    await scroll(108);
    expectCollapsed(false);
    await scroll(109);
    expectCollapsed(true);
  });

  it('restores when PhoneLayer opens and stays expanded while it is open', async () => {
    await mount();
    await scroll(100);
    expectCollapsed(true);
    await click('[data-phone-menu]');
    expectCollapsed(false);
    await scroll(200);
    expectCollapsed(false);
  });

  it('restores for the unread sheet and resets tracking after it closes', async () => {
    await mount();
    await join();
    await scroll(100);
    expectCollapsed(true);
    await click('[data-phone-bell]');
    expectCollapsed(false);
    await scroll(200);
    expectCollapsed(false);
    await click('dialog button:last-of-type');
    await scroll(208);
    expectCollapsed(false);
    await scroll(209);
    expectCollapsed(true);
  });

  it('restores for a mounted BottomSheet', async () => {
    const { useState } = await import('react');
    function PanelTrigger() {
      const [open, setOpen] = useState(false);
      return <><button data-test-panel onClick={() => setOpen(true)}>open</button>{open && <BottomSheet title="test" onClose={() => setOpen(false)}>content</BottomSheet>}</>;
    }
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const { PhoneChrome } = await import('./PhoneChrome');
    const { PhoneHeader } = await import('./PhoneHeader');
    const { PhoneDock } = await import('./PhoneTabBar');
    await act(async () => {
      root!.render(<PhoneChrome view="now" code={CODE} announcements={[]}>
        <PhoneHeader code={CODE} name="test" readAt={nowIso()} timeZone="Asia/Taipei" finished={false} />
        <PhoneDock>{null}</PhoneDock><PanelTrigger />
      </PhoneChrome>);
    });
    await scroll(100);
    expectCollapsed(true);
    await click('[data-test-panel]');
    expectCollapsed(false);
    await scroll(200);
    expectCollapsed(false);
    await click('dialog button');
    await scroll(209);
    expectCollapsed(true);
  });

  it('restores for short content and ignores bottom rubber band rebounds', async () => {
    await mount();
    await scroll(1000);
    expectCollapsed(true);
    await scroll(1030);
    await scroll(1000);
    expectCollapsed(true);
    await scroll(991);
    expectCollapsed(false);
    await scroll(1000);
    expectCollapsed(true);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(624);
    await scroll(24);
    expectCollapsed(false);
  });

  it('never collapses at wide widths and restores when the media query changes', async () => {
    await mount();
    await scroll(100);
    expectCollapsed(true);
    phone = false;
    await act(async () => mediaChange?.());
    expectCollapsed(false);
    await scroll(200);
    expectCollapsed(false);
    phone = true;
    await act(async () => mediaChange?.());
    await scroll(209);
    expectCollapsed(true);
  });

  it('coalesces scroll events into one frame and cancels it on unmount', async () => {
    await mount();
    const request = vi.mocked(window.requestAnimationFrame);
    request.mockClear();
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('scroll'));
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => root!.unmount());
    root = null;
    expect(window.cancelAnimationFrame).toHaveBeenCalledWith(1);
  });
});

describe('floating bell and unread list', () => {
  it('not joined: no bell, and opening the settings writes no record', async () => {
    await mount();
    await click('button[aria-label="設定"]');
    expect(q('[data-phone-layer="設定"]')).not.toBeNull();
    expect(q('[data-phone-bell]')).toBeNull();
    expect(seen()).toBeNull();
  });

  it('no announcements: no bell even when joined', async () => {
    await mount([]);
    await join();
    expect(q('[data-phone-bell]')).toBeNull();
  });

  it('first visit after joining: bell; the list shows all, newest first; closing marks them read', async () => {
    await mount();
    await join();
    expect(q('[data-phone-bell]')).not.toBeNull();
    await click('[data-phone-bell]');
    expect([...document.querySelectorAll('dialog li p')].map((p) => p.textContent)).toEqual(['第三則', '第二則', '第一則']);
    expect(seen()).toBeNull();
    await click('dialog button:last-of-type');
    expect(q('dialog')).toBeNull();
    expect(q('[data-phone-bell]')).toBeNull();
    expect(seen()).toBe('2026-08-01T05:30:00.000Z');
  });

  it('seen the newest: no bell', async () => {
    localStorage.setItem(SEEN_KEY, '2026-08-01T05:30:00.000Z');
    await mount();
    await join();
    expect(q('[data-phone-bell]')).toBeNull();
  });

  it('a newer announcement than the record: bell, and the list has only the newer ones', async () => {
    localStorage.setItem(SEEN_KEY, '2026-08-01T03:00:00.000Z');
    await mount();
    await join();
    await click('[data-phone-bell]');
    expect([...document.querySelectorAll('dialog li p')].map((p) => p.textContent)).toEqual(['第三則', '第二則']);
  });

  it('the newest announcement was deleted: nothing newer than the record, no bell', async () => {
    localStorage.setItem(SEEN_KEY, '2026-08-01T05:30:00.000Z');
    await mount(ANN.slice(1));
    await join();
    expect(q('[data-phone-bell]')).toBeNull();
  });

  it('unreadable storage: no bell, but the settings still list the announcement', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key) => {
      if (key.startsWith('bocce-announcements-seen')) throw new Error('Storage unavailable');
      return null;
    });
    await mount();
    await join();
    expect(q('[data-phone-bell]')).toBeNull();
    await click('button[aria-label="設定"]');
    expect(text('[data-phone-layer="設定"]')).toContain('第三則');
  });

  it('opening the settings announcements when joined marks them read', async () => {
    await mount();
    await join();
    expect(q('[data-phone-bell]')).not.toBeNull();
    await click('button[aria-label="設定"]');
    expect(seen()).toBe('2026-08-01T05:30:00.000Z');
    expect(q('[data-phone-bell]')).toBeNull();
  });

  // Last in this group: a refused write is remembered in memory for the rest of the file.
  it('a write that storage refuses still clears the bell for this visit', async () => {
    await mount();
    await join();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key) => {
      if (key.startsWith('bocce-announcements-seen')) throw new Error('Quota');
    });
    await click('[data-phone-bell]');
    await click('dialog button:last-of-type');
    expect(q('[data-phone-bell]')).toBeNull();
  });
});

describe('settings layer', () => {
  it('lists announcement (latest only), no notify area, appearance last', async () => {
    await mount();
    await click('button[aria-label="設定"]');
    expect([...document.querySelectorAll('[data-phone-layer="設定"] h3')].map((h) => h.textContent)).toEqual(['公告', '外觀']);
    expect(document.querySelectorAll('[data-phone-layer="設定"] li')).toHaveLength(1);
    expect(text('[data-phone-layer="設定"] li p')).toBe('第三則');
    expect([...document.querySelectorAll('[role=radio]')].map((r) => r.textContent)).toEqual(['淺色', '深色', '系統']);
    expect(window.location.hash).toBe('#settings');
  });

  it('全部公告 opens a second layer with the full history; back closes one layer at a time', async () => {
    await mount();
    await click('button[aria-label="設定"]');
    const all = [...document.querySelectorAll<HTMLElement>('[data-phone-layer="設定"] button')].find((b) => b.textContent?.startsWith('全部公告'))!;
    await act(async () => all.click());
    expect(window.location.hash).toBe('#settings-announcements');
    expect(document.querySelectorAll('[data-phone-layer="全部公告"] li')).toHaveLength(3);
    // The browser's back button.
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 30)); });
    expect(window.location.hash).toBe('#settings');
    expect(q('[data-phone-layer="全部公告"]')?.hasAttribute('data-leaving') ?? true).toBe(true);
    expect(q('[data-phone-layer="設定"]')).not.toBeNull();
    // The 返回 button closes the settings layer the same way.
    await click('[data-phone-layer="設定"] [data-layer-back]');
    await settle();
    expect(window.location.hash).toBe('');
  });

  it('the appearance cards write bocce-theme and the radio state follows', async () => {
    await mount();
    await click('button[aria-label="設定"]');
    expect(q('[role=radio][aria-label="系統"]')?.getAttribute('aria-checked')).toBe('true');
    await click('[role=radio][aria-label="深色"]');
    expect(localStorage.getItem('bocce-theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(q('[role=radio][aria-label="深色"]')?.getAttribute('aria-checked')).toBe('true');
    await click('[role=radio][aria-label="系統"]');
    expect(localStorage.getItem('bocce-theme')).toBe('system');
  });

  async function notifyAreaFor(userAgent: string, joined: boolean) {
    Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true });
    await mount();
    if (joined) await join();
    await click('button[aria-label="設定"]');
    return {
      titles: [...document.querySelectorAll('[data-phone-layer="設定"] h3')].map((h) => h.textContent),
      link: q('a[href^="https://apps.apple.com/"]'),
    };
  }

  it('iPhone, joined: 通知 has the App Store link', async () => {
    const { titles, link } = await notifyAreaFor(IPHONE, true);
    expect(titles).toEqual(['公告', '通知', '外觀']);
    expect(link?.firstElementChild?.textContent).toBe('下載 App 收通知');
    expect(link?.getAttribute('href')).toBe(deployment.appStoreUrl);
  });
  it('iPhone, not joined: no 通知 (preview has no notify area)', async () => {
    expect((await notifyAreaFor(IPHONE, false)).titles).toEqual(['公告', '外觀']);
  });
  it('Android: no 通知', async () => {
    const { titles, link } = await notifyAreaFor(ANDROID, true);
    expect(titles).toEqual(['公告', '外觀']);
    expect(link).toBeNull();
  });
  it('desktop: no 通知', async () => {
    const { titles, link } = await notifyAreaFor('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15', true);
    expect(titles).toEqual(['公告', '外觀']);
    expect(link).toBeNull();
  });
});


describe('wide settings window interactions', () => {
  it.each([390, 834])('limits backdrop and Escape dismissal to wide windows (%ipx)', async (width) => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(width >= 40rem)' ? width >= 640 : width < 640,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const back = vi.fn();
    try {
      await mount(ANN, <PhoneLayer open title="Test settings" onBack={back}><button>Content</button></PhoneLayer>);
      const layer = q('[data-phone-layer="Test settings"]')!;
      await act(async () => { layer.querySelector('h2')!.click(); });
      expect(back).not.toHaveBeenCalled();
      await act(async () => { layer.click(); });
      expect(back).toHaveBeenCalledTimes(width >= 640 ? 1 : 0);
      await act(async () => { layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(back).toHaveBeenCalledTimes(width >= 640 ? 2 : 0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});


it.each([true, false, undefined])('uses provisional standings in the phone header (%s)', async (provisional) => {
  const s = toPublicTournamentV1({ ...fixtureBoard(), matches: fixtureBoard().matches.map((m) => ({ ...m, status: 'done', scoreA: 13, scoreB: 5 })) });
  s.results.standings[0].provisional = provisional;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root!.render(<PhoneLiveProvider><PhoneBoard snapshot={s} view="now" hrefs={HREFS} /></PhoneLiveProvider>); });
  expect(text('[data-phone-header] p') === '全部比賽已結束').toBe(!provisional);
});
