// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickSetupPageClient } from '@/app/(app)/new/QuickSetupPageClient';
import { markQuickSetupCompletion, takeQuickSetupCompletion } from './quick-setup-completion';
import { checkQuickSetup, INITIAL_FIELDS, quickSetupStorageKey, type QuickSetupFields } from './quick-setup-draft';
import { estimateQuickSetup } from './quick-setup-estimate';
import { DEFAULT_DAY_SLOTS } from './quick-setup-slots';

const { createQuick, createBasic, replace, rethrow } = vi.hoisted(() => ({
  createQuick: vi.fn(), createBasic: vi.fn(), replace: vi.fn(), rethrow: vi.fn(),
}));

vi.mock('@/app/(app)/new/actions', () => ({ createTournamentQuick: createQuick }));
vi.mock('@/app/(app)/actions', () => ({ createTournament: createBasic }));
const router = { replace };
vi.mock('next/navigation', () => ({ useRouter: () => router, unstable_rethrow: rethrow }));

const eventId = '10000000-0000-4000-8000-000000000001';
const divisionIds = ['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002'];
const overview = `/t/${eventId}`;
const teams = (index = 0) => `${overview}/d/${divisionIds[index]}/teams`;
const stages = (index = 0) => `${overview}/d/${divisionIds[index]}/stages`;
const key = quickSetupStorageKey('user');
const emptyEstimate: QuickSetupFields = {
  ...INITIAL_FIELDS, step: 'estimate', answered: ['name', 'days', 'courts', 'divisions'], name: '星芽盃', skipped: ['days', 'courts', 'divisions'],
};
const twoDays: QuickSetupFields = {
  ...INITIAL_FIELDS, step: 'days', answered: ['name'], name: '星芽盃', firstDate: '2026-12-12',
  daySlots: [DEFAULT_DAY_SLOTS, DEFAULT_DAY_SLOTS],
  divisions: [{ ...INITIAL_FIELDS.divisions[0], dayNos: [1, 2] }],
};
const ready: QuickSetupFields = {
  ...twoDays, step: 'estimate', answered: ['name', 'days', 'courts', 'divisions'], courtCount: 8,
  divisions: [{ name: '公開組', teamCount: '32', templateId: 'groups-double-elim-final', dayNos: [1, 2] }],
};
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  sessionStorage.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  sessionStorage.clear();
});

function mount(fields?: QuickSetupFields) {
  if (fields) sessionStorage.setItem(key, JSON.stringify(fields));
  act(() => root.render(createElement(QuickSetupPageClient, { userId: 'user' })));
}

function remount() {
  act(() => root.unmount());
  root = createRoot(host);
  mount();
}

function button(label: string) {
  const found = Array.from(host.querySelectorAll('button')).find((candidate) =>
    candidate.getAttribute('aria-label') === label || candidate.textContent === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function input(label: string) {
  const found = Array.from(host.querySelectorAll<HTMLInputElement>('input')).find((candidate) =>
    candidate.getAttribute('aria-label') === label);
  if (!found) throw new Error(`Missing field: ${label}`);
  return found;
}

function enter(field: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function saved() {
  return JSON.parse(sessionStorage.getItem(key)!) as QuickSetupFields;
}

function links(selector: string) {
  return [...host.querySelectorAll<HTMLAnchorElement>(selector)].map((link) => [link.textContent, link.getAttribute('href')]);
}

function expectCompletion(rosters: string[][], missing: string | null, missingStep = 'resources') {
  expect(host.querySelector('h2')?.textContent).toBe('賽事已建立');
  expect(host.textContent).not.toContain('略過，進入完整設定');
  expect(host.querySelectorAll('nav li[data-done]:not([aria-hidden])')).toHaveLength(5);
  expect(links('[data-completion-primary]')).toEqual([['進入完整設定', overview]]);
  const divisionsPath = `${overview}?step=divisions`;
  const expected = [
    ['加入隊伍', rosters.length ? teams() : divisionsPath],
    ['選擇賽制並抽籤', rosters.length ? stages() : divisionsPath],
    ['產生賽程', `${overview}?step=generate`],
  ];
  if (missing) expected.push(['補齊賽事設定', `${overview}?step=${missingStep}`]);
  expect(links('[data-completion-entry]')).toEqual(expected);
  expect(links('ol li div a')).toEqual(rosters);
  const fill = host.querySelector<HTMLAnchorElement>('[data-completion-entry]:last-of-type[aria-describedby]');
  const missingId = fill?.getAttribute('aria-describedby');
  expect(missingId ? document.getElementById(missingId)?.textContent : null).toBe(missing);
  expect(links(`a[href="${overview}"]`)).toEqual([['進入完整設定', overview]]);
  expect(host.textContent).not.toMatch(/尚未設定賽制|已選範本，待套用/);
}

describe('quick setup dates and slots', () => {
  it('restores a legacy draft and edits the date on either day card', () => {
    mount(twoDays);
    const dateInputs = host.querySelectorAll<HTMLInputElement>('input[type=date]');
    expect(dateInputs).toHaveLength(1);
    expect(dateInputs[0].getAttribute('aria-label')).toBe('第一個比賽日');
    expect(dateInputs[0].value).toBe('2026-12-12');
    expect([...host.querySelectorAll('time')].map(({ textContent }) => textContent))
      .toEqual(['2026/12/13（日）']);
    expect(host.querySelectorAll('[data-day-card][data-expanded=true]')).toHaveLength(1);
    act(() => button('展開第 2 天').click());
    expect(input('第 2 天日期').value).toBe('2026-12-13');
    act(() => enter(input('第 2 天日期'), '2026-12-20'));
    expect(saved().dayDates).toEqual(['2026-12-12', '2026-12-20']);
    expect(host.querySelectorAll('[data-day-card][data-expanded=true]')).toHaveLength(1);
  });

  it('shows the unset date state without formatting an empty date', () => {
    mount({ ...twoDays, firstDate: '', daySlots: INITIAL_FIELDS.daySlots, divisions: INITIAL_FIELDS.divisions });
    expect(host.querySelector<HTMLInputElement>('input[type=date]')?.value).toBe('');
    expect(host.querySelector('time')).toBeNull();
    expect(button('新增一天').disabled).toBe(false);
    act(() => button('收合第 1 天').click());
    act(() => button('新增一天').click());
    const date = input('第一個比賽日');
    expect(document.activeElement).toBe(date);
    expect(document.getElementById(date.getAttribute('aria-describedby')!)?.textContent).toBe('請先選擇第 1 天的日期');
  });

  it('keeps the add-slot button available to explain midnight', () => {
    mount(twoDays);
    const end = input('第 1 天第 3 個時段結束時間');
    act(() => enter(end, '24:00'));
    expect(button('新增時段').disabled).toBe(false);
    act(() => button('新增時段').click());
    expect(host.querySelector('[role=status]')?.textContent).toBe('已到 24:00，無法新增時段');
    expect(saved().daySlots[0]).toHaveLength(3);
  });

  it('keeps boundary rest options disabled and edits only the expanded day', () => {
    mount(twoDays);
    function restToggles() {
      return [...host.querySelectorAll<HTMLButtonElement>('button[data-kind=break]')];
    }
    expect(restToggles().map(({ disabled }) => disabled)).toEqual([true, false, true]);
    act(() => button('展開第 2 天').click());
    const currentGame = host.querySelectorAll<HTMLButtonElement>('button[data-kind=game]')[1];
    act(() => currentGame.click());
    expect(restToggles()[1].getAttribute('aria-pressed')).toBe('false');
    expect(input('第 2 天第 2 個時段開始時間').disabled).toBe(false);
    const checked = checkQuickSetup(saved(), 'days');
    expect(checked.ok && checked.value.days.map(({ breaks }) => breaks)).toEqual([
      [{ startMinute: 720, durationMinutes: 60 }], [],
    ]);
  });

  it('marks the offending time, propagates its change and disables advancing', () => {
    mount(twoDays);
    const end = input('第 1 天第 2 個時段結束時間');
    act(() => enter(end, '11:30'));
    expect(end.getAttribute('aria-invalid')).toBe('true');
    expect(input('第 1 天第 3 個時段開始時間').value).toBe('11:30');
    expect(host.textContent).toContain('結束時間必須晚於開始時間');
    expect(button('下一題').disabled).toBe(true);
    act(() => enter(end, '13:00'));
    expect(button('下一題').disabled).toBe(false);
  });
});

describe('quick setup client', () => {
  it('prevents double submission, shows the completion card and clears the draft on success', async () => {
    let finish!: (result: unknown) => void;
    createQuick.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    mount(emptyEstimate);
    const submit = button('建立賽事');
    expect(submit.disabled).toBe(false);
    act(() => { submit.click(); submit.click(); });
    expect(createQuick).toHaveBeenCalledExactlyOnceWith({
      name: '星芽盃', venue: null, days: [], courtCount: 0, divisions: [],
    });
    expect(submit.disabled).toBe(true);
    expect(button('略過，進入完整設定').disabled).toBe(true);
    expect(sessionStorage.getItem(key)).not.toBeNull();
    await act(async () => finish({ status: 'created', tournamentId: eventId, divisionIds: [] }));
    expect(replace).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(key)).toBeNull();
    expectCompletion([], '比賽日、場地、組別尚未設定');
    expect(takeQuickSetupCompletion(sessionStorage)).toBe(eventId);
  });

  it('preserves a failed draft and allows retry while clearing other users and all older versions', async () => {
    createQuick.mockResolvedValue({ status: 'error' });
    const staleKeys = [
      quickSetupStorageKey('another-user'),
      'organizer-quick-setup:v2:user',
      'organizer-quick-setup:v2:another-user',
      'organizer-quick-setup:v1:user',
      'organizer-quick-setup:v1:another-user',
      'organizer-quick-setup:unversioned',
    ];
    staleKeys.forEach((stale) => sessionStorage.setItem(stale, '{}'));
    sessionStorage.setItem('unrelated', 'preserve');
    mount(emptyEstimate);
    expect(key).toBe('organizer-quick-setup:v3:user');
    staleKeys.forEach((stale) => expect(sessionStorage.getItem(stale)).toBeNull());
    expect(sessionStorage.getItem('unrelated')).toBe('preserve');
    await act(async () => button('建立賽事').click());
    expect(host.querySelector('[role=alert]')?.textContent).toBe('無法建立賽事，請稍後再試。');
    expect(sessionStorage.getItem(key)).toBe(JSON.stringify(emptyEstimate));
    expect(button('建立賽事').disabled).toBe(false);
  });

  it('starts at the name question for an old or malformed draft', () => {
    sessionStorage.setItem('organizer-quick-setup:v2:user', JSON.stringify(ready));
    sessionStorage.setItem(key, '{');
    mount();
    expect(host.querySelector('h2')?.textContent).toBe('這場比賽叫什麼？');
    expect(sessionStorage.length).toBe(0);
  });

  it('disables skipping without a name and sends only name and venue through the legacy action', async () => {
    mount(INITIAL_FIELDS);
    expect(button('略過，進入完整設定').disabled).toBe(true);
    expect(button('下一題').disabled).toBe(true);
    act(() => root.unmount());
    root = createRoot(host);
    createBasic.mockResolvedValue({ error: 'error', savedAt: null });
    mount({ ...INITIAL_FIELDS, name: '星芽盃', venue: '公園', courtCount: 8 });
    await act(async () => button('略過，進入完整設定').click());
    expect(createBasic).toHaveBeenCalledTimes(1);
    expect([...createBasic.mock.calls[0][1].entries()]).toEqual([['name', '星芽盃'], ['venue', '公園']]);
    expect(createQuick).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('賽事已建立');
  });

  it.each(['../../signin', 'https://example.com', JSON.stringify({ tournamentId: eventId }), ` ${eventId}`])(
    'discards the invalid completion marker %s', (invalid) => {
      markQuickSetupCompletion(sessionStorage, invalid);
      mount();
      expect(replace).not.toHaveBeenCalled();
      expect(sessionStorage.length).toBe(0);
      expect(host.querySelector('h2')?.textContent).toBe('這場比賽叫什麼？');
    },
  );

  it('consumes only the UUID on reload, without reconstructing a completion card', () => {
    markQuickSetupCompletion(sessionStorage, eventId);
    expect(Object.values(sessionStorage)).toEqual([eventId]);
    mount();
    expect(replace).toHaveBeenCalledExactlyOnceWith(overview);
    expect(sessionStorage.length).toBe(0);
    expect(host.textContent).not.toContain('賽事已建立');
  });

  it('clears the completion marker on a route unmount before a new visit', async () => {
    mount(ready);
    createQuick.mockResolvedValue({ status: 'created', tournamentId: eventId, divisionIds: divisionIds.slice(0, 1) });
    await act(async () => button('建立賽事').click());
    expect(Object.values(sessionStorage)).toEqual([eventId]);
    remount();
    expect(replace).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(host.querySelector('h2')?.textContent).toBe('這場比賽叫什麼？');
  });
});

describe('quick setup completion links', () => {
  const later = { name: 'U13', templateId: null, teamCount: '12', dayNos: [2] };
  const [first] = ready.divisions;

  it.each<{
    description: string; fields: QuickSetupFields; missing: string | null;
  }>([
    { description: 'all answers provided', fields: ready, missing: null },
    { description: 'skipped days', fields: { ...ready, skipped: ['days'] }, missing: '比賽日尚未設定' },
    { description: 'skipped courts', fields: { ...ready, skipped: ['courts'] }, missing: '場地尚未設定' },
    { description: 'multiple divisions including a deferred template', fields: { ...ready, divisions: [first, later] }, missing: null },
  ])('keeps canonical entries for $description', async ({ fields, missing }) => {
    const rosters = fields.divisions.map(({ name }, index) => [name, teams(index)]);
    mount(fields);
    createQuick.mockResolvedValue({ status: 'created', tournamentId: eventId, divisionIds: divisionIds.slice(0, rosters.length) });
    await act(async () => button('建立賽事').click());
    expectCompletion(rosters, missing);
  });

  it.each([
    ['略過這項', [], 'divisions', '組別尚未設定'],
    ['看預估', ['courts'], 'resources', '場地、組別尚未設定'],
    ['看預估', [], 'divisions', '組別尚未設定'],
    ['略過這項', ['courts'], 'resources', '場地、組別尚未設定'],
    ['看預估', ['days', 'courts'], 'resources', '比賽日、場地、組別尚未設定'],
    ['略過這項', ['days', 'courts'], 'resources', '比賽日、場地、組別尚未設定'],
  ] as const)('with no divisions through %s and skipped %s, routes to %s', async (action, skipped, step, missing) => {
    mount({ ...ready, step: 'divisions', answered: ['name', 'days', 'courts'], skipped: [...skipped] });
    if (action === '看預估') act(() => button('刪除公開組').click());
    act(() => button(action).click());
    createQuick.mockResolvedValue({ status: 'created', tournamentId: eventId, divisionIds: [] });
    await act(async () => button('建立賽事').click());
    expect(createQuick.mock.calls[0][0].divisions).toEqual([]);
    expectCompletion([], missing, step);
  });
});

describe('quick setup division days', () => {
  const fields: QuickSetupFields = { ...ready, step: 'divisions' };
  const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];

  it('defaults to both days, preserves one selection on reload, and defaults new divisions to all days', () => {
    mount(fields);
    expect(boxes().map(({ checked }) => checked)).toEqual([true, true]);
    expect(boxes()[1].closest('label')?.textContent).toBe('第 2 天 12/13（日）');
    act(() => boxes()[0].click());
    expect(boxes().map(({ checked }) => checked)).toEqual([false, true]);
    expect(boxes()[1].getAttribute('aria-disabled')).toBe('true');
    act(() => boxes()[1].click());
    expect(saved().divisions[0].dayNos).toEqual([2]);
    remount();
    expect(boxes().map(({ checked }) => checked)).toEqual([false, true]);
    act(() => button('新增組別').click());
    expect(boxes().map(({ checked }) => checked)).toEqual([true, true]);
    expect(saved().divisions.map(({ dayNos }) => dayNos)).toEqual([[2], [1, 2]]);
  });

  it('submits the restored day selection for each division', async () => {
    mount({
      ...fields,
      divisions: [
        { ...fields.divisions[0], teamCount: '', dayNos: [2] },
        { ...fields.divisions[0], name: '青年組', teamCount: '', dayNos: [1] },
      ],
    });
    remount();
    act(() => button('看預估').click());
    createQuick.mockResolvedValue({ status: 'created', tournamentId: eventId, divisionIds });
    await act(async () => button('建立賽事').click());
    expect(createQuick).toHaveBeenCalledTimes(1);
    expect(createQuick.mock.calls[0][0].divisions).toEqual([
      { name: '公開組', templateId: 'groups-double-elim-final', estimatedTeamCount: null, dayNos: [2] },
      { name: '青年組', templateId: 'groups-double-elim-final', estimatedTeamCount: null, dayNos: [1] },
    ]);
  });

  it.each<[string, QuickSetupFields]>([
    ['one day', { ...fields, daySlots: [DEFAULT_DAY_SLOTS], divisions: [{ ...fields.divisions[0], dayNos: [1] }] }],
    ['no days', { ...fields, skipped: ['days'] }],
  ])('hides checkboxes for %s', (_, draft) => {
    mount(draft);
    expect(boxes()).toHaveLength(0);
  });
});

describe('quick setup estimate screens', () => {
  const divisions = ['公開組', '全齡組', 'U13組'].map((name) => ({ ...ready.divisions[0], name, teamCount: '12' }));

  it('names all three deferred divisions and opens the first division to choose its format', () => {
    mount({ ...ready, divisions: divisions.map((division) => ({ ...division, templateId: null })) });
    expect(host.textContent).toContain('公開組、全齡組、U13組尚未選賽制');
    expect(host.textContent).toContain('可以先建立，之後在賽事設定補上。');
    expect(host.textContent).not.toContain('新增組別');
    act(() => button('選擇賽制').click());
    expect([...host.querySelectorAll('[data-division-card]')].map((card) => card.getAttribute('data-expanded')))
      .toEqual(['true', 'false', 'false']);
  });

  it('names both missing fields and prioritizes the first deferred format', () => {
    mount({ ...ready, divisions: [
      { ...divisions[0], teamCount: '' }, { ...divisions[1], templateId: null }, { ...divisions[2], templateId: null },
    ] });
    expect(host.textContent).toContain('公開組尚未填隊數');
    expect(host.textContent).toContain('全齡組、U13組尚未選賽制');
    expect(host.textContent).not.toContain('填寫隊數');
    act(() => button('選擇賽制').click());
    expect(host.querySelector<HTMLInputElement>('[data-division-card][data-expanded=true] input')?.value).toBe('全齡組');
  });

  it('opens the first division missing a team count when every format is selected', () => {
    mount({ ...ready, divisions: divisions.map((division) => ({ ...division, teamCount: '' })) });
    expect(host.textContent).toContain('公開組、全齡組、U13組尚未填隊數');
    act(() => button('填寫隊數').click());
    expect(host.querySelector<HTMLInputElement>('[data-division-card][data-expanded=true] input')?.value).toBe('公開組');
  });

  it.each([[8, '排得進，預計'], [1, '場排不進']])('shows the partial estimate with %i courts', (courtCount, headline) => {
    mount({ ...ready, courtCount, divisions: [...divisions.slice(0, 2), { ...divisions[2], templateId: null }] });
    expect(host.textContent).toContain(headline);
    expect(host.textContent).toContain('U13組尚未選賽制，未列入預估');
  });

  it('offers to add a division when there are none', () => {
    mount({ ...ready, divisions: [] });
    act(() => button('新增組別').click());
    expect(host.querySelector('h2')?.textContent).toBe('要分哪些組別？');
  });

  it('keeps unanswered steps unmarked when jumping from the summary', () => {
    mount(twoDays);
    const summaries = [...host.querySelectorAll<HTMLButtonElement>('[data-event-card] li > button')];
    act(() => summaries[2].click());
    expect(host.querySelector('h2')?.textContent).toBe('要分哪些組別？');
    expect([...host.querySelectorAll('nav li[data-done]:not([aria-hidden])')].map(({ textContent }) => textContent)).toEqual(['賽事']);
    act(() => button('刪除第 1 組').click());
    act(() => button('看預估').click());
    expect(host.textContent).toContain('缺場地和可預估的組別，無法判斷是否排得進');
  });

  it('displays the calculated day and time, and lets a completed step reopen', () => {
    mount(ready);
    expect(host.textContent).toMatch(/排得進，預計第 [1-2] 天 \d{2}:\d{2} 結束/);
    act(() => host.querySelector<HTMLButtonElement>('nav li:nth-child(5) button')!.click());
    expect(host.querySelector('h2')?.textContent).toBe('有幾個場地可以同時比？');
    act(() => button('新增場地').click());
    expect(saved().courtCount).toBe(9);
    act(() => button('減少一個場地').click());
    expect(saved().courtCount).toBe(8);
  });

  it('leaves the unselected day empty and displays the selected day finish', () => {
    const fields = {
      ...ready,
      divisions: [{ ...ready.divisions[0], teamCount: '12', dayNos: [2] }],
    };
    mount(fields);
    const checked = checkQuickSetup(fields, 'estimate');
    if (!checked.ok) throw new Error(checked.message);
    expect(estimateQuickSetup(checked.value).status).toBe('fits');
    expect(host.textContent).toMatch(/排得進，預計第 2 天 \d{2}:\d{2} 結束/);
    const row = [...host.querySelectorAll('[role=row]')].find((item) => item.textContent?.includes('公開組'));
    const cells = row?.querySelectorAll('[role=cell]');
    expect(cells?.[0].querySelectorAll('i')).toHaveLength(0);
    expect(cells?.[1].querySelectorAll('i').length).toBeGreaterThan(0);
  });

  it('shows the unplaced count without ticks in that division and links to the correction', () => {
    mount({ ...ready, courtCount: 1 });
    expect(host.textContent).toMatch(/還有 \d+ 場排不進/);
    const row = [...host.querySelectorAll('[role=row]')].find((entry) => entry.textContent?.includes('公開組'));
    expect(row?.textContent).toMatch(/排不進 \d+ 場/);
    expect(row?.querySelectorAll('i')).toHaveLength(0);
    expect(button('先照這樣建立').disabled).toBe(false);
    act(() => button('修改組別').click());
    expect(host.querySelector('h2')?.textContent).toBe('要分哪些組別？');
  });

  it('keeps confirmed missing-data copy and offers only the relevant corrections', () => {
    mount({ ...ready, skipped: ['courts'] });
    expect(host.textContent).toContain('尚無法預估');
    expect(host.textContent).toContain('缺場地，無法判斷是否排得進');
    expect(host.textContent).not.toContain('新增一天');
    act(() => button('新增場地').click());
    expect(host.querySelector('h2')?.textContent).toBe('有幾個場地可以同時比？');
  });
});

it('disables deleting a game between two rests and explains how to proceed', () => {
  mount({
    ...twoDays, divisions: INITIAL_FIELDS.divisions, daySlots: [[
      { kind: 'game', start: '08:00', end: '09:00' },
      { kind: 'break', start: '09:00', end: '09:30' },
      { kind: 'game', start: '09:30', end: '12:00' },
      { kind: 'break', start: '12:00', end: '13:00' },
      { kind: 'game', start: '13:00', end: '17:00' },
    ]],
  });
  const remove = button('刪除第 1 天第 3 個時段');
  expect(remove.disabled).toBe(true);
  expect(document.getElementById(remove.getAttribute('aria-describedby')!)?.textContent)
    .toBe('請先調整相鄰時段再刪除。');
  const group = host.querySelector('[aria-label="第 1 天第 2 個時段類型"]')!;
  act(() => group.querySelector<HTMLButtonElement>('button[data-kind="game"]')!.click());
  expect(remove.disabled).toBe(false);
  expect(host.textContent).not.toContain('請先調整相鄰時段再刪除。');
});
