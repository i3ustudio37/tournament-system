// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { BlockedLockedMatches } from '@/app/(app)/t/[id]/schedule-step/ScheduleEditControls';
import editStyles from '@/app/(app)/t/[id]/schedule-step/ScheduleEdit.module.css';
import { scheduleEdgeVelocity } from '@/app/(app)/t/[id]/schedule-step/ScheduleEdgeScroll';
import { ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { PrintScheduleSheet } from '@/app/(app)/t/[id]/schedule/PrintScheduleSheet';
import { moveMatch, setMatchLocks, type ScheduleEditState } from '@/app/(app)/t/[id]/schedule-edit-actions';
import { sampleData } from '@/app/style-check/organizer-v2/schedule-view/fixtures';
import { schedulePrintFixture } from '@/app/style-check/print/schedule/fixture';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import { fixtureCourts } from '@/lib/divisions/fixtures';
import { eventTimestamp } from './mapping';
import type { MatchRecord } from './types';
import { buildScheduleEditModel } from './schedule-edit-model';
import { buildScheduleInspection, parseScheduleView } from './schedule-view-model';

vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('next/navigation', async importOriginal => ({ ...(await importOriginal<typeof import('next/navigation')>()), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/schedule-draft-actions', () => ({
  saveDraftMove: vi.fn(), saveDraftSwap: vi.fn(), saveDraftLocks: vi.fn(),
  saveDraftRenumber: vi.fn(),
  applyScheduleDraft: vi.fn(), discardScheduleDraft: vi.fn(), removeDraftMatches: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule-edit-actions', () => ({
  moveMatch: vi.fn(), swapMatches: vi.fn(), setMatchLocks: vi.fn(), renumberByTime: vi.fn(),
}));

const button = (root: ParentNode, text: string) => [...root.querySelectorAll('button')].find(
  element => element.textContent?.trim() === text || element.getAttribute('aria-label') === text,
)!;
const click = (element: HTMLElement) => act(async () => element.click());
const editAction = vi.mocked(moveMatch);
const lockAction = vi.mocked(setMatchLocks);
const warning = (warningKey: string): ScheduleEditState => ({
  error: null, conflicts: ['休息不足'], savedAt: null, status: 'needs_confirmation', warningKey,
});

function mountInspection(secondDivisionDays = [0, 1]) {
  const { snapshot } = sampleData('table');
  const { stages, teams, schedule: source } = snapshot;
  const schedule = {
    ...source,
    days: [source.days[0], { ...source.days[1], id: 'day-20', date: '2026-12-20' }],
    divisions: source.divisions.map(division => ({
      ...division, courtNos: [1, 2],
      dayIndexes: division.id === '2' ? secondDivisionDays : division.dayIndexes,
    })),
  };
  const [first, second] = schedule.days;
  const a = { ...snapshot.matches.find(row => row.matchNo === 2)!, courtNo: 1, scheduledAt: eventTimestamp(first.date, 540) };
  const b = { ...snapshot.matches.find(row => row.matchNo === 3)!, courtNo: 1, scheduledAt: eventTimestamp(second.date, 540) };
  const other = { ...snapshot.matches.find(row => row.stageId === '2-1' && row.status === 'pending')!,
    courtNo: 2, scheduledAt: eventTimestamp(first.date, 530), exactTime: false };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const render = (view: 'list' | 'table', matches: MatchRecord[], revision = 1, d?: string, day?: string) => act(async () => {
    const query = parseScheduleView({ view, d, day }, schedule.divisions, schedule.days, stages);
    const data = buildScheduleInspection({
      stages, resources: schedule, matches, teamNames,
    }, query.selection);
    root.render(createElement(ScheduleInspection, {
      tournamentId: 'test', name: '賽程', count: matches.length, query: { ...query, view }, days: schedule.days,
      empty: '尚未產生', data, editRevision: revision,
      editModel: buildScheduleEditModel(schedule, stages, matches, [{
        id: b.id, schedule_locked: true, generated_court_no: b.courtNo, generated_scheduled_at: b.scheduledAt,
      }]),
      print: createElement(ScheduleInspectionPrint, { schedule, data, query, eventName: '測試盃', venue: null }),
    }));
  });
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { a, b, other, first, second, host, render, close };
}

function stubFullscreen() {
  let element: HTMLElement | null = null;
  const change = (next: HTMLElement | null) => {
    element = next;
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  const request = vi.fn(async function (this: HTMLElement) { change(this); });
  const exit = vi.fn(async () => change(null));
  const properties: [object, string, PropertyDescriptor][] = [
    [document, 'fullscreenEnabled', { value: true }],
    [document, 'fullscreenElement', { get: () => element }],
    [document, 'exitFullscreen', { value: exit }],
    [HTMLElement.prototype, 'requestFullscreen', { value: request }],
  ];
  const restore = properties.map(([target, name, descriptor]) => {
    const previous = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { ...descriptor, configurable: true });
    return () => previous ? Object.defineProperty(target, name, previous) : Reflect.deleteProperty(target, name);
  });
  return { change, request, exit, restore: () => restore.forEach(reset => reset()) };
}

it('hides fullscreen controls on browsers without the Fullscreen API', async () => {
  const { a, b, host, render, close } = mountInspection();
  try {
    await render('table', [a, b]);
    expect(button(host, '全螢幕')).toBeUndefined();
    expect(host.querySelector('[role="switch"]')).toBeNull();
  } finally {
    await close();
  }
});

it('keeps view, day, edit mode and the compact preference through native fullscreen exits', async () => {
  const browser = stubFullscreen();
  const { a, b, second, host, render, close } = mountInspection();
  const compact = () => host.querySelector<HTMLButtonElement>('[role="switch"]');
  const article = () => host.querySelector<HTMLElement>(`article[id="schedule-match-${b.id}"]`)!;
  const dateLabel = shortDateWithWeekday(second.date);
  try {
    await render('table', [a, b], 1, undefined, '2');
    const initialCardText = article().textContent;
    const trigger = button(host, '全螢幕');
    expect(trigger.title).toBe('全螢幕檢視賽程表');
    expect(trigger.previousElementSibling?.contains(button(host, '列印賽程表'))).toBe(true);
    await click(trigger);
    expect(browser.request.mock.contexts[0]).toBe(host.querySelector('section[aria-label="賽程"]'));
    expect(button(host, '結束全螢幕').title).toBe('結束全螢幕（Esc）');
    expect(host.querySelector('[aria-label="比賽日"] [aria-current]')?.textContent).toBe(dateLabel);
    expect(button(host, '列印賽程表')).toBeUndefined();

    await click(compact()!);
    expect(compact()?.labels?.[0]?.textContent).toBe('緊湊');
    expect(article().children).toHaveLength(3);
    expect(article().textContent).not.toBe(initialCardText);
    expect(article().closest('[data-compact]')).not.toBeNull();
    await act(async () => article().focus());
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('預賽');
    await click(button(host, '編輯'));

    await render('list', [a, b], 1, undefined, '2');
    expect(button(host, '結束全螢幕')).toBeDefined();
    expect(compact()).toBeNull();
    expect(button(host, dateLabel).getAttribute('aria-pressed')).toBe('true');
    await act(async () => browser.change(null));
    expect(button(host, '全螢幕')).toBeDefined();
    expect(button(host, dateLabel).getAttribute('aria-pressed')).toBe('true');
    expect(button(host, '完成').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[aria-label="賽程列表"]')).not.toBeNull();

    await click(button(host, '全螢幕'));
    await render('table', [a, b], 1, undefined, '2');
    expect(compact()?.getAttribute('aria-checked')).toBe('true');
    await click(button(host, '結束全螢幕'));
    expect(browser.exit).toHaveBeenCalledOnce();
    expect(article().closest('[data-compact]')).toBeNull();
    expect(host.querySelector('[aria-label="比賽日"] [aria-current]')?.textContent).toBe(dateLabel);
  } finally {
    await close();
    browser.restore();
  }
});

it('ramps drag scrolling toward each 48 px edge and stops at bounds', () => {
  const velocity = (pointer: number, scroll = 100, scrollSize = 500) =>
    scheduleEdgeVelocity({ pointer, start: 100, size: 200, scroll, scrollSize });
  expect([velocity(99), velocity(148), velocity(200), velocity(252), velocity(301)]).toEqual([0, 0, 0, 0, 0]);
  expect(velocity(100)).toBeLessThan(velocity(124));
  expect(velocity(299)).toBeGreaterThan(velocity(276));
  expect(velocity(124)).toBe(-velocity(276));
  expect(velocity(100, 0)).toBe(0);
  expect(velocity(300, 300)).toBe(0);
  expect(velocity(100, 0, 200)).toBe(0);
});

it('scrolls during a fullscreen drag and submits the existing court, time and day drop commands', async () => {
  const browser = stubFullscreen();
  const { a, other, first, second, host, render, close } = mountInspection();
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  const request = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    callbacks.set(++nextFrame, callback);
    return nextFrame;
  });
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(frame => { callbacks.delete(frame); });
  const advance = (time: number) => act(async () => {
    const ready = [...callbacks.values()];
    callbacks.clear();
    ready.forEach(callback => callback(time));
  });
  const drag = (target: Element, type: string) => act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 195, clientY: 95 });
    Object.defineProperty(event, 'dataTransfer', { value: { setData: vi.fn() } });
    target.dispatchEvent(event);
  });
  editAction.mockResolvedValue({ error: null, conflicts: [], savedAt: null });
  try {
    await render('table', [a, { ...other, scheduledAt: eventTimestamp(first.date, 600) }]);
    await click(button(host, '全螢幕'));
    await click(button(host, '編輯'));
    const source = host.querySelector(`[id="schedule-match-${a.id}"][draggable="true"]`)!;
    const table = host.querySelector('[aria-label="賽程表"]')!;
    const scrollBy = vi.fn();
    Object.defineProperties(table, {
      clientWidth: { value: 200 }, clientHeight: { value: 100 },
      scrollWidth: { value: 400 }, scrollHeight: { value: 400 }, scrollBy: { value: scrollBy },
    });
    const [firstRow, secondRow] = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')];
    const courtDestination = firstRow.cells[2].querySelector(`.${editStyles.emptySlot}`)!;
    const timeDestination = secondRow.cells[1].querySelector(`.${editStyles.emptySlot}`)!;
    const dayDestination = [...host.querySelectorAll('[aria-label="比賽日"] a')]
      .find(link => link.textContent === shortDateWithWeekday(second.date))!;

    await drag(source, 'dragstart');
    await drag(courtDestination, 'dragover');
    await advance(100);
    await advance(116);
    expect(scrollBy).toHaveBeenCalledWith(expect.any(Number), expect.any(Number));
    expect(scrollBy.mock.lastCall?.every(step => step > 0)).toBe(true);
    expect([...host.querySelectorAll('[data-edge]')].map(edge => edge.getAttribute('data-edge'))).toEqual(['right', 'bottom']);
    await drag(courtDestination, 'drop');
    expect(host.querySelector('[data-edge]')).toBeNull();
    const destination = () => {
      const form = editAction.mock.lastCall?.[1];
      return [form?.get('matchId'), form?.get('dayId'), form?.get('courtNo'), form?.get('startTime')];
    };
    expect(destination()).toEqual([a.id, first.id, '2', '09:00']);

    await drag(source, 'dragstart');
    await drag(timeDestination, 'drop');
    expect(destination()).toEqual([a.id, first.id, '1', '10:00']);
    await drag(source, 'dragstart');
    await drag(dayDestination, 'drop');
    expect(destination()).toEqual([a.id, second.id, '1', '09:00']);
    expect(button(host, '結束全螢幕')).toBeDefined();
  } finally {
    await close();
    editAction.mockReset();
    request.mockRestore();
    cancel.mockRestore();
    browser.restore();
  }
});

it('codex-09 gives each blocker the action allowed by its source', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const sources = ['unlockable', 'retained', 'recorded'] as const;
  try {
    await act(async () => root.render(createElement(BlockedLockedMatches, {
      matches: sources.map((source, index) => ({
        matchNo: index + 1, matchId: String(index), divisionId: 'a', divisionName: '甲組', reason: '排不進' as const, source,
      })),
    })));
    expect([...host.querySelectorAll('li')].map(item => item.textContent)).toEqual([
      expect.stringContaining('可解除鎖定'),
      expect.stringContaining('重排範圍外'),
      expect.stringContaining('已有比賽紀錄'),
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});

async function moveToSecondDay(host: HTMLElement, dayId: string) {
  await click(button(host, '編輯'));
  await click(button(host, '場次 2 的操作'));
  await click(button(host, '移到…'));
  const dialog = host.querySelector('[role="dialog"]')!;
  const day = dialog.querySelector('select')!;
  await act(async () => {
    day.value = dayId;
    day.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click(button(dialog, '移動'));
}

it('V05 restores a cross-date move, supports cancellation, and reuses the reverse command with each warning key', async () => {
  const { a, first, second, host, render, close } = mountInspection();
  editAction.mockReset()
    .mockResolvedValueOnce({ error: null, conflicts: [], savedAt: 1, revision: 2 })
    .mockResolvedValueOnce(warning('cancelled'))
    .mockResolvedValueOnce(warning('before'))
    .mockResolvedValueOnce(warning('after'))
    .mockResolvedValueOnce({ error: null, conflicts: [], savedAt: 2, revision: 3 });
  const moved = { ...a, scheduledAt: eventTimestamp(second.date, 540) };
  const dialog = () => host.querySelector('[role="dialog"]')!;
  const undo = () => click(button(host, '復原'));
  try {
    await render('list', [a]);
    await moveToSecondDay(host, second.id);
    expect(editAction.mock.calls[0][1].get('dayId')).toBe(second.id);
    await render('list', [moved], 2);
    await undo();
    expect(dialog().textContent).toContain('12/12 09:00');
    expect(button(dialog(), '仍要復原').disabled).toBe(true);
    await click(button(dialog(), '取消復原'));
    expect(editAction).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll('h3')[1].parentElement?.textContent).toContain('#2');

    await undo();
    const checkbox = () => dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox().checked).toBe(false);
    await click(button(dialog(), '仍要復原'));
    expect(editAction).toHaveBeenCalledTimes(3);
    await click(checkbox());
    await click(button(dialog(), '仍要復原'));
    expect(checkbox().checked).toBe(false);
    expect(button(dialog(), '仍要復原').disabled).toBe(true);
    await click(checkbox());
    await click(button(dialog(), '仍要復原'));
    await render('list', [a], 3);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('場次 2 已復原至 12/12 09:00');
    expect(button(host, '復原')).toBeUndefined();
    expect(editAction.mock.calls.slice(1).map(([, form]) =>
      [form.get('dayId'), form.get('startTime'), form.get('expectedRevision'), form.get('warningKey'), form.has('confirm')])
    ).toEqual([
      [first.id, '09:00', '2', null, false],
      [first.id, '09:00', '2', null, false],
      [first.id, '09:00', '2', 'before', false],
      [first.id, '09:00', '2', 'after', false],
    ]);
  } finally {
    await close();
  }
});

it.each([
  ['hard conflict', { error: '無法移動場次', conflicts: ['比賽時間重疊'], savedAt: null }, true],
  ['server revision drift', { error: '無法編輯賽程，資料已更新，請重新整理後再試一次。', conflicts: [], savedAt: null }, false],
  ['success', { error: null, conflicts: [], savedAt: 2, revision: 3 }, false],
] as const)('V05 handles %s when undoing directly', async (_kind, reply, canRetry) => {
  const { a, second, host, render, close } = mountInspection();
  const moved = { ...a, scheduledAt: eventTimestamp(second.date, 540) };
  editAction.mockReset()
    .mockResolvedValueOnce({ error: null, conflicts: [], savedAt: 1, revision: 2 })
    .mockResolvedValueOnce({ ...reply, conflicts: [...reply.conflicts] });
  try {
    await render('list', [a]);
    await moveToSecondDay(host, second.id);
    await render('list', [moved], 2);
    await click(button(host, '復原'));
    expect(editAction).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    if (reply.error) {
      expect(host.textContent).toContain(reply.error);
      expect(host.querySelectorAll('h3')[1].parentElement?.textContent).toContain('#2');
    } else {
      await render('list', [a], 3);
      expect(host.querySelector('[role="status"]')?.textContent).toContain('場次 2 已復原至 12/12 09:00');
    }
    expect(Boolean(button(host, '復原'))).toBe(canRetry);
    await render('list', [moved], 4);
    expect(button(host, '復原')).toBeUndefined();
  } finally {
    await close();
  }
});

it('V11 date selection and scrolling update both batch commands and preserve a warning snapshot', async () => {
  const { a, b, host, render, close } = mountInspection();
  const date = (label: string) => [...host.querySelectorAll('button')].find(candidate => candidate.textContent?.includes(label))!;
  const menu = () => host.querySelector('[role="menu"]')!;
  const lock = () => click(button(host, '鎖定'));
  const item = (prefix: string) => [...menu().querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(candidate => candidate.textContent?.startsWith(prefix))!;
  lockAction.mockReset().mockResolvedValueOnce(warning('batch')).mockResolvedValue({ error: null, conflicts: [], savedAt: 1, revision: 2 });
  try {
    await render('list', [a, b]);
    await click(button(host, '編輯'));
    const sections = [...host.querySelectorAll('section')].filter(element => element.firstElementChild?.tagName === 'H3');
    const scroller = sections[0].parentElement!;
    const rect = scroller.getBoundingClientRect();
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ ...rect, top: 100 });
    sections.forEach((section, index) => vi.spyOn(section, 'getBoundingClientRect')
      .mockImplementation(() => ({ ...rect, top: 100 + index * 300 - scroller.scrollTop })));
    const scroll = (top: number) => act(async () => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event('scroll'));
    });
    await click(date('12/20'));
    expect(scroller.scrollTop).toBe(300);
    await lock();
    expect(item('解除').textContent).toContain('12/20 · 1 場');
    expect(item('鎖定').disabled).toBe(true);

    await scroll(0);
    expect(date('12/12').getAttribute('aria-pressed')).toBe('true');
    expect(menu()).toBeNull();
    await lock();
    expect(item('鎖定').textContent).toContain('12/12 · 1 場');
    await click(item('鎖定'));
    await scroll(300);
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('12/12 · 1 場');
    await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    await click(button(dialog, '仍要儲存'));
    expect(lockAction.mock.calls.map(([, form]) => [form.getAll('matchIds'), form.get('locked'),
      form.get('expectedRevision'), form.get('warningKey')])).toEqual([
      [[a.id], 'true', '1', null], [[a.id], 'true', '1', 'batch'],
    ]);
    await lock();
    await click(item('解除'));
    expect(lockAction.mock.calls[2][1].getAll('matchIds')).toEqual([b.id]);
    expect(lockAction.mock.calls[2][1].get('locked')).toBe('false');
  } finally {
    await close();
  }
});

it('V11 enters the list at the table date and keeps single-division locking across dates', async () => {
  const { a, b, host, render, close } = mountInspection();
  const listLink = () => [...host.querySelectorAll('a')].find(element => element.textContent?.trim() === '列表')!;
  const rect = document.body.getBoundingClientRect();
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const list = this.parentElement;
    if (this.tagName !== 'SECTION' || list?.getAttribute('aria-label') !== '賽程列表') return rect;
    return { ...rect, top: [...list.children].indexOf(this) * 300 - list.scrollTop };
  });
  const navigation = (event: Event) => event.preventDefault();
  lockAction.mockReset().mockResolvedValue({ error: null, conflicts: [], savedAt: 1, revision: 2 });
  try {
    await render('table', [a, b], 1, '1', '2');
    await click(button(host, '編輯'));
    host.addEventListener('click', navigation);
    await click(listLink());
    host.removeEventListener('click', navigation);
    await render('list', [a, b], 1, '1');
    expect(host.querySelector('[aria-label="賽程列表"]')?.scrollTop).toBe(300);
    await click(button(host, '鎖定'));
    const menu = host.querySelector('[role="menu"]')!;
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items.map(item => item.textContent)).toEqual([
      expect.stringMatching(/鎖定公開組.*1 場/), expect.stringMatching(/解除公開組的鎖定.*1 場/),
    ]);
    await click(items[0]);
    expect(lockAction.mock.calls[0][1].getAll('matchIds')).toEqual([a.id]);
  } finally {
    geometry.mockRestore();
    await close();
  }
});

it('V11 restores the first visible day when history returns to the list without a day', async () => {
  const { a, b, host, render, close } = mountInspection();
  const date = (label: string) => [...host.querySelectorAll('button')].find(candidate => candidate.textContent?.includes(label))!;
  const scroller = () => host.querySelector<HTMLElement>('[aria-label="賽程列表"]')!;
  const rect = document.body.getBoundingClientRect();
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const list = this.parentElement;
    if (this.tagName !== 'SECTION' || list?.getAttribute('aria-label') !== '賽程列表') return rect;
    return { ...rect, top: [...list.children].indexOf(this) * 300 - list.scrollTop };
  });
  lockAction.mockReset().mockResolvedValue({ error: null, conflicts: [], savedAt: 1, revision: 2 });
  try {
    await render('list', [a, b]);
    await click(button(host, '編輯'));
    expect(date('12/12').getAttribute('aria-pressed')).toBe('true');
    await click(date('12/20'));
    const table = [...host.querySelectorAll('a')].find(element => element.textContent?.trim() === '表格')!;
    expect(new URL(table.href).searchParams.get('day')).toBe('2');
    await render('table', [a, b], 1, undefined, '2');
    await render('list', [a, b]);

    expect(scroller().scrollTop).toBe(0);
    expect(date('12/12').getAttribute('aria-pressed')).toBe('true');
    expect(date('12/20').getAttribute('aria-pressed')).toBe('false');
    await click(button(host, '鎖定'));
    const [lock, unlock] = host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(lock.textContent).toContain('12/12 · 1 場');
    expect(unlock.disabled).toBe(true);
    await click(lock);
    expect(lockAction.mock.calls.map(([, form]) => form.getAll('matchIds'))).toEqual([[a.id]]);
  } finally {
    geometry.mockRestore();
    await close();
  }
});

it('V11 locates a direct list route with an explicit day and resets when the day is removed', async () => {
  const { a, b, host, render, close } = mountInspection();
  const date = (label: string) => [...host.querySelectorAll('button')].find(candidate => candidate.textContent?.includes(label))!;
  const rect = document.body.getBoundingClientRect();
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const list = this.parentElement;
    if (this.tagName !== 'SECTION' || list?.getAttribute('aria-label') !== '賽程列表') return rect;
    return { ...rect, top: [...list.children].indexOf(this) * 300 - list.scrollTop };
  });
  try {
    await render('list', [a, b], 1, undefined, '2');
    await click(button(host, '編輯'));
    const scroller = host.querySelector<HTMLElement>('[aria-label="賽程列表"]')!;
    expect(scroller.scrollTop).toBe(300);
    expect(date('12/20').getAttribute('aria-pressed')).toBe('true');
    await render('list', [a, b]);
    expect(scroller.scrollTop).toBe(0);
    expect(date('12/12').getAttribute('aria-pressed')).toBe('true');
  } finally {
    geometry.mockRestore();
    await close();
  }
});

it('keeps the V11 bulk labels wrappable and the date and count together', async () => {
  const { a, b, host, render, close } = mountInspection();
  const sheet = document.createElement('style');
  const css = readFileSync('src/app/(app)/t/[id]/schedule-step/ScheduleEdit.module.css', 'utf8');
  sheet.textContent = css.replace(/\.(bulkMenu|bulkLabel)\b/g, (_, name: 'bulkMenu' | 'bulkLabel') => `.${editStyles[name]}`);
  document.head.append(sheet);
  try {
    await render('list', [a, b]);
    await click(button(host, '編輯'));
    await click([...host.querySelectorAll('button')].find(candidate => candidate.textContent?.includes('12/20'))!);
    await click(button(host, '鎖定'));
    const [lock, unlock] = host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect([lock.textContent, unlock.textContent]).toEqual(['鎖定這一天12/20 · 0 場', '解除這一天的鎖定12/20 · 1 場']);
    expect(getComputedStyle(unlock.querySelector(`.${editStyles.bulkLabel}`)!).overflowWrap).toBe('anywhere');
    expect(getComputedStyle(unlock.lastElementChild!).whiteSpace).toBe('nowrap');
    expect(Number.parseFloat(getComputedStyle(unlock).gap)).toBeGreaterThanOrEqual(8);
  } finally {
    sheet.remove();
    await close();
  }
});

it('V11 marks drop dates from the dragged match and disables all-division locking in the undated section', async () => {
  const { a, b, second, host, render, close } = mountInspection();
  const moved = { ...a, scheduledAt: eventTimestamp(second.date, 540) };
  const outside = { ...b, scheduledAt: '2026-12-16T09:00:00+08:00' };
  const date = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="比賽日"] button')]
    .find(candidate => candidate.textContent?.includes(label))!;
  try {
    await render('list', [moved, outside]);
    await click(button(host, '編輯'));
    const dragged = host.querySelector('[draggable="true"]')!;
    const dragStart = new Event('dragstart', { bubbles: true });
    Object.defineProperty(dragStart, 'dataTransfer', { value: { setData: vi.fn() } });
    await act(async () => dragged.dispatchEvent(dragStart));
    expect(date('12/12').hasAttribute('data-day-switch')).toBe(true);
    expect(date('12/20').hasAttribute('data-day-switch')).toBe(false);

    const scroller = host.querySelector('[aria-label="賽程列表"]')!;
    await act(async () => scroller.dispatchEvent(new Event('scroll')));
    expect(date('12/12').getAttribute('aria-pressed')).toBe('false');
    expect(date('12/20').getAttribute('aria-pressed')).toBe('false');
    expect(button(host, '鎖定').disabled).toBe(true);
  } finally {
    await close();
  }
});

it.each(['table', 'list'] as const)('V03 and D6 display hidden occupancy and distinguish estimated times in %s', async view => {
  const { a, other, host, render, close } = mountInspection();
  try {
    await render(view, [{ ...a, exactTime: false }, other], 1, '1');
    await click(button(host, '編輯'));
    const region = host.querySelector(`[aria-label="${view === 'table' ? '賽程表' : '賽程列表'}"]`)!;
    const occupied = [...region.querySelectorAll('span')].find(element => element.textContent === '已占用')!;
    expect(occupied.closest('[draggable], [data-drop-target], button')).toBeNull();
    if (view === 'table') {
      expect(region.querySelector('th[aria-label="約 09:00"]')).not.toBeNull();
    } else {
      expect(region.textContent).toContain('約 09:00');
      expect(region.querySelector('[aria-label="場地 3"]')).toBeNull();
      expect(region.textContent).not.toContain('場地 3・空');
    }
  } finally {
    await close();
  }
});

it('prints an undated bye once in the full list and starts a new sheet for each day', async () => {
  const { a, b, first, second, host, render, close } = mountInspection();
  const noCourt = { ...b, courtNo: null, scheduledAt: eventTimestamp(second.date, 570) };
  const bye = { ...a, id: 'bye', matchKey: 'bye', roundNo: 9, courtNo: null, scheduledAt: null, matchNo: null, teamBId: null };
  const sheets = () => [...host.querySelectorAll('table[data-print-schedule-table]')];
  try {
    await render('table', [a, noCourt, bye], 1, undefined, '1');
    expect(sheets()).toHaveLength(1);
    expect(sheets()[0].textContent).not.toContain('09:30');
    await render('table', [a, noCourt, bye], 1, undefined, '2');
    expect(sheets()).toHaveLength(1);
    expect(sheets()[0].textContent).toContain('09:30');
    await render('list', [a, noCourt, bye]);
    expect(sheets().map(sheet => sheet.textContent?.includes('09:30'))).toEqual([false, true, false]);
    expect(sheets().map(sheet => !!sheet.querySelector('[data-print-bye]'))).toEqual([false, false, true]);
    expect(sheets().map(sheet => [...sheet.querySelectorAll('[data-print-match-id]')]
      .map(row => row.getAttribute('data-print-match-id')))).toEqual([[a.id], [noCourt.id], [bye.id]]);
    expect(sheets()[0].closest('[data-print-page]')?.textContent).toContain(shortDateWithWeekday(first.date));
    expect(sheets()[1].closest('[data-print-page]')?.textContent).toContain(shortDateWithWeekday(second.date));
    expect(sheets()[2].closest('[data-print-page]')?.textContent).toContain('比賽日未定');
  } finally {
    await close();
  }
});

it('prints out-of-day games once in the full list while keeping the day sheets and D3 byes', async () => {
  const { a, b, other, second, host, render, close } = mountInspection([1]);
  const game = { ...other, courtNo: 2, scheduledAt: '2026-12-13T16:30:00Z', exactTime: true, matchNo: 91 };
  const noCourt = { ...game, id: 'outside-null', matchKey: 'outside-null', courtNo: null, matchNo: 92,
    scheduledAt: '2026-12-14T10:15:00+08:00', exactTime: false };
  const bye = { ...game, id: 'bye', matchKey: 'bye', courtNo: null, scheduledAt: null, matchNo: null, teamBId: null };
  const datedBye = { ...a, id: 'dated-bye', matchKey: 'dated-bye', courtNo: null,
    scheduledAt: null, matchNo: null, teamBId: null };
  const dayTwo = { ...b, courtNo: null, scheduledAt: eventTimestamp(second.date, 570) };
  const untimed = { ...b, id: 'untimed', matchKey: 'untimed', scheduledAt: null, matchNo: 93 };
  const matches = [noCourt, dayTwo, bye, game, untimed, a, datedBye];
  const sheets = () => [...host.querySelectorAll<HTMLTableElement>('table[data-print-schedule-table]')];
  const bodyRows = (sheet: HTMLTableElement) => [...sheet.querySelectorAll<HTMLTableRowElement>('tbody tr')];
  const matchNos = (sheet: HTMLTableElement) => bodyRows(sheet).flatMap(row =>
    row.cells[0].textContent?.match(/^#\d+$/) ?? []);
  const byes = () => sheets().map(sheet => bodyRows(sheet).filter(row => row.hasAttribute('data-print-bye')).length);
  try {
    await render('list', matches, 1, undefined, '2');
    const outside = sheets().find(sheet => sheet.closest('[data-print-page]')?.textContent?.includes('時段外'));
    expect(outside).toBeDefined();
    expect(outside!.closest('[data-print-page]')?.textContent).toContain('12/14');
    expect(bodyRows(outside!).map(row => [row.cells[1].textContent, row.cells[2].textContent])).toEqual([
      ['00:30', '2'], ['約 10:15', '—'],
    ]);
    expect(sheets().map(matchNos)).toEqual([
      ['#2', '#93'], ['#3'], ['#91', '#92'], [],
    ]);
    expect(byes()).toEqual([1, 0, 0, 1]);
    expect(sheets()[3].closest('[data-print-page]')?.textContent).toContain('比賽日未定');
    for (const [day, number, time] of [['1', 2, '09:00'], ['2', 3, '09:30']] as const) {
      await render('table', matches, 1, undefined, day);
      expect(sheets().map(matchNos)).toEqual([[`#${number}`, '#93']]);
      expect(sheets()[0].textContent).toContain(time);
      expect(sheets()[0].textContent).toContain('時間未定');
      expect(byes()).toEqual([day === '1' ? 1 : 0]);
    }
    await render('list', matches, 1, '1');
    expect(sheets().map(matchNos)).toEqual([['#2', '#93'], ['#3']]);
    await render('list', matches, 1, '2');
    expect(sheets().map(matchNos)).toEqual([[], [], ['#91', '#92'], []]);
    expect(byes()).toEqual([0, 0, 0, 1]);
  } finally {
    await close();
  }
});

it('keeps the specified print match-number column width and gives its digits more room', () => {
  const css = readFileSync('src/app/(app)/t/[id]/schedule-step/InspectionPrint.module.css', 'utf8');
  const width = css.match(/\.table th:nth-child\(1\)\s*\{\s*width: (\d+)px;/)?.[1];
  expect(Number(width)).toBe(44);
  expect(css).toMatch(/\.table \.number:first-child\s*\{\s*padding-inline: calc\(var\(--space-1\) \/ 2\);/);
});

it('prints the full schedule once and reprints the header and time of an oversized slot', async () => {
  const { tournament, schedule, stages, matches, teamNames, oversizedStageId } = schedulePrintFixture();
  const query = parseScheduleView({ view: 'list' }, schedule.divisions, schedule.days, stages);
  const data = buildScheduleInspection({ stages, resources: schedule, matches, teamNames }, query.selection);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ScheduleInspectionPrint, {
      schedule, query, data, eventName: tournament.name, venue: tournament.venue,
    })));
    const pages = [...host.querySelectorAll('[data-print-page]')];
    const rows = [...host.querySelectorAll<HTMLTableRowElement>('[data-print-match-id]')];
    expect(pages).toHaveLength(9);
    expect([...pages[0].querySelectorAll('td[rowspan]')].map(cell => cell.textContent)).toEqual(['09:00', '09:30', '10:00']);
    expect([...pages[0].querySelectorAll('[data-print-match-id]')]).toEqual(rows.slice(0, 26));
    expect(pages[0].textContent).toContain('公開組 · 第 1 輪');
    expect(pages[0].querySelectorAll('[data-print-separator]')).toHaveLength(2);
    expect(rows.map(row => row.getAttribute('data-print-match-id')).sort()).toEqual(matches.map(match => match.id).sort());
    const oversizedRows = rows.filter(row => row.getAttribute('data-print-match-id')?.startsWith(`${oversizedStageId}:`));
    expect(oversizedRows).toHaveLength(30);
    const tables = [...new Set(oversizedRows.map(row => row.closest('table')!))];
    expect(tables).toHaveLength(2);
    expect(tables.map(table => [...table.querySelectorAll('thead th')].map(cell => cell.textContent))).toEqual(
      Array.from({ length: 2 }, () => ['場次', '時間', '場地', '組別', '隊伍 A', '隊伍 B', '成績']),
    );
    const firstSlotRows = tables.map(table => oversizedRows.find(row => table.contains(row))!);
    expect(firstSlotRows.map(row => row.cells[1].textContent)).toEqual(['14:30', '14:30']);
    const [, continuedRow] = firstSlotRows;
    expect(continuedRow).toBe(tables[1].tBodies[0].rows[0]);
    expect(continuedRow.hasAttribute('data-print-separator')).toBe(false);
    expect(continuedRow.cells[1].hasAttribute('data-print-continued-time')).toBe(true);
    expect(continuedRow.cells[1].rowSpan).toBe(oversizedRows.filter(row => tables[1].contains(row)).length);
    for (const page of pages) {
      const matchNumbers = [...page.querySelectorAll('[data-print-match-id] td:first-child')]
        .flatMap(cell => cell.textContent?.startsWith('#') ? [Number(cell.textContent.slice(1))] : []);
      const range = page.querySelector('[data-print-range]:not([hidden])')?.textContent;
      if (matchNumbers.length === 0) {
        expect([...page.querySelectorAll('[data-print-match-id]')].every(row => row.hasAttribute('data-print-bye'))).toBe(true);
        expect(range).toBe(' · 輪空');
        continue;
      }
      const first = Math.min(...matchNumbers);
      const last = Math.max(...matchNumbers);
      expect(range).toBe(` · 場次 ${first === last ? first : `${first}–${last}`}`);
    }
    const sources = [...host.querySelectorAll('[data-pending]')].map(cell => cell.textContent);
    expect(sources).toEqual(expect.arrayContaining([
      expect.stringMatching(/^#\d+勝隊$/), expect.stringMatching(/^#\d+敗隊$/),
      '「預賽」第 8 名', '「A 組」第 1 名', '籤位 1',
    ]));
  } finally {
    await act(async () => root.unmount());
  }
});

it('fills both pages while reserving two-line row height for wrapped group labels', async () => {
  const { snapshot } = sampleData('table');
  const day = { ...snapshot.schedule.days[0], breaks: [] };
  const courts = fixtureCourts(10);
  const schedule = { ...snapshot.schedule, courts, days: [day] };
  const slots = [540, 570];
  const matches = snapshot.matches.filter(match => match.stageId === '1-1' && match.matchKey.includes(':wb:'))
    .slice(0, 20).map((match, index) => ({
      ...match, courtNo: courts[index % 10].courtNo,
      scheduledAt: eventTimestamp(day.date, slots[Math.floor(index / 10)]),
    }));
  const query = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, snapshot.stages);
  const teamNames = new Map(snapshot.teams.map(team => [team.id, team.name]));
  const data = buildScheduleInspection({ stages: snapshot.stages, resources: schedule, matches, teamNames }, query.selection);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ScheduleInspectionPrint, {
      schedule, query, data, eventName: snapshot.tournament.name, venue: null,
    })));
    const pages = [...host.querySelectorAll('[data-print-page]')];
    expect(pages.map(page => [...page.querySelectorAll('td[rowspan]')].map(cell => cell.textContent)))
      .toEqual([['09:00', '09:30'], ['09:30']]);
    const idsByPage = pages.map(page => [...page.querySelectorAll('[data-print-match-id]')]
      .map(row => row.getAttribute('data-print-match-id')));
    expect(idsByPage.map(ids => ids.length)).toEqual([17, 3]);
    expect(idsByPage.flat()).toEqual(matches.map(match => match.id));
    expect(pages[0].querySelector('[title="公開組 · 勝部 · 第 1 輪"]')?.textContent)
      .toBe('公開組 · 勝部 · 第 1 輪');
    // jsdom has no layout. Check against the maximum row height and minimum
    // page body height measured in the organizer and sample print PDFs.
    for (const [index, page] of pages.entries()) {
      const separators = page.querySelectorAll('[data-print-separator]').length;
      expect(separators).toBe(index === 0 ? 1 : 0);
      expect(idsByPage[index].length * 47 + separators * 3).toBeLessThanOrEqual(index === 0 ? 821 : 857);
    }
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([' ', ''])('uses the O5 print title when estimating row height (separator: %j)', async separator => {
  const { snapshot: { schedule, stages, matches, teams } } = sampleData('table');
  const query = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, stages);
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const { tableByDay } = buildScheduleInspection({ stages, resources: schedule, matches, teamNames }, query.selection);
  const view = tableByDay[0].printRows.find(row => row.minute !== null && row.availability.kind !== 'bye')!;
  const views = Array.from({ length: 20 }, (_, index) => ({
    ...view, id: `print-${index}`, divisionName: '公開組', label: `第 1 輪${separator}第 ${index + 1} 場`,
    printTitle: { group: null, round: '第 1 輪', title: '預賽 · 第 1 輪' },
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PrintScheduleSheet, {
      eventName: '測試盃', dayTitle: '第一天', detail: '', views,
    })));
    expect(host.querySelectorAll('[data-print-page]')).toHaveLength(1);
    expect(host.querySelectorAll('[data-print-match-id]')).toHaveLength(20);
    expect([...host.querySelectorAll('[data-print-match-id] [title]')].map(cell => cell.textContent))
      .toEqual(views.map(() => '公開組 · 第 1 輪'));
  } finally {
    await act(async () => root.unmount());
  }
});

it('keeps a break row whole and repeats the labels for untimed and bye groups that span pages', async () => {
  const { snapshot: { schedule, stages, matches, teams } } = sampleData('table');
  const query = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, stages);
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const { tableByDay } = buildScheduleInspection({ stages, resources: schedule, matches, teamNames }, query.selection);
  const base = tableByDay[0].printRows[0];
  const views = [
    ...Array.from({ length: 25 }, (_, index) => ({ ...base, id: `timed-${index}`, minute: 540 })),
    ...Array.from({ length: 29 }, (_, index) => ({ ...base, id: `untimed-${index}`, minute: null })),
    ...Array.from({ length: 29 }, (_, index) => ({ ...base, id: `bye-${index}`, minute: null, walkover: true })),
  ].map(view => ({
    ...view, divisionName: '公開組', printTitle: { group: null, round: '第 1 輪', title: '預賽 · 第 1 輪' },
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PrintScheduleSheet, {
      eventName: '測試盃', dayTitle: '第一天', detail: '', views,
      breaks: [{ startMinute: 600, durationMinutes: 30, label: '場地整理' }],
    })));
    const tables = [...host.querySelectorAll<HTMLTableElement>('[data-print-schedule-table]')];
    const groups = tables.flatMap(table => [...table.tBodies]);
    expect(groups.filter(body => body.textContent?.includes('10:00–10:30 場地整理')).map(body => body.rows.length)).toEqual([1]);
    const groupSizes = (label: string) => groups.flatMap(body => {
      const cell = body.rows[0].querySelector<HTMLTableCellElement>('td[rowspan]');
      if (cell?.textContent !== label) return [];
      expect(cell.rowSpan).toBe(body.rows.length);
      return [body.rows.length];
    });
    expect(groupSizes('時間未定')).toEqual([25, 4]);
    expect(groupSizes('—')).toEqual([23, 6]);
    expect([...host.querySelectorAll('[data-print-match-id]')].map(row => row.getAttribute('data-print-match-id')))
      .toEqual(views.map(view => view.id));
  } finally {
    await act(async () => root.unmount());
  }
});

it('keeps every organizer specimen match within its print page exactly once', async () => {
  const { snapshot: { schedule, stages, matches, teams, tournament } } = sampleData('table');
  const query = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, stages);
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const data = buildScheduleInspection({ stages, resources: schedule, matches, teamNames }, query.selection);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ScheduleInspectionPrint, {
      schedule, query, data, eventName: tournament.name, venue: tournament.venue,
    })));
    expect(query.selection.dayIndex).toBe(0);
    const expected = data.tableByDay[0].printRows.map(row => row.id).sort();
    const printed = [...host.querySelectorAll('[data-print-match-id]')].map(row => row.getAttribute('data-print-match-id'));
    expect(printed.sort()).toEqual(expected);

    // Check the single-line row limit. The WebKit matrix checks the same
    // mixed-height fixture for actual wrapping and page fit.
    const pages = [...host.querySelectorAll('[data-print-page]')];
    for (const [index, page] of pages.entries()) {
      expect(page.querySelectorAll('[data-print-match-id]').length).toBeLessThanOrEqual(index === 0 ? 26 : 27);
    }
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([false, true])('shows adjusted consistently after moving a match (generated position: %s)', async (generated) => {
  const { snapshot: { schedule, stages, matches, teams } } = sampleData('table');
  const match = matches.find(match => match.matchNo === 2)!;
  const moved = { ...match, scheduledAt: new Date(Date.parse(match.scheduledAt!) + 60_000).toISOString() };
  const fields = [{
    id: match.id, schedule_locked: false,
    generated_court_no: generated ? match.courtNo : null,
    generated_scheduled_at: generated ? match.scheduledAt : null,
  }];
  const view = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, stages);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (row: typeof match, revision: number) => act(async () => root.render(createElement(ScheduleInspection, {
    key: revision === 3 ? 'reload' : 'same-page',
    tournamentId: 'test', name: '全部組別', count: 1, query: { ...view, view: 'table' },
    days: schedule.days, empty: '尚未產生',
    data: buildScheduleInspection({ stages, matches: [row], resources: schedule,
      teamNames: new Map(teams.map(team => [team.id, team.name])) }, view.selection),
    editModel: buildScheduleEditModel(schedule, stages, [row], fields), editRevision: revision,
  })));
  const hasMatchBadge = () => host.querySelector('article')?.textContent?.includes('已調整');

  try {
    await render(match, 1);
    const edit = [...host.querySelectorAll('button')].find(button => button.textContent === '編輯')!;
    await act(async () => edit.click());
    await render(moved, 2);
    expect(hasMatchBadge()).toBe(generated);
    expect(host.textContent?.includes('已調整')).toBe(generated);

    await render(moved, 3);
    expect(hasMatchBadge()).toBe(generated);
    expect(host.textContent?.includes('已調整')).toBe(generated);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(['new', 'mixed'] as const)('shows only a positive adjusted count in a %s tournament', async (kind) => {
  const { snapshot: { schedule, stages, matches, teams } } = sampleData('table');
  const rows = matches.filter(match => match.matchNo === 2 || match.matchNo === 3);
  const fields = rows.map((match, index) => ({
    id: match.id,
    schedule_locked: false,
    generated_court_no: kind === 'mixed' && index === 0 ? null : match.courtNo,
    generated_scheduled_at: kind === 'mixed' && index === 0 ? null : match.scheduledAt,
  }));
  const move = (row: (typeof rows)[number]) => ({
    ...row, scheduledAt: new Date(Date.parse(row.scheduledAt!) + 60_000).toISOString(),
  });
  const view = parseScheduleView({ view: 'table' }, schedule.divisions, schedule.days, stages);
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (matches: typeof rows, revision: number, key = 'same-page') =>
    act(async () => root.render(createElement(ScheduleInspection, {
      key, tournamentId: 'test', name: '全部組別', count: matches.length, query: { ...view, view: 'table' },
      days: schedule.days, empty: '尚未產生',
      data: buildScheduleInspection({ stages, matches, resources: schedule, teamNames }, view.selection),
      editModel: buildScheduleEditModel(schedule, stages, matches, fields), editRevision: revision,
    })));
  const toolbar = () => [...host.querySelectorAll('button')].find(button => button.getAttribute('aria-pressed') !== null
    && ['編輯', '完成'].includes(button.textContent ?? ''))!.parentElement!;
  const edit = () => act(async () => [...toolbar().querySelectorAll('button')]
    .find(button => button.textContent === '編輯')!.click());

  try {
    await render(rows, 1);
    await edit();
    expect(toolbar().textContent).toContain('已鎖定0 場');
    expect(toolbar().textContent).not.toContain('已調整');

    const before = kind === 'mixed' ? [move(rows[0]), rows[1]] : rows;
    await render(before, 2);
    expect(toolbar().textContent).not.toContain('已調整');
    await render(before, 2, 'reload-zero');
    await edit();
    expect(toolbar().textContent).not.toContain('已調整');

    const after = [before[0], move(before[1])];
    await render(after, 3, 'reload-zero');
    expect(toolbar().textContent).toContain('已調整1 場');
    await render(after, 3, 'reload-positive');
    expect(toolbar().textContent).toContain('已調整1 場');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
