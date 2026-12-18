// @vitest-environment jsdom
import { act, createElement, type AnchorHTMLAttributes } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsWorkspace, type SettingsWorkspaceProps } from '@/app/(app)/t/[id]/settings/SettingsWorkspace';
import { createDefaultRulesDocument } from './rules/model';
import { COPY_ITEM_KEYS } from './rules/copy';
import { EMPTY_REGISTRATION } from './rules/organizer-input';
import type { OwnerIntro } from './intro/model';
import { nextTargetForSettingsSubStep, settingsSubStepHref, type SettingsSubStepKey } from './settings-steps';

const mocks = vi.hoisted(() => ({
  push: vi.fn(), basic: vi.fn(), days: vi.fn(), courts: vi.fn(), units: vi.fn(), registration: vi.fn(), rules: vi.fn(),
  listCopySources: vi.fn(), loadCopySource: vi.fn(),
  introContent: vi.fn(), introHero: vi.fn(), introPublic: vi.fn(), introCount: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('next/link', () => ({
  default: ({ children, onNavigate, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: { preventDefault(): void }) => void;
  }) => createElement('a', {
    ...props,
    onClick: (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || props.target === '_blank' || props.download) return;
      event.preventDefault();
      let canceled = false;
      onNavigate?.({ preventDefault: () => { canceled = true; } });
      if (!canceled) mocks.push(props.href);
    },
  }, children),
}));
vi.mock('@/app/(app)/t/[id]/actions', () => ({ updateTournamentBasic: mocks.basic, updateTournamentUnits: mocks.units }));
vi.mock('@/app/(app)/t/[id]/resource-actions', () => ({ editEventDay: mocks.days, renameCourt: mocks.courts }));
vi.mock('@/app/(app)/t/[id]/registration-actions', () => ({ saveRegistration: mocks.registration }));
vi.mock('@/app/(app)/t/[id]/rules/actions', () => ({
  saveRules: mocks.rules, listCopySources: mocks.listCopySources, loadCopySource: mocks.loadCopySource,
}));
vi.mock('@/app/(app)/t/[id]/intro/actions', () => ({
  saveIntroContent: mocks.introContent, saveIntroHero: mocks.introHero,
  setIntroPublic: mocks.introPublic, countIntroAssets: mocks.introCount,
}));

const WAITING = '儲存中…完成後會前往所選頁面。';
const BLOCKED = '尚有未儲存的修改，請先完成儲存，或重新整理後再離開。';
const conflict = '資料已在其他分頁修改。';
const id = 'settings-tournament';
const documentDraft = createDefaultRulesDocument();
const props: SettingsWorkspaceProps = {
  tournamentId: id, activeSub: 'basic', revision: 7,
  tournamentName: '星芽盃', tournamentVenue: '原地點', units: { sponsor: ['原贊助'] },
  isPublished: false, publicSlug: null, unstartedMatchCount: 0,
  days: [1, 2].map((dayOrder) => ({
    id: `d${dayOrder}`, dayOrder, date: `2026-12-${11 + dayOrder}`, startMinute: 480, endMinute: 1080,
    breaks: [{ startMinute: 720, durationMinutes: 60, label: '午休' }],
  })),
  nextDayDate: '2026-12-14',
  courts: [1, 2].map((courtNo) => ({ id: `c${courtNo}`, courtNo, name: `場地 ${courtNo}` })),
  rulesState: { ok: true, record: {
    tournamentId: id, document: documentDraft, registration: EMPTY_REGISTRATION, awardRule: null,
    revision: 7, publishedAt: null, contentUpdatedAt: '2026-11-28T00:00:00Z',
  } },
  rulesSource: {
    tournament: { name: '星芽盃', venue: '原地點', units: {} }, eventDays: [], divisions: [],
  },
};

const cases = [
  { sub: 'basic', selector: '#settings-basic-venue', value: '新地點', result: { error: null, savedAt: 8 } },
  { sub: 'days', selector: '#settings-day-d1-start', value: '09:00', result: { error: null, revision: 8 } },
  { sub: 'courts', selector: '#settings-court-c1', value: '中央場地', result: { error: null, savedName: '中央場地' } },
  { sub: 'units', selector: '[name="units.sponsor"]', value: '新贊助', result: { error: null, savedAt: 8 } },
  { sub: 'registration', selector: '#settings-reg-fee', value: '600', result: { ok: true, revision: 8 } },
  { sub: 'rules', selector: '[data-body="purpose"]', value: '草稿內文', result: { ok: true, revision: 8 } },
] as const;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  for (const { sub, result } of cases) mocks[sub].mockResolvedValue(result);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  window.history.replaceState(null, '', '/');
  host.remove();
  vi.unstubAllGlobals();
});

function render(sub: SettingsSubStepKey, patch?: Partial<SettingsWorkspaceProps>) {
  return act(async () => root.render(createElement(SettingsWorkspace, { ...props, ...patch, activeSub: sub })));
}

function field(selector: string) {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!input) throw new Error(`Missing field ${selector}`);
  return input;
}

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function rail(sub: SettingsSubStepKey) {
  return host.querySelector<HTMLAnchorElement>(`nav a[href="${settingsSubStepHref(id, sub)}"]`)!;
}

function next() {
  return [...host.querySelectorAll('a')].find((a) => a.textContent?.startsWith('下一步：'))!;
}

function button(label: string, scope: ParentNode = document.body) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label)!;
}

function clickScrim(scrim: HTMLElement) {
  for (const type of ['pointerdown', 'pointerup']) {
    scrim.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
  }
  scrim.click();
}

function dialog() { return document.body.querySelector<HTMLElement>('[role="dialog"]')!; }

function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const introOwner: OwnerIntro = {
  revision: 7, enabled: false, public: false, registrationHidden: false, listedInDirectory: true, assetCount: 1,
  intro: {
    code: 'starfield-cup', name: '星芽盃', venue: null, dates: [], divisionNames: [], units: {},
    rulesPublic: false, schedulePublished: false, hideAt: null, indexable: false,
    heroAssetId: '00000000-0000-4000-8000-000000000010',
    registration: { opensAt: null, opensImmediately: null, closesAt: null, url: null, entryFee: null,
      contacts: [], phase: 'none', open: false },
  },
};

async function renderIntro(intro: OwnerIntro | null = introOwner) {
  // ProseMirror scrolls the selection after paste. jsdom has no range layout.
  Object.assign(window.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => host.getBoundingClientRect(),
  });
  await render('intro', { intro });
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector('[aria-label="宣傳與活動內文"]')).toBeTruthy();
  });
}

function pasteIntro(text: string) {
  const editor = host.querySelector<HTMLElement>('[aria-label="宣傳與活動內文"]')!;
  editor.focus();
  window.getSelection()?.collapse(editor.lastElementChild ?? editor, 0);
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: {
    files: [], getData: (format: string) => format === 'text/html' ? text : '',
  } });
  editor.dispatchEvent(event);
}

function introSwitch() {
  return host.querySelector<HTMLButtonElement>('[role="switch"]')!;
}

const introHideAt = '2099-12-21T00:00:00+08:00';
const introAck = { ok: true, revision: 8, enabled: true, hideAt: introHideAt, code: 'renamed-cup' };

it.each(['next', 'sidebar'] as const)('saves the latest intro draft before the %s leaves within the debounce', async (origin) => {
  const first = held<{ ok: true; revision: number }>();
  const last = held<{ ok: true; revision: number }>();
  mocks.introContent.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
  await renderIntro();
  const link = origin === 'next' ? next() : rail('basic');
  const href = link.getAttribute('href');
  await act(async () => {
    pasteIntro('<p><strong>第一段</strong></p>');
    link.click();
  });
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.introContent).toHaveBeenCalledExactlyOnceWith(id, 7, expect.stringContaining('第一段'));
  expect(host.textContent).toContain(WAITING);
  await act(async () => pasteIntro('<p><strong>最後一段</strong></p>'));
  await act(async () => first.resolve({ ok: true, revision: 8 }));
  expect(mocks.introContent).toHaveBeenCalledTimes(2);
  expect(mocks.introContent).toHaveBeenLastCalledWith(id, 8, expect.stringContaining('最後一段'));
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => last.resolve({ ok: true, revision: 9 }));
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(href);
});

it('lets an untouched intro navigate without saving', async () => {
  await renderIntro();
  await act(async () => rail('basic').click());
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'basic'));
  expect(mocks.introContent).not.toHaveBeenCalled();
});

it('waits for a hero save before sending the most recent intro draft once', async () => {
  const hero = held<{ ok: true; revision: number }>();
  const content = held<{ ok: true; revision: number }>();
  mocks.introHero.mockReturnValueOnce(hero.promise);
  mocks.introContent.mockReturnValueOnce(content.promise);
  await renderIntro();
  await act(async () => button('移除主視覺').click());
  await act(async () => { pasteIntro('<p>第一次編輯</p>'); next().click(); });
  await act(async () => pasteIntro('<p>等主視覺時又編輯</p>'));
  expect(mocks.introHero).toHaveBeenCalledExactlyOnceWith(id, 7, null);
  expect(mocks.introContent).not.toHaveBeenCalled();
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => hero.resolve({ ok: true, revision: 8 }));
  expect(mocks.introContent).toHaveBeenCalledExactlyOnceWith(id, 8, expect.stringContaining('等主視覺時又編輯'));
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => content.resolve({ ok: true, revision: 9 }));
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(next().getAttribute('href'));
});

it('keeps the rejected intro draft and its revision across Back and explicit retry', async () => {
  const failure = held<{ ok: false; error: string }>();
  mocks.introContent.mockReturnValueOnce(failure.promise).mockResolvedValueOnce({ ok: true, revision: 8 });
  window.history.replaceState(null, '', settingsSubStepHref(id, 'intro'));
  await renderIntro();
  await act(async () => { pasteIntro('<p><strong>保留的粗體</strong></p>'); rail('basic').click(); });
  await act(async () => failure.resolve({ ok: false, error: '無法確認內文' }));
  expect(mocks.push).not.toHaveBeenCalled();
  expect(host.textContent).toContain(BLOCKED);
  expect(host.textContent).toContain('無法確認內文');

  window.history.replaceState(null, '', settingsSubStepHref(id, 'basic'));
  window.dispatchEvent(new PopStateEvent('popstate'));
  await render('basic');
  window.history.replaceState(null, '', settingsSubStepHref(id, 'intro'));
  await renderIntro({ ...introOwner, revision: 9 });
  expect(host.querySelector('.tiptap strong')?.textContent).toBe('保留的粗體');
  expect(host.textContent).toContain('無法確認內文');
  expect(mocks.introContent).toHaveBeenCalledTimes(1);
  await act(async () => button('儲存').click());
  expect(mocks.introContent.mock.calls).toEqual([
    [id, 7, expect.stringContaining('保留的粗體')], [id, 7, expect.stringContaining('保留的粗體')],
  ]);
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => rail('basic').click());
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'basic'));
});

it('cancels pending intro navigation on Back and restores edits made during the save', async () => {
  const first = held<{ ok: true; revision: number }>();
  mocks.introContent.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ok: true, revision: 9 });
  window.history.replaceState(null, '', settingsSubStepHref(id, 'intro'));
  await renderIntro();
  await act(async () => { pasteIntro('<p>已送出的內文</p>'); next().click(); });
  await act(async () => pasteIntro('<p>還沒送出的內文</p>'));
  window.history.replaceState(null, '', settingsSubStepHref(id, 'basic'));
  window.dispatchEvent(new PopStateEvent('popstate'));
  await render('basic');
  window.history.replaceState(null, '', settingsSubStepHref(id, 'intro'));
  await renderIntro({ ...introOwner, revision: 10 });
  await act(async () => first.resolve({ ok: true, revision: 8 }));
  expect(host.querySelector('.tiptap')?.textContent).toContain('還沒送出的內文');
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.introContent).toHaveBeenCalledTimes(1);
  await act(async () => button('儲存').click());
  expect(mocks.introContent).toHaveBeenLastCalledWith(id, 8, expect.stringContaining('還沒送出的內文'));
});

it('keeps the last usable settings and uses only the switch acknowledgement before writing again', async () => {
  const publicWrite = held<typeof introAck>();
  mocks.introPublic.mockReturnValueOnce(publicWrite.promise);
  mocks.introContent.mockResolvedValueOnce({ ok: false, error: '資料已在其他地方更新，請重新整理' });
  await renderIntro();
  await act(async () => introSwitch().click());
  await renderIntro(null);
  expect(host.textContent).not.toContain('無法載入落地頁設定');
  await act(async () => publicWrite.resolve(introAck));
  expect(introSwitch().getAttribute('aria-checked')).toBe('true');
  expect(host.textContent).toContain('renamed-cup/intro');
  await renderIntro({ ...introOwner, revision: 9, intro: { ...introOwner.intro, heroAssetId: null } });
  expect(button('移除主視覺')).toBeTruthy();
  await act(async () => pasteIntro('<p>A 的草稿</p>'));
  await act(async () => button('儲存').click());
  expect(mocks.introContent).toHaveBeenCalledExactlyOnceWith(id, 8, expect.stringContaining('A 的草稿'));
  expect(host.textContent).toContain('資料已在其他地方更新');
  expect(host.querySelector('.tiptap')?.textContent).toContain('A 的草稿');
});

it('waits for valid content when opening and retains failed content when closing', async () => {
  const first = held<{ ok: true; revision: number }>();
  mocks.introContent.mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ ok: false, error: '請檢查內文長度、格式或連結。' });
  mocks.introPublic.mockResolvedValueOnce({ ...introAck, revision: 9 })
    .mockResolvedValueOnce({ ...introAck, revision: 10, enabled: false, hideAt: null });
  await renderIntro();
  await act(async () => { pasteIntro('<p>先存才公開</p>'); introSwitch().click(); });
  expect(mocks.introContent).toHaveBeenCalledExactlyOnceWith(id, 7, expect.stringContaining('先存才公開'));
  expect(mocks.introPublic).not.toHaveBeenCalled();
  await act(async () => first.resolve({ ok: true, revision: 8 }));
  expect(mocks.introPublic).toHaveBeenCalledExactlyOnceWith(id, 8, true);
  expect(introSwitch().getAttribute('aria-checked')).toBe('true');
  await act(async () => pasteIntro('<p>無效稿</p>'));
  await act(async () => button('儲存').click());
  expect(mocks.introContent).toHaveBeenLastCalledWith(id, 9, expect.stringContaining('無效稿'));
  await act(async () => introSwitch().click());
  expect(mocks.introPublic).toHaveBeenLastCalledWith(id, 9, false);
  expect(introSwitch().getAttribute('aria-checked')).toBe('false');
  expect(host.textContent).toContain('請檢查內文長度、格式或連結。');
  expect(host.querySelector('.tiptap')?.textContent).toContain('無效稿');
  expect(mocks.introContent).toHaveBeenCalledTimes(2);
});

describe.each(cases)('$sub navigation', ({ sub, selector, value, result }) => {
  it.each(['next', 'sidebar'] as const)('waits for the first %s destination while saving', async (origin) => {
    const response = held<typeof result>();
    mocks[sub].mockReturnValue(response.promise);
    await render(sub);
    const input = field(selector);
    await act(async () => type(input, value));
    const other = sub === 'basic' ? 'units' : 'basic';
    const selected = origin === 'next' ? next() : rail(other);
    const destination = selected.getAttribute('href');
    if (origin === 'sidebar') {
      await act(async () => input.blur());
      expect(mocks[sub]).toHaveBeenCalledTimes(1);
    }
    // Keep the field focused for Next, as when a link is activated by keyboard.
    await act(async () => selected.click());
    await act(async () => (origin === 'next' ? rail(other) : next()).click());
    expect.soft(mocks.push).not.toHaveBeenCalled();
    expect.soft(host.querySelector('[class*="bottomBar"] [role="status"]')?.textContent).toContain(WAITING);
    expect.soft(mocks[sub]).toHaveBeenCalledTimes(1);
    await act(async () => response.resolve(result));
    expect(mocks.push.mock.calls).toEqual([[destination]]);
  });

  it('allows clean Next and sidebar clicks without a write', async () => {
    await render(sub);
    const other = sub === 'basic' ? 'units' : 'basic';
    await act(async () => { next().click(); rail(other).click(); });
    expect(mocks.push.mock.calls).toEqual([[nextTargetForSettingsSubStep(id, sub).primary.href], [settingsSubStepHref(id, other)]]);
    expect(mocks[sub]).not.toHaveBeenCalled();
  });

  if (sub !== 'units') it('protects dirty drafts with beforeunload and removes protection when clean', async () => {
    await render(sub);
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await act(async () => type(field(selector), value));
    expect(unload()).toBe(true);
    await act(async () => field(selector).blur());
    expect(unload()).toBe(false);
  });
});

it('keeps an empty name local and explains the blocked link', async () => {
  await render('basic');
  const name = field('#settings-basic-name');
  await act(async () => { type(name, ''); });
  await act(async () => name.blur());
  await act(async () => next().click());
  expect(mocks.basic).not.toHaveBeenCalled();
  expect(mocks.push).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('基本資料未儲存');
  expect(host.textContent).toContain(BLOCKED);
});

it.each(['days', 'courts'] as const)('waits for every dirty %s row and cancels navigation when one fails', async (sub) => {
  const isDay = sub === 'days';
  const selectors = isDay ? ['#settings-day-d1-start', '#settings-day-d2-start'] : ['#settings-court-c1', '#settings-court-c2'];
  const one = held<object>();
  const two = held<object>();
  mocks[sub].mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise);
  await render(sub);
  const names = isDay ? ['09:00', '10:00'] : ['西場', '東場'];
  await act(async () => type(field(selectors[0]), names[0]));
  await act(async () => type(field(selectors[1]), names[1]));
  await act(async () => next().click());
  await act(async () => one.resolve(isDay ? { error: null, revision: 8 } : { error: null, savedName: names[0] }));
  expect(mocks.push).not.toHaveBeenCalled();
  expect.soft(host.querySelector('[class*="bottomBar"] [role="status"]')?.textContent).not.toContain('已自動儲存');
  await act(async () => two.resolve({ error: '第二筆無法儲存', savedAt: null }));
  expect(field(selectors[1]).value).toBe(names[1]);
  expect(host.textContent).toContain('第二筆無法儲存');
  expect(host.textContent).toContain(BLOCKED);
  await act(async () => type(field(selectors[1]), names[0]));
  await act(async () => field(selectors[1]).blur());
  expect(mocks.push).not.toHaveBeenCalled();
});

it.each(['cancel', 'Escape', 'backdrop'] as const)('keeps the day draft after %s and lets the user discard it', async (how) => {
  await render('days', { unstartedMatchCount: 4 });
  const start = field('#settings-day-d1-start');
  const rest = start.form!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => rest.click());
  expect(dialog()).toBeTruthy();
  await act(async () => {
    if (how === 'cancel') button('取消', dialog()).click();
    else if (how === 'Escape') dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    else clickScrim(dialog().parentElement!);
  });
  expect(dialog()).toBeNull();
  expect(rest.checked).toBe(false);
  expect(host.textContent).toContain('有修改尚未儲存');
  await act(async () => next().click());
  expect(dialog()).toBeNull();
  expect(mocks.days).not.toHaveBeenCalled();
  expect(mocks.push).not.toHaveBeenCalled();
  expect(host.textContent).toContain(BLOCKED);
  await act(async () => button('捨棄修改').click());
  expect(rest.checked).toBe(true);
  expect(host.querySelector('[class*="bottomBar"] [role="status"]')?.textContent).toContain('已自動儲存');
  await act(async () => next().click());
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'courts'));
  expect(mocks.days).not.toHaveBeenCalled();
});

it('saves a valid day when the user explicitly confirms', async () => {
  await render('days', { unstartedMatchCount: 4 });
  const start = field('#settings-day-d1-start');
  await act(async () => type(start, '09:00'));
  await act(async () => start.blur());
  expect(dialog()).toBeTruthy();
  await act(async () => button('清除並儲存', dialog()).click());
  expect(mocks.days).toHaveBeenCalledTimes(1);
  expect(mocks.days.mock.calls[0][1].get('start')).toBe('09:00');
});

it('continues the pending destination only after a confirmed day write succeeds', async () => {
  const response = held<object>();
  mocks.days.mockReturnValue(response.promise);
  await render('days', { unstartedMatchCount: 4 });
  await act(async () => type(field('#settings-day-d1-start'), '09:00'));
  await act(async () => next().click());
  expect(dialog()).toBeTruthy();
  expect(mocks.days).not.toHaveBeenCalled();
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => button('清除並儲存', dialog()).click());
  expect(button('取消', dialog()).disabled).toBe(true);
  await act(async () => dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(dialog()).toBeTruthy();
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => response.resolve({ error: null, revision: 8 }));
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'courts'));
  expect(mocks.days).toHaveBeenCalledTimes(1);
});

it('lets a pointer activate Next before opening the day confirmation on blur', async () => {
  await render('days', { unstartedMatchCount: 4 });
  await act(async () => type(field('#settings-day-d1-start'), '09:00'));
  const link = next();
  await act(async () => {
    link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    link.focus();
  });
  expect(dialog()).toBeNull();
  await act(async () => {
    link.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    link.click();
  });
  expect(dialog()).toBeTruthy();
  await act(async () => button('清除並儲存', dialog()).click());
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'courts'));
});

it('cancels a court write that was queued locally when leaving the step', async () => {
  const response = held<object>();
  mocks.courts.mockReturnValueOnce(response.promise);
  await render('courts');
  await act(async () => type(field('#settings-court-c1'), '第一面'));
  await act(async () => type(field('#settings-court-c2'), '第二面'));
  await act(async () => field('#settings-court-c2').blur());
  expect(mocks.courts).toHaveBeenCalledTimes(1);
  await render('basic');
  await act(async () => response.resolve({ error: null, savedName: '第一面' }));
  await render('courts');
  expect(mocks.courts).toHaveBeenCalledTimes(1);
  expect(field('#settings-court-c2').value).toBe('第二面');
});

it('captures removal of the last unit behind a write already in flight', async () => {
  const first = held<object>();
  const last = held<object>();
  mocks.units.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
  await render('units');
  await act(async () => type(field('[name="units.sponsor"]'), '第一筆'));
  await act(async () => field('[name="units.sponsor"]').blur());
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label^="移除贊助單位"]')!;
  await act(async () => remove.click());
  await act(async () => next().click());
  await act(async () => first.resolve({ error: null, savedAt: 8 }));
  expect(mocks.units.mock.calls.map(([, data]) => Array.from(data.entries()))).toEqual([
    [['id', id], ['units.sponsor', '第一筆']], [['id', id]],
  ]);
  expect(mocks.push).not.toHaveBeenCalled();
  await act(async () => last.resolve({ error: null, savedAt: 9 }));
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'registration'));
});

it('does not submit untouched unit fields when refreshed server props arrive', async () => {
  await render('units');
  await render('units', { units: { sponsor: ['另一分頁已存'] } });
  const sponsor = field('[name="units.sponsor"]');
  await act(async () => { sponsor.focus(); sponsor.blur(); });
  expect(mocks.units).not.toHaveBeenCalled();
});

it.each(['days', 'courts', 'registration'] as const)('preserves a %s conflict through edits and navigation attempts', async (sub) => {
  const { selector, value } = cases.find((entry) => entry.sub === sub)!;
  mocks[sub].mockResolvedValue({ error: conflict, ok: false, conflict: true });
  await render(sub);
  const input = field(selector);
  await act(async () => type(input, value));
  await act(async () => input.blur());
  expect(field(selector).value).toBe(value);
  expect(host.textContent).toContain(conflict);
  expect.soft(button('重新整理')).toBeTruthy();
  const another = sub === 'days' ? '#settings-day-d1-end' : sub === 'courts' ? selector : '#settings-reg-url';
  await act(async () => type(field(another), sub === 'days' ? '16:00' : sub === 'courts' ? '第二次編輯' : 'https://example.test'));
  await act(async () => { field(another).blur(); next().click(); });
  expect(mocks[sub]).toHaveBeenCalledTimes(1);
  expect(mocks.push).not.toHaveBeenCalled();
  expect(host.textContent).toContain(BLOCKED);
  expect(host.textContent).toContain(conflict);
});

it('restores an unsent draft across steps without writing it on return', async () => {
  await render('basic');
  await act(async () => type(field('#settings-basic-venue'), '還沒送出'));
  await render('days');
  await render('basic', { tournamentVenue: '另一分頁已存' });
  expect(field('#settings-basic-venue').value).toBe('還沒送出');
  expect(mocks.basic).not.toHaveBeenCalled();
});

it('keeps navigation and saves working when the same step gets an explicit sub-step URL', async () => {
  window.history.replaceState(null, '', `/t/${id}?step=resources`);
  await render('basic');
  window.history.pushState(null, '', settingsSubStepHref(id, 'basic'));
  await render('basic');
  await act(async () => type(field('#settings-basic-venue'), '改用明確網址後的地點'));
  await act(async () => next().click());
  expect(mocks.basic).toHaveBeenCalledTimes(1);
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'days'));
});

it('cancels a pending destination on step change and restores edits made during the write', async () => {
  const response = held<object>();
  mocks.basic.mockReturnValue(response.promise);
  await render('basic');
  const venue = field('#settings-basic-venue');
  await act(async () => type(venue, '先提交'));
  await act(async () => venue.blur());
  await act(async () => next().click());
  await act(async () => type(venue, '還沒提交'));
  await render('courts');
  await render('basic');
  await act(async () => response.resolve({ error: null, savedAt: 8 }));
  expect(field('#settings-basic-venue').value).toBe('還沒提交');
  expect(mocks.basic).toHaveBeenCalledTimes(1);
  expect(mocks.push).not.toHaveBeenCalled();
});

it('preserves basic data and updated sponsor in the single-tab sidebar flow', async () => {
  let row = { name: '星芽盃', venue: '原地點', sponsor: '原贊助' };
  mocks.units.mockImplementation((_initial, data: FormData) => {
    row = { ...row, sponsor: String(data.get('units.sponsor')) };
    return { error: null, savedAt: 8 };
  });
  mocks.basic.mockImplementation((_initial, data: FormData) => {
    row = { ...row, name: String(data.get('name')), venue: String(data.get('venue')) };
    return { error: null, savedAt: 9 };
  });
  await render('units');
  const sponsor = field('[name="units.sponsor"]');
  await act(async () => type(sponsor, '新贊助'));
  await act(async () => { sponsor.blur(); rail('basic').click(); });
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(settingsSubStepHref(id, 'basic'));
  await render('basic', { units: { sponsor: [row.sponsor] } });
  const venue = field('#settings-basic-venue');
  await act(async () => { type(venue, '新地點'); });
  await act(async () => venue.blur());
  expect(row).toEqual({ name: '星芽盃', venue: '新地點', sponsor: '新贊助' });
});

const RULES_CONFLICT = '競賽規程已在其他分頁或裝置修改。';
const COPIED = '草稿文字已複製到剪貼簿。請重新整理頁面。';
const COPY_MANUALLY = '無法確認目前的草稿文字已複製。請先手動複製要保留的文字，再重新整理頁面。';
const RULES_BODY = '[data-body="purpose"]';
const rulesConflict = { ok: false, conflict: true, error: RULES_CONFLICT };

function setClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

it.each(['rejection', 'NotAllowedError', 'missing API'])('shows the manual copy path on clipboard %s', async (cause) => {
  const write = vi.fn().mockRejectedValue(cause === 'NotAllowedError' ? new DOMException('denied', 'NotAllowedError') : new Error('clipboard error'));
  if (cause !== 'missing API') setClipboard(write);
  mocks.rules.mockResolvedValue(rulesConflict);
  await render('rules');
  await act(async () => type(field(RULES_BODY), '要保留的內文'));
  await act(async () => field(RULES_BODY).blur());
  expect(write).toHaveBeenCalledTimes(cause === 'missing API' ? 0 : 1);
  expect(host.textContent).toContain(COPY_MANUALLY);
  expect(host.textContent).not.toContain(COPIED);
  expect(host.textContent).not.toContain('文字會先複製');
  expect(field(RULES_BODY).value).toBe('要保留的內文');
  expect(button('重新整理')).toBeTruthy();
});

it('copies the latest rules text and withdraws the success status after another edit', async () => {
  const server = held<typeof rulesConflict>();
  const clipboard = held<void>();
  const write = vi.fn().mockReturnValue(clipboard.promise);
  setClipboard(write);
  mocks.rules.mockReturnValue(server.promise);
  await render('rules');
  await act(async () => type(field(RULES_BODY), '送出的內文'));
  await act(async () => field(RULES_BODY).blur());
  await act(async () => type(field(RULES_BODY), '收到衝突時的內文'));
  await act(async () => server.resolve(rulesConflict));
  expect(write).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('收到衝突時的內文'));
  expect(host.textContent).toContain(COPY_MANUALLY);
  await act(async () => clipboard.resolve());
  expect(host.textContent).toContain(COPIED);
  await act(async () => type(field(RULES_BODY), '複製成功後又編輯'));
  await act(async () => { field(RULES_BODY).blur(); next().click(); });
  expect(host.textContent).toContain(RULES_CONFLICT);
  expect(host.textContent).not.toContain(COPIED);
  expect(host.textContent).toContain(COPY_MANUALLY);
  expect(mocks.rules).toHaveBeenCalledTimes(1);
});

it('does not report success if the draft changed while the clipboard was pending', async () => {
  const clipboard = held<void>();
  setClipboard(vi.fn().mockReturnValue(clipboard.promise));
  mocks.rules.mockResolvedValue(rulesConflict);
  await render('rules');
  await act(async () => type(field(RULES_BODY), '上一份草稿'));
  await act(async () => field(RULES_BODY).blur());
  await act(async () => type(field(RULES_BODY), '最新版草稿'));
  await act(async () => clipboard.resolve());
  expect(host.textContent).not.toContain(COPIED);
  expect(host.textContent).toContain(COPY_MANUALLY);
  expect(field(RULES_BODY).value).toBe('最新版草稿');
  expect(mocks.rules).toHaveBeenCalledTimes(1);
});

it('copies titles, body, and hidden labels only once on a conflict', async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  setClipboard(write);
  mocks.rules.mockResolvedValue(rulesConflict);
  const { rulesState } = props;
  if (!rulesState.ok || !rulesState.record) throw new Error('Missing rules fixture');
  const document = { ...documentDraft, sections: documentDraft.sections.map((section, index) => index === 0
    ? { ...section, title: '自訂標題', hidden: true, body: '原先內文' } : section) };
  await render('rules', { rulesState: { ok: true, record: { ...rulesState.record, document } } });
  await act(async () => type(field(RULES_BODY), '本次草稿內文'));
  await act(async () => field(RULES_BODY).blur());
  expect(write).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('自訂標題（隱藏）\n本次草稿內文'));
  expect(host.textContent).toContain(COPIED);
  expect(button('重新整理')).toBeTruthy();
});

it('does not touch the clipboard for a non-conflict rules error', async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  setClipboard(write);
  mocks.rules.mockResolvedValue({ ok: false, error: '規程無法儲存' });
  await render('rules');
  await act(async () => type(field(RULES_BODY), '要儲存的規程'));
  await act(async () => field(RULES_BODY).blur());
  expect(write).not.toHaveBeenCalled();
  expect(host.textContent).toContain('規程無法儲存');
});

async function copyRules(payload: { entryFee?: string; awardRule?: { minTeams: number; places: number }[] }) {
  mocks.listCopySources.mockResolvedValue({
    ok: true,
    sources: [{
      id: 'previous', name: '前一場', hasRules: true, eventDate: null, deadlinePast: false,
      availability: Object.fromEntries(COPY_ITEM_KEYS.map((key) => [key, { available: key in payload }])),
    }],
  });
  mocks.loadCopySource.mockResolvedValue({ ok: true, payload });
  await act(async () => { button('從上一場複製').click(); });
  await act(async () => { dialog().querySelector<HTMLInputElement>('input[name="copy-source"]')!.click(); });
  await act(async () => { button('下一步', dialog()).click(); });
  await act(async () => { button('複製並套用', dialog()).click(); });
}

function rulesAnnouncement() {
  return host.querySelector('[class*="srOnly"][role="status"]')?.textContent;
}

it('consumes acknowledged copied rules keys while keeping new text and changed keys', async () => {
  const first = held<{ ok: true; revision: number }>();
  const second = held<{ ok: true; revision: number }>();
  mocks.rules.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    .mockResolvedValue({ ok: true, revision: 10 });
  await render('rules');
  await copyRules({ entryFee: '500', awardRule: [{ minTeams: 4, places: 2 }] });
  expect(mocks.rules.mock.calls[0]?.[2].copiedFields).toEqual({
    entryFee: '500', awardRule: [{ minTeams: 4, places: 2 }],
  });

  await copyRules({ entryFee: '600' });
  const body = field('[data-body="purpose"]');
  await act(async () => { type(body, '回應前修改的內文'); body.blur(); });
  expect(mocks.rules).toHaveBeenCalledTimes(1);
  await act(async () => { first.resolve({ ok: true, revision: 8 }); });

  expect.soft(mocks.rules.mock.calls[1]?.[1]).toBe(8);
  expect.soft(mocks.rules.mock.calls[1]?.[2].copiedFields).toEqual({ entryFee: '600' });
  expect.soft(JSON.stringify(mocks.rules.mock.calls[1]?.[2].sections)).toContain('回應前修改的內文');
  expect.soft(rulesAnnouncement()).not.toBe('規程已儲存');
  await act(async () => { second.resolve({ ok: true, revision: 9 }); });
  expect(rulesAnnouncement()).toBe('規程已儲存');

  await act(async () => { type(body, '僅改內文'); body.blur(); });
  expect(mocks.rules.mock.calls[2]?.[2]).not.toHaveProperty('copiedFields');
});

it('does not resend copied rules keys when only text changes during the copy write', async () => {
  const first = held<{ ok: true; revision: number }>();
  mocks.rules.mockReturnValueOnce(first.promise).mockResolvedValue({ ok: true, revision: 9 });
  await render('rules');
  await copyRules({ entryFee: '500' });
  const body = field('[data-body="purpose"]');
  await act(async () => { type(body, '只改內文'); body.blur(); });
  await act(async () => { first.resolve({ ok: true, revision: 8 }); });
  expect(mocks.rules.mock.calls[1]?.[2]).toEqual({
    sections: { version: 1, sections: expect.any(Array) },
  });
  expect(JSON.stringify(mocks.rules.mock.calls[1]?.[2].sections)).toContain('只改內文');
});

it.each(['days', 'rules'] as const)('waits for the latest %s toggle before leaving', async (sub) => {
  const first = held<{ error: null; ok: true; revision: number }>();
  const second = held<{ error: null; ok: true; revision: number }>();
  const action = mocks[sub];
  action.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await render(sub);
  const toggle = () => {
    if (sub === 'days') field('#settings-day-d1-has-break').click();
    else host.querySelector<HTMLButtonElement>('button[aria-label^="隱藏「"], button[aria-label^="顯示「"]')!.click();
  };
  await act(async () => { toggle(); });
  expect(action).toHaveBeenCalledTimes(1);
  await act(async () => { toggle(); });
  await act(async () => { next().click(); });
  await act(async () => { first.resolve({ error: null, ok: true, revision: 8 }); });
  expect.soft(action).toHaveBeenCalledTimes(2);
  expect.soft(mocks.push).not.toHaveBeenCalled();
  if (sub === 'rules') expect.soft(rulesAnnouncement()).not.toBe('規程已儲存');
  await act(async () => { second.resolve({ error: null, ok: true, revision: 9 }); });
  expect(mocks.push).toHaveBeenCalledTimes(1);
});

describe('F6 settings day pending row', () => {
  let scroll: ReturnType<typeof vi.spyOn>;
  const scheduled = { unstartedMatchCount: 4 };

  function rect(top = 0, width = 0, height = 0): DOMRect {
    return { x: 0, y: top, top, left: 0, width, height, bottom: top + height, right: width, toJSON: () => ({}) };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1500);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('[class*="dayPendingNotice"]')) return rect(690, 300, 50);
      if (this.matches('[class*="bottomBar"]')) return rect(700, 500, 68);
      return rect();
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function frames() {
    return act(async () => vi.advanceTimersByTimeAsync(50));
  }

  async function editDay() {
    await render('days', scheduled);
    const start = field('#settings-day-d1-start');
    await act(async () => type(start, '09:00'));
    await act(async () => start.blur());
    expect(dialog()).toBeTruthy();
  }

  function close(how: string = 'cancel') {
    return act(async () => {
      if (how === 'cancel') button('取消', dialog()).click();
      else if (how === 'escape') dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else clickScrim(dialog().parentElement!);
    });
  }

  it.each(['cancel', 'escape', 'backdrop'])('reveals the same draft row after %s', async (how) => {
    await editDay();
    await frames();
    expect(scroll).not.toHaveBeenCalled();
    await close(how);
    await frames();
    expect(field('#settings-day-d1-start').value).toBe('09:00');
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: 'instant' });
    expect(mocks.days).not.toHaveBeenCalled();
  });

  it('skips after immediate reopen or discard', async () => {
    await editDay();
    await close();
    await act(async () => button('確認並儲存').click());
    await frames();
    expect(scroll).not.toHaveBeenCalled();
    await close();
    await act(async () => button('捨棄修改').click());
    await frames();
    expect(button('確認並儲存')).toBeUndefined();
    expect(scroll).not.toHaveBeenCalled();
  });

  it('does not reveal a pending row restored on step entry', async () => {
    await editDay();
    await close();
    await render('basic', scheduled);
    await frames();
    await render('days', scheduled);
    expect(button('確認並儲存')).toBeDefined();
    await frames();
    expect(scroll).not.toHaveBeenCalled();
  });

  it('abandons a dismiss batched with a changed day snapshot', async () => {
    await editDay();
    await act(async () => {
      button('取消', dialog()).click();
      root.render(createElement(SettingsWorkspace, { ...props, ...scheduled, activeSub: 'days', revision: 8 }));
    });
    await frames();
    expect(scroll).not.toHaveBeenCalled();
  });

  it('skips a busy close and a successful confirmation', async () => {
    const result = held<{ error: null; revision: number }>();
    mocks.days.mockReturnValueOnce(result.promise);
    await editDay();
    await act(async () => button('清除並儲存', dialog()).click());
    await close('escape');
    await frames();
    expect(dialog()).toBeTruthy();
    await act(async () => result.resolve({ error: null, revision: 8 }));
    await frames();
    expect(dialog()).toBeNull();
    expect(mocks.days).toHaveBeenCalledTimes(1);
    expect(scroll).not.toHaveBeenCalled();
  });
});
