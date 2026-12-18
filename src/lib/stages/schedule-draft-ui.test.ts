// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renumberByTime, type ScheduleEditState } from '@/app/(app)/t/[id]/schedule-edit-actions';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { BracketInspectionPrint, ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { legacyBaselineFixture } from '@/app/style-check/print/legacy-baseline/fixture';
import { eventTimestamp } from './mapping';
import { buildScheduleEditModel } from './schedule-edit-model';
import { buildScheduleInspection, parseScheduleView } from './schedule-view-model';
import type { RetainableMatch } from './retained-matches';

const mocks = vi.hoisted(() => ({
  move: vi.fn(), swap: vi.fn(), locks: vi.fn(), apply: vi.fn(), discard: vi.fn(), remove: vi.fn(), refresh: vi.fn(),
  renumber: vi.fn(),
}));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/(app)/t/[id]/schedule-edit-actions', () => ({
  moveMatch: vi.fn(), swapMatches: vi.fn(), setMatchLocks: vi.fn(), renumberByTime: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({
  adjustMatch: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule-draft-actions', () => ({
  saveDraftMove: mocks.move, saveDraftSwap: mocks.swap, saveDraftLocks: mocks.locks,
  applyScheduleDraft: mocks.apply, discardScheduleDraft: mocks.discard, removeDraftMatches: mocks.remove,
  saveDraftRenumber: mocks.renumber,
}));

const { schedule: source, stages, teams, matches: [first, second], division } = legacyBaselineFixture('single-elim');
const day = { ...source.days[0], endMinute: 660 };
const schedule = { ...source, days: [day] };
const teamNames = new Map(teams.map(team => [team.id, team.name]));
const changed = { ...first, courtNo: 3, scheduledAt: eventTimestamp(day.date, 585) };
const original = [first, second];
const draft = [changed, second];

function button(root: ParentNode, label: string) {
  return [...root.querySelectorAll('button')].find((el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label)!;
}
const click = (element: HTMLElement) => act(async () => element.click());
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const status = (root: ParentNode, copy: string) => [...root.querySelectorAll('[role="status"]')]
  .find(element => element.textContent?.includes(copy))!;
const saved = { error: null, conflicts: [], savedAt: 1, draftVersion: 6 };
const ready = { error: null, conflicts: [], savedAt: null, revision: 5, ready: true };

function mountInspection() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = ({
    live = original, effective = draft, called, locked, version = 5, count = 1, published = true, view = 'list', numberChanges,
  }: {
    live?: RetainableMatch[]; effective?: RetainableMatch[]; called?: ReadonlySet<string>; locked?: string;
    version?: number; count?: number; published?: boolean; view?: 'table' | 'list' | 'bracket';
    numberChanges?: number;
  } = {}) => act(async () => {
    const query = parseScheduleView({ view, d: '1' }, schedule.divisions, schedule.days, stages);
    const input = { stages, resources: schedule, teamNames };
    const data = buildScheduleInspection({ ...input, matches: live }, query.selection);
    const draftData = buildScheduleInspection({ ...input, matches: effective }, query.selection);
    const print = view === 'bracket'
      ? createElement(BracketInspectionPrint, buildBracketPrint({
        division, stages, teams, matches: live, tournamentName: '測試盃', venue: null, eventDates: [day.date],
      }))
      : createElement(ScheduleInspectionPrint, { schedule, data, query, eventName: '測試盃', venue: null });
    root.render(createElement(ScheduleInspection, {
      tournamentId: 'test', name: '賽程', count: live.length, query: { ...query, view }, days: schedule.days,
      empty: '尚未產生', data, print, isPublished: published, editRevision: 20,
      draftData, draftVersion: version, draftCount: count,
      draftNumberChanges: numberChanges,
      editModel: buildScheduleEditModel(schedule, stages, published ? effective : live, [{
        id: first.id, schedule_locked: first.id === locked, generated_court_no: first.courtNo, generated_scheduled_at: first.scheduledAt,
      }], published ? called : undefined),
    }));
  });
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, render, close };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => vi.unstubAllGlobals());

it('B-1 and B-11 switch views while schedule and bracket printing retain the live placements', async () => {
  const { host, render, close } = mountInspection();
  try {
    await render();
    const screen = () => host.querySelector('[aria-label="賽程列表"]')!.textContent;
    expect(screen()).not.toContain('09:45');
    expect(button(host, '列印賽程表')).toBeDefined();
    await click(button(host, '繼續編輯'));
    expect(screen()).toContain('09:45');
    expect(host.querySelector('[data-print-page]')?.textContent).toContain('09:00');
    expect(host.querySelector('[data-print-page]')?.textContent).not.toContain('09:45');
    await click(button(host, '完成'));
    expect(screen()).not.toContain('09:45');
    await render({ view: 'bracket' });
    expect(button(host, '列印對戰圖')).toBeDefined();
    expect(host.querySelector('[data-print-page]')?.textContent).not.toContain('09:45');
  } finally {
    await close();
  }
});

it('B-2 unlocks with the draft version and the refreshed model makes the match draggable', async () => {
  const { host, render, close } = mountInspection();
  mocks.locks.mockResolvedValue(saved);
  try {
    await render({ locked: first.id });
    await click(button(host, '繼續編輯'));
    const match = () => host.querySelector<HTMLElement>(`[id="schedule-match-${first.id}"]`)!;
    expect(match().draggable).toBe(false);
    await click(button(match(), '場次 1：解除鎖定'));
    expect(Object.fromEntries(mocks.locks.mock.calls[0][1])).toEqual({
      tournamentId: 'test', expectedDraftVersion: '5', matchIds: first.id, locked: 'false',
    });
    await render({ version: 6 });
    expect(match().draggable).toBe(true);
  } finally {
    await close();
  }
});

it.each<{ name: string; fields?: Partial<RetainableMatch>; called?: boolean; locked?: boolean }>([
  { name: 'called', called: true },
  { name: 'playing', fields: { status: 'playing' } },
  { name: 'done', fields: { status: 'done' } },
  { name: 'scored', fields: { scoreB: 0 } },
  { name: 'with end scores', fields: { endScores: [] } },
  { name: 'started', fields: { actualStartedAt: first.scheduledAt } },
  { name: 'locked', locked: true },
])('B-3 gives a $name match neither a drag handle nor move and swap menu entries', async ({ fields, called, locked }) => {
  const { host, render, close } = mountInspection();
  try {
    await render({ effective: [{ ...changed, ...fields }, second], called: called ? new Set([first.id]) : undefined,
      locked: locked ? first.id : undefined });
    await click(button(host, '繼續編輯'));
    const match = host.querySelector<HTMLElement>(`[id="schedule-match-${first.id}"]`)!;
    expect(match.draggable).toBe(false);
    await click(button(match, '場次 1 的操作'));
    const menu = host.querySelector('[role="menu"]')!;
    expect(menu.textContent).not.toContain('移到…');
    expect(menu.textContent).not.toContain('與…對調');
    expect(menu.textContent).toContain('鎖定');
  } finally {
    await close();
  }
});

it.each(['table', 'list'] as const)('B-12 removes the per-match adjustment trigger from %s', async (view) => {
  const { host, render, close } = mountInspection();
  try {
    await render({ view });
    expect(host.querySelectorAll('button[aria-label^="調整「"]')).toHaveLength(0);
  } finally {
    await close();
  }
});

it('C-18 confirms four impacts and saves a draft renumber while live renumber still has three impacts', async () => {
  const { host, render, close } = mountInspection();
  mocks.renumber.mockResolvedValue(saved);
  vi.mocked(renumberByTime).mockResolvedValue({ error: null, conflicts: [], savedAt: 1, revision: 21 });
  try {
    const unordered = [{ ...first, matchNo: 2 }, { ...second, matchNo: 1, scheduledAt: eventTimestamp(day.date, 570) }];
    await render({ live: unordered, effective: unordered });
    expect(host.textContent).not.toContain('場次號和時間順序不一致');
    expect(button(host, '依時間重新編號')).toBeUndefined();
    await click(button(host, '繼續編輯'));
    const draftRow = status(host, '草稿 · 1 場變更');
    const notice = status(host, '場次號和時間順序不一致（1 場）');
    expect(notice).toBeDefined();
    expect(draftRow.nextElementSibling).toBe(notice);
    expect(button(notice, '依時間重新編號').className).toContain('press');
    await click(button(notice, '依時間重新編號'));
    expect([...dialog().querySelectorAll('li')].map(row => row.textContent)).toEqual([
      '2 場照開打時間重新排場次號',
      '2 場號碼會改變',
      '已叫場的比賽號碼不變。',
      '按套用後才生效。',
    ]);
    await click(button(dialog(), '依時間重新編號'));
    expect(mocks.renumber).toHaveBeenCalledOnce();
    expect(Object.fromEntries(mocks.renumber.mock.calls[0][1])).toEqual({
      tournamentId: 'test', expectedDraftVersion: '5',
    });
    expect(renumberByTime).not.toHaveBeenCalled();

    await render({ live: unordered, published: false });
    await click(button(host, '依時間重新編號'));
    expect([...dialog().querySelectorAll('li')].map(row => row.textContent)).toEqual([
      '2 場照開打時間重新排場次號',
      '2 場號碼會改變',
      '已列印或傳出去的賽程表要重印。',
    ]);
    await click(button(dialog(), '依時間重新編號'));
    expect(renumberByTime).toHaveBeenCalledOnce();
    expect(mocks.renumber).toHaveBeenCalledOnce();
  } finally {
    await close();
  }
});

it('QA-199 opens a single apply dialog with warnings and number impacts after preview', async () => {
  const { host, render, close } = mountInspection();
  const preview = Promise.withResolvers<{
    error: null; conflicts: string[]; savedAt: null; status: 'needs_confirmation'; revision: number; warningKey: string;
  }>();
  mocks.apply.mockReturnValueOnce(preview.promise).mockResolvedValueOnce({ ...saved, changedCount: 2 });
  const opened: Element[] = [];
  const observer = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches('[role="dialog"]')) opened.push(node);
        opened.push(...node.querySelectorAll('[role="dialog"]'));
      }
    }
  });
  try {
    await render({ count: 2, numberChanges: 1 });
    await click(button(host, '繼續編輯'));
    observer.observe(document.body, { childList: true, subtree: true });
    const apply = button(status(host, '草稿 · 2 場變更'), '套用');
    await act(async () => {
      apply.click();
      apply.click();
    });
    expect(dialog()).toBeNull();
    expect(apply.disabled).toBe(true);
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(Object.fromEntries(mocks.apply.mock.calls[0][1])).toEqual({
      tournamentId: 'test', expectedDraftVersion: '5', preview: '1',
    });

    await act(async () => preview.resolve({
      error: null, conflicts: ['場地時間重疊'], savedAt: null, status: 'needs_confirmation', revision: 5, warningKey: 'warn',
    }));
    const firstDialog = dialog();
    expect(firstDialog.textContent).toContain('套用 2 場變更？');
    expect([...firstDialog.querySelectorAll('li')].map(row => row.textContent)).toEqual([
      '1 場場次號會改變',
      '已列印或傳出去的賽程表要重印。',
      '場地時間重疊',
    ]);
    const checkbox = firstDialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const confirm = button(firstDialog, '套用');
    expect(checkbox.checked).toBe(false);
    expect(confirm.disabled).toBe(true);
    await click(confirm);
    expect(mocks.apply).toHaveBeenCalledOnce();
    await click(checkbox);
    expect(confirm.disabled).toBe(false);
    await click(confirm);
    expect(mocks.apply).toHaveBeenCalledTimes(2);
    expect(Object.fromEntries(mocks.apply.mock.calls[1][1])).toEqual({
      tournamentId: 'test', expectedDraftVersion: '5', warningKey: 'warn',
    });
    expect(dialog()).toBeNull();
    expect(opened).toEqual([firstDialog]);
  } finally {
    observer.disconnect();
    await close();
  }
});

it('QA-199 opens a level 1 apply confirmation with both number impacts when preview is ready', async () => {
  const { host, render, close } = mountInspection();
  mocks.apply.mockResolvedValueOnce(ready);
  try {
    await render({ count: 2, numberChanges: 2 });
    await click(button(host, '繼續編輯'));
    await click(button(host, '套用'));
    expect(mocks.apply).toHaveBeenCalledOnce();
    expect(dialog().textContent).toContain('套用 2 場變更？');
    expect(dialog().querySelector('input[type="checkbox"]')).toBeNull();
    expect(button(dialog(), '套用').disabled).toBe(false);
    expect([...dialog().querySelectorAll('li')].map(row => row.textContent)).toEqual([
      '2 場場次號會改變',
      '已列印或傳出去的賽程表要重印。',
    ]);
  } finally {
    await close();
  }
});

it.each<{ name: string; result: ScheduleEditState }>([
  {
    name: 'draft conflicts',
    result: {
      error: null, conflicts: [], savedAt: null,
      draftConflicts: [{ matchId: first.id, matchNo: 1, teamA: '甲隊', teamB: '乙隊', reason: 'not_movable', numberChanged: false }],
    },
  },
  {
    name: 'an empty draft requiring refresh',
    result: { error: null, conflicts: [], savedAt: null, refresh: true },
  },
])('QA-199 P3 clears the previous apply error when preview returns $name', async ({ result }) => {
  const { host, render, close } = mountInspection();
  const error = '所選場地的比賽時間與已叫場或已開打的場次重疊，請改排其他時間或場地。';
  mocks.apply.mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ error, conflicts: [], savedAt: null })
    .mockResolvedValueOnce(result);
  try {
    await render();
    await click(button(host, '繼續編輯'));
    await click(button(host, '套用'));
    await click(button(dialog(), '套用'));
    expect(host.textContent).toContain(error);
    expect(mocks.refresh).not.toHaveBeenCalled();

    await click(button(host, '套用'));
    if (result.draftConflicts) {
      expect(host.textContent).toContain('有 1 場無法套用：');
      expect(host.textContent).toContain('場次 1 甲隊 vs 乙隊：已叫場或已開始');
    }
    expect(mocks.refresh).toHaveBeenCalledTimes(result.refresh ? 1 : 0);
    expect(host.textContent).not.toContain(error);
  } finally {
    await close();
  }
});

it('QA-199 opens the discard confirmation without calling a server action', async () => {
  const { host, render, close } = mountInspection();
  try {
    await render();
    await click(button(host, '繼續編輯'));
    await click(button(host, '捨棄'));
    expect(dialog().textContent).toContain('捨棄 1 場變更？');
    for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
    expect(renumberByTime).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it('B-15 uses design-system controls for the draft row, conflicts, warnings, and apply toast', async () => {
  const { host, render, close } = mountInspection();
  mocks.apply.mockResolvedValueOnce(ready).mockResolvedValueOnce({
    error: null, conflicts: [], savedAt: null,
    draftConflicts: [{ matchId: first.id, matchNo: 1, teamA: '甲隊', teamB: '乙隊', reason: 'not_movable' }],
  }).mockResolvedValueOnce({ ...ready, revision: 6 }).mockResolvedValueOnce({
    error: null, conflicts: ['場地時間重疊'], savedAt: null, status: 'needs_confirmation', revision: 6, warningKey: 'warn',
  }).mockResolvedValueOnce({ ...saved, draftVersion: 7, changedCount: 1 });
  mocks.remove.mockResolvedValueOnce(saved);
  try {
    await render({ count: 2 });
    expect(button(status(host, '有 2 場變更尚未套用。'), '繼續編輯').className).toContain('press');
    await click(button(host, '繼續編輯'));
    const row = status(host, '草稿 · 2 場變更');
    expect(button(row, '套用').className).toContain('press');
    expect(button(row, '捨棄').className).toContain('press');
    await click(button(row, '套用'));
    expect(dialog().textContent).toContain('套用 2 場變更？');
    expect(button(dialog(), '取消')).toBeDefined();
    await click(button(dialog(), '套用'));
    const alert = [...host.querySelectorAll('[role="alert"]')]
      .find((element) => element.textContent?.includes('有 1 場無法套用：'))!;
    expect(alert).toBeDefined();
    expect(alert.textContent).toContain('場次 1 甲隊 vs 乙隊：已叫場或已開始');
    expect(button(alert, '從草稿移除').className).toContain('press');
    await click(button(alert, '從草稿移除'));
    expect(Object.fromEntries(mocks.remove.mock.calls[0][1])).toMatchObject({ matchIds: first.id, expectedDraftVersion: '5' });
    await render({ count: 1, version: 6 });
    await click(button(host, '套用'));
    await click(button(dialog(), '套用'));
    expect(dialog().textContent).toContain('場地時間重疊');
    expect(button(dialog(), '套用').disabled).toBe(true);
    await click(dialog().querySelector('input[type="checkbox"]')!);
    await click(button(dialog(), '套用'));
    expect(Object.fromEntries(mocks.apply.mock.calls[4][1])).toMatchObject({ expectedDraftVersion: '6', warningKey: 'warn' });
    expect(status(host, '已套用 1 場變更。')).toBeDefined();
  } finally {
    await close();
  }
});

it('B-10 confirms discarding and shows the live view with a toast', async () => {
  const { host, render, close } = mountInspection();
  mocks.discard.mockResolvedValue(saved);
  try {
    await render();
    await click(button(host, '繼續編輯'));
    await click(button(host, '捨棄'));
    expect(dialog().textContent).toContain('捨棄 1 場變更？');
    await click(button(dialog(), '捨棄'));
    expect(Object.fromEntries(mocks.discard.mock.calls[0][1])).toMatchObject({ expectedDraftVersion: '5' });
    expect(host.querySelector('[aria-label="賽程列表"]')?.textContent).not.toContain('09:45');
    expect(status(host, '已捨棄草稿。')).toBeDefined();
  } finally {
    await close();
  }
});

it('B-5 and B-19 refresh only on a refresh flag and retain the draft version after overlap', async () => {
  const { host, render, close } = mountInspection();
  mocks.apply.mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ error: '場地時間重疊', conflicts: [], savedAt: null })
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ error: '草稿已在其他視窗變更，請再操作一次。', conflicts: [], savedAt: null, refresh: true });
  try {
    await render();
    await click(button(host, '繼續編輯'));
    for (let i = 0; i < 2; i++) {
      await click(button(host, '套用'));
      await click(button(dialog(), '套用'));
      expect(mocks.apply.mock.calls[i * 2 + 1][1].get('expectedDraftVersion')).toBe('5');
      expect(mocks.refresh).toHaveBeenCalledTimes(i);
    }
    expect([...host.querySelectorAll('[role="alert"]')].map(element => element.textContent))
      .toContain('草稿已在其他視窗變更，請再操作一次。');
  } finally {
    await close();
  }
});

it('C-19 shows the snapshot count of changed numbers even when a called match shows the live number', async () => {
  const { host, render, close } = mountInspection();
  mocks.apply.mockResolvedValueOnce(ready);
  try {
    await render({ effective: [first, { ...second, matchNo: 3 }], called: new Set([first.id]),
      count: 3, numberChanges: 2 });
    await click(button(host, '繼續編輯'));
    const calledMatch = host.querySelector(`[id="schedule-match-${first.id}"]`)!;
    expect(button(calledMatch, '場次 1 的操作')).toBeDefined();
    await click(button(host, '套用'));
    expect(dialog().textContent).toContain('套用 3 場變更？');
    expect([...dialog().querySelectorAll('li')].map(row => row.textContent)).toEqual([
      '2 場場次號會改變',
      '已列印或傳出去的賽程表要重印。',
    ]);
  } finally {
    await close();
  }
});

it.each([
  { reason: 'number_taken', numberChanged: false, label: '場次號和其他比賽重複' },
  { reason: 'not_movable', numberChanged: true, label: '已叫場或已開始' },
  { reason: 'invalid_placement', numberChanged: true, label: '場地或時間不在這組的比賽時間內' },
  { reason: 'source_changed', numberChanged: true, label: '場地、時間、固定狀態或場次號已在其他地方變更' },
])('C-19 offers recovery from $reason when chronological numbering is already ordered', async ({ reason, numberChanged, label }) => {
  const { host, render, close } = mountInspection();
  mocks.apply.mockResolvedValueOnce(ready).mockResolvedValueOnce({
    error: null, conflicts: [], savedAt: null,
    draftConflicts: [{ matchId: first.id, matchNo: 1, teamA: '甲隊', teamB: '乙隊', reason, numberChanged }],
  });
  mocks.renumber.mockResolvedValueOnce(saved);
  try {
    const effective = [first, { ...second, matchNo: 2, scheduledAt: eventTimestamp(day.date, 570) }];
    await render({ effective, called: new Set([first.id]), numberChanges: 1 });
    await click(button(host, '繼續編輯'));
    expect(status(host, '場次號和時間順序不一致')).toBeUndefined();
    await click(button(host, '套用'));
    await click(button(dialog(), '套用'));
    const alert = [...host.querySelectorAll('[role="alert"]')]
      .find(element => element.textContent?.includes('有 1 場無法套用：'))!;
    expect(alert.textContent).toContain(label);
    expect(button(alert.querySelector('li')!, '從草稿移除').className).toContain('press');
    const recovery = button(alert, '依時間重新編號');
    expect(recovery.className).toContain('press');
    expect(recovery.closest('ul')).toBeNull();
    await click(recovery);
    expect([...dialog().querySelectorAll('li')].map(row => row.textContent)).toEqual([
      '1 場照開打時間重新排場次號',
      '0 場號碼會改變',
      '已叫場的比賽號碼不變。',
      '按套用後才生效。',
    ]);
    await click(button(dialog(), '依時間重新編號'));
    expect(mocks.renumber).toHaveBeenCalledOnce();
  } finally {
    await close();
  }
});

it('C-19b waits for refreshed rows before applying and submits the snapshot version', async () => {
  const { host, render, close } = mountInspection();
  mocks.renumber.mockResolvedValueOnce(saved);
  mocks.apply.mockResolvedValueOnce({ ...ready, revision: 6 }).mockResolvedValueOnce({ ...saved, draftVersion: 7, changedCount: 2 });
  try {
    const unordered = [{ ...first, matchNo: 2 }, { ...second, matchNo: 1, scheduledAt: eventTimestamp(day.date, 570) }];
    await render({ effective: unordered });
    await click(button(host, '繼續編輯'));
    await click(button(host, '依時間重新編號'));
    await click(button(dialog(), '依時間重新編號'));
    const apply = () => button(status(host, '草稿 ·'), '套用');
    expect(apply().disabled).toBe(true);
    await click(apply());
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();

    const effective = [{ ...unordered[0], matchNo: 1 }, { ...unordered[1], matchNo: 2 }];
    await render({ version: 6, count: 2, numberChanges: 2, effective });
    expect(apply().disabled).toBe(false);
    await click(apply());
    expect(dialog().textContent).toContain('2 場場次號會改變');
    await click(button(dialog(), '套用'));
    expect(Object.fromEntries(mocks.apply.mock.calls[1][1])).toEqual({
      tournamentId: 'test', expectedDraftVersion: '6',
    });
  } finally {
    await close();
  }
});

it('C-23 excludes a called match from the draft swap candidates', async () => {
  const { host, render, close } = mountInspection();
  try {
    const other = { ...second, courtNo: 1, matchNo: 2, scheduledAt: eventTimestamp(day.date, 570) };
    await render({ effective: [first, other] });
    await click(button(host, '繼續編輯'));
    const chooseSwap = async () => {
      const match = host.querySelector(`[id="schedule-match-${first.id}"]`)!;
      await click(button(match, '場次 1 的操作'));
      await click(button(host.querySelector('[role="menu"]')!, '與…對調'));
      return [...dialog().querySelectorAll('option')].map(option => option.value);
    };
    expect(await chooseSwap()).toContain(other.id);
    await click(button(dialog(), '取消'));
    await render({ effective: [first, other], called: new Set([other.id]) });
    expect(await chooseSwap()).not.toContain(other.id);
  } finally {
    await close();
  }
});
