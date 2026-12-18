// @vitest-environment jsdom
import { act, createElement, Fragment, type AnchorHTMLAttributes } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  addDivision: vi.fn(),
  copyDivision: vi.fn(),
  deleteDivision: vi.fn(),
  moveDivision: vi.fn(),
  renameDivision: vi.fn(),
  replaceDivisionResources: vi.fn(),
  updateDivisionRulesDetails: vi.fn(),
  generateDivisionSchedules: vi.fn(),
  analyzeScheduleFit: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
}));
vi.mock('next/link', () => ({
  default: ({ children, onNavigate, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => createElement('a', {
    ...props,
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        onNavigate?.({ preventDefault: () => event.preventDefault() });
      }
    },
  }, children),
}));
vi.mock('@/app/(app)/t/[id]/resource-actions', () => ({
  addDivision: mocks.addDivision,
  copyDivision: mocks.copyDivision,
  deleteDivision: mocks.deleteDivision,
  moveDivision: mocks.moveDivision,
  renameDivision: mocks.renameDivision,
  replaceDivisionResources: mocks.replaceDivisionResources,
  updateDivisionRulesDetails: mocks.updateDivisionRulesDetails,
}));
vi.mock('@/app/(app)/t/[id]/generate-actions', () => ({
  analyzeScheduleFit: mocks.analyzeScheduleFit,
}));
vi.mock('@/app/(app)/t/[id]/schedule-draft-actions', () => ({
  saveDraftMove: vi.fn(), saveDraftSwap: vi.fn(), saveDraftLocks: vi.fn(),
  saveDraftRenumber: vi.fn(),
  applyScheduleDraft: vi.fn(), discardScheduleDraft: vi.fn(), removeDraftMatches: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule-edit-actions', () => ({
  moveMatch: vi.fn(), swapMatches: vi.fn(), setMatchLocks: vi.fn(), renumberByTime: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/schedule/actions', () => ({
  adjustMatch: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/generate-v2-actions', () => ({
  generateAllDivisionsV2: vi.fn(), regenerateAllDivisionsV2: vi.fn(), generateOneDivisionV2: vi.fn(),
}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  generateDivisionSchedules: mocks.generateDivisionSchedules,
}));

import { DivisionBoard, type DivisionBoardProps } from '@/app/(app)/t/[id]/DivisionBoard';
import { GeneratePanel } from '@/app/(app)/t/[id]/GeneratePanel';
import { specimen } from '@/app/style-check/organizer-v2/schedule-step/fixtures';
import { DivisionDraftScope } from '@/lib/divisions/draft-scope';
import { LEGACY_COURT_SHARING } from '@/lib/tournaments/court-sharing';
import type { GenerateReadinessView } from '@/lib/stages/generate-readiness';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mount(node: ReturnType<typeof createElement>) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
  return host;
}

function rerender(node: ReturnType<typeof createElement>) {
  act(() => {
    root!.render(node);
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
  descriptor.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const COURTS = [
  { id: 'c1', courtNo: 1, name: null },
  { id: 'c2', courtNo: 2, name: null },
];
const DAYS = [
  { id: 'd1', dayOrder: 1, date: '2026-12-12', startMinute: 480, endMinute: 1020, breaks: [] },
];

const BASE_PROPS: DivisionBoardProps = {
  tournamentId: 't1',
  revision: 5,
  courts: COURTS,
  days: DAYS,
  divisions: [
    {
      id: 'div1',
      divisionOrder: 1,
      name: '公開組',
      courtNos: [1, 2],
      dayIndexes: [0],
      dayWindows: [{ eventDayId: 'd1', startMinute: null, endMinute: null }],
    },
    {
      id: 'div2',
      divisionOrder: 2,
      name: '全齡組',
      courtNos: [1],
      dayIndexes: [0],
      dayWindows: [{ eventDayId: 'd1', startMinute: null, endMinute: null }],
    },
  ],
  teamCounts: { div1: 8, div2: 4 },
  formatSummaries: { div1: '單敗淘汰' },
  unstartedMatchCounts: { div1: 0, div2: 0 },
  isPublished: false,
  selectedDivisionId: 'div1',
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

describe('DivisionBoard S06 UI flows', () => {
  it('renders 472 empty state and disables 下一步：隊伍 when there are zero divisions', () => {
    const el = mount(createElement(DivisionBoard, {
      ...BASE_PROPS,
      divisions: [],
      selectedDivisionId: null,
    }));

    expect(el.textContent).toContain('尚無組別');
    const nextBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('下一步：隊伍'),
    )!;
    expect(nextBtn.disabled).toBe(true);
  });

  it('creates placeholder division, selects it, updates URL, and focuses+selects name input', async () => {
    mocks.addDivision.mockResolvedValue({
      error: null,
      savedAt: 1,
      createdDivisionId: 'div-new',
      revision: 6,
    });

    const el = mount(createElement(DivisionBoard, BASE_PROPS));
    const addBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('新增組別'),
    )!;
    await act(async () => { addBtn.click(); });

    const submitted = mocks.addDivision.mock.calls[0][1] as FormData;
    expect(submitted.get('name')).toBe('未命名組別');
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    const newDiv = {
      id: 'div-new',
      divisionOrder: 3,
      name: '未命名組別',
      courtNos: [1, 2],
      dayIndexes: [0],
      dayWindows: [{ eventDayId: 'd1', startMinute: null, endMinute: null }],
    };
    rerender(createElement(DivisionBoard, {
      ...BASE_PROPS,
      revision: 6,
      divisions: [...BASE_PROPS.divisions, newDiv],
    }));

    expect(mocks.push).toHaveBeenCalledWith('/t/t1?step=divisions&d=3', { scroll: false });
    expect(el.textContent).toContain('尚未命名');
    expect(el.textContent).toContain('未完成');
    const nameInput = el.querySelector<HTMLInputElement>('input[placeholder="例：男子雙人"]')!;
    expect(nameInput.value).toBe('未命名組別');
    expect(document.activeElement).toBe(nameInput);
    expect(nameInput.selectionStart).toBe(0);
    expect(nameInput.selectionEnd).toBe('未命名組別'.length);

    // Next add uses 未命名組別 2
    mocks.addDivision.mockResolvedValue({
      error: null,
      savedAt: 2,
      createdDivisionId: 'div-new-2',
      revision: 7,
    });
    const addAgain = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('新增組別'),
    )!;
    await act(async () => { addAgain.click(); });
    const submitted2 = mocks.addDivision.mock.calls[1][1] as FormData;
    expect(submitted2.get('name')).toBe('未命名組別 2');
  });

  it('copies selected division, selects copy at the end, focuses+selects name, and maps exhausted error', async () => {
    mocks.copyDivision.mockResolvedValueOnce({
      error: null,
      savedAt: 1,
      createdDivisionId: 'div-copy',
      revision: 6,
    });

    const el = mount(createElement(DivisionBoard, BASE_PROPS));
    const copyBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('複製這個組別'),
    )!;
    await act(async () => { copyBtn.click(); });

    const submitted = mocks.copyDivision.mock.calls[0][1] as FormData;
    expect(submitted.get('sourceDivisionId')).toBe('div1');
    expect(submitted.get('revision')).toBe('5');

    const copiedDiv = {
      id: 'div-copy',
      divisionOrder: 3,
      name: '公開組 複本',
      courtNos: [1, 2],
      dayIndexes: [0],
      dayWindows: [{ eventDayId: 'd1', startMinute: null, endMinute: null }],
    };
    rerender(createElement(DivisionBoard, {
      ...BASE_PROPS,
      revision: 6,
      divisions: [...BASE_PROPS.divisions, copiedDiv],
    }));

    expect(mocks.push).toHaveBeenCalledWith('/t/t1?step=divisions&d=3', { scroll: false });
    const nameInput = el.querySelector<HTMLInputElement>('input[placeholder="例：男子雙人"]')!;
    expect(nameInput.value).toBe('公開組 複本');
    expect(document.activeElement).toBe(nameInput);
    expect(nameInput.selectionStart).toBe(0);
    expect(nameInput.selectionEnd).toBe('公開組 複本'.length);

    mocks.copyDivision.mockResolvedValueOnce({
      error: '複本名稱已用完，請先修改幾個複本的名稱後再試。',
      savedAt: null,
    });
    const copyBtn2 = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('複製這個組別'),
    )!;
    await act(async () => { copyBtn2.click(); });
    expect(el.textContent).toContain('複本名稱已用完，請先修改幾個複本的名稱後再試。');
  });

  it('autosaves name and rules details on blur with 2 對 2 / 3 對 3 / 自訂 options', async () => {
    mocks.renameDivision.mockResolvedValue({ error: null, savedAt: 1 });
    mocks.updateDivisionRulesDetails.mockResolvedValue({ error: null, savedAt: 2 });

    const el = mount(createElement(DivisionBoard, BASE_PROPS));
    const select = el.querySelector<HTMLSelectElement>('select')!;
    const optionLabels = [...select.options].map((opt) => opt.textContent);
    expect(optionLabels).toEqual(['未設定', '2 對 2', '3 對 3', '自訂']);
    expect(el.textContent).not.toContain('單人');

    const nameInput = el.querySelector<HTMLInputElement>('input[placeholder="例：男子雙人"]')!;
    act(() => {
      nameInput.focus();
      setInputValue(nameInput, '男子公開組');
    });
    await act(async () => {
      nameInput.blur();
    });
    expect(mocks.renameDivision).toHaveBeenCalledTimes(1);
    expect((mocks.renameDivision.mock.calls[0][1] as FormData).get('name')).toBe('男子公開組');

    const teamCapInput = el.querySelector<HTMLInputElement>('input[placeholder="不設定"]')!;
    act(() => {
      teamCapInput.focus();
      setInputValue(teamCapInput, '16');
    });
    await act(async () => {
      teamCapInput.blur();
    });
    expect(mocks.updateDivisionRulesDetails).toHaveBeenCalledTimes(1);
    expect((mocks.updateDivisionRulesDetails.mock.calls[0][1] as FormData).get('teamCap')).toBe('16');
  });

  it('locks add, copy, delete, days, and courts when published while keeping name and details editable', () => {
    const el = mount(createElement(DivisionBoard, {
      ...BASE_PROPS,
      isPublished: true,
    }));

    const addBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('新增組別'),
    )!;
    const copyBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('複製這個組別'),
    )!;
    const deleteBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('刪除這個組別'),
    )!;
    const court1 = el.querySelector<HTMLButtonElement>('button[aria-label="場地 1"]')!;
    const nameInput = el.querySelector<HTMLInputElement>('input[placeholder="例：男子雙人"]')!;
    const teamCapInput = el.querySelector<HTMLInputElement>('input[placeholder="不設定"]')!;

    expect(addBtn.disabled).toBe(true);
    expect(copyBtn.disabled).toBe(true);
    expect(deleteBtn.disabled).toBe(true);
    expect(court1.disabled).toBe(true);
    expect(nameInput.disabled).toBe(false);
    expect(teamCapInput.disabled).toBe(false);
  });

  it('deletes division after exact-name confirmation and updates URL to neighbor', async () => {
    mocks.deleteDivision.mockResolvedValue({ error: null, savedAt: 1, notice: 'ok' });

    const el = mount(createElement(DivisionBoard, BASE_PROPS));
    const deleteBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('刪除這個組別'),
    )!;
    act(() => { deleteBtn.click(); });

    const dialog = el.querySelector<HTMLElement>('[role="dialog"]')!;
    const confirmInput = dialog.querySelector<HTMLInputElement>('input[name="confirmationName"]')!;
    act(() => { setInputValue(confirmInput, '公開組'); });

    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent === '刪除組別',
    )!;
    expect(confirmBtn.disabled).toBe(false);

    const form = dialog.closest('body')!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(mocks.deleteDivision).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith('/t/t1?step=divisions&d=2', { scroll: false });
  });

  it('prevents confirm flow when day window exceeds venue hours and preserves input with inline error', async () => {
    const el = mount(createElement(DivisionBoard, {
      ...BASE_PROPS,
      days: [
        { id: 'd1', dayOrder: 1, date: '2026-12-12', startMinute: 480, endMinute: 600, breaks: [] },
      ],
      unstartedMatchCounts: { div1: 4, div2: 0 },
    }));

    const specifyBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('指定時段'),
    )!;
    act(() => { specifyBtn.click(); });

    const startInput = el.querySelector<HTMLInputElement>('input[aria-label*="時段 1 開始時間"]')!;
    const endInput = el.querySelector<HTMLInputElement>('input[aria-label*="時段 1 結束時間"]')!;
    act(() => {
      setInputValue(startInput, '09:00');
      setInputValue(endInput, '12:00');
    });
    await act(async () => {
      endInput.blur();
    });

    expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
    expect(el.textContent).not.toContain('確認並儲存');
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(startInput.value).toBe('09:00');
    expect(endInput.value).toBe('12:00');
    const alerts = [...el.querySelectorAll('[role="alert"]')].map((node) => node.textContent ?? '');
    expect(alerts.some((text) => text.includes('開放時間內'))).toBe(true);
  });

  it('closes confirmation dialog and renders error when allocation save fails after confirming', async () => {
    mocks.replaceDivisionResources.mockResolvedValueOnce({
      error: '排程狀態剛已變更，請重整後再試',
      savedAt: null,
    });

    const el = mount(createElement(DivisionBoard, {
      ...BASE_PROPS,
      unstartedMatchCounts: { div1: 4, div2: 0 },
    }));

    const court2 = el.querySelector<HTMLButtonElement>('button[aria-label="場地 2"]')!;
    act(() => { court2.click(); });

    const saveConfirmBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('確認並儲存'),
    )!;
    act(() => { saveConfirmBtn.click(); });

    const dialog = el.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    const dialogConfirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('清除並修改'),
    )!;
    await act(async () => { dialogConfirm.click(); });

    expect(mocks.replaceDivisionResources).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(el.textContent).toContain('排程狀態剛已變更，請重整後再試');
  });

  it('shows inline error and skips renameDivision when entering an existing division name', async () => {
    const el = mount(createElement(DivisionBoard, BASE_PROPS));
    const nameInput = el.querySelector<HTMLInputElement>('input[placeholder="例：男子雙人"]')!;
    act(() => {
      nameInput.focus();
      setInputValue(nameInput, '全齡組');
    });
    await act(async () => {
      nameInput.blur();
    });

    expect(mocks.renameDivision).not.toHaveBeenCalled();
    expect(el.textContent).toContain('已有同名的組別');
    expect(nameInput.value).toBe('全齡組');
    expect(el.querySelector('nav[aria-label="組別"] button')?.textContent).toContain('公開組');
  });
});

describe('GeneratePanel temporary reorder with confirmation (S06)', () => {
  const readinessTwo: GenerateReadinessView = {
    divisions: [
      {
        id: 'd1',
        name: '公開組',
        ready: true,
        teamCount: 8,
        stageCount: 1,
        stageSummary: '單敗',
        courtNos: [1],
        checks: [],
        fit: {
          state: 'fits',
          summary: {
            divisionId: 'd1',
            matchCount: 7,
            courtsUsed: 1,
            stages: [],
            start: { dayIndex: 0, minute: 480 },
            end: { dayIndex: 0, minute: 600 },
          },
          closingMinute: 1020,
        },
        generation: { state: 'generated', partial: false, checksFailed: false },
      },
      {
        id: 'd2',
        name: '女子組',
        ready: true,
        teamCount: 8,
        stageCount: 1,
        stageSummary: '單敗',
        courtNos: [2],
        checks: [],
        fit: {
          state: 'fits',
          summary: {
            divisionId: 'd2',
            matchCount: 7,
            courtsUsed: 1,
            stages: [],
            start: { dayIndex: 0, minute: 480 },
            end: { dayIndex: 0, minute: 600 },
          },
          closingMinute: 1020,
        },
        generation: { state: 'generated', partial: false, checksFailed: false },
      },
    ],
    readyCount: 2,
    total: 2,
    temporaryDraw: false,
    courtSharing: {
      policy: LEGACY_COURT_SHARING,
      sharesCourts: false,
      comparison: null,
      fillFallback: null,
    },
  };

  it('confirms before calling moveDivision when tournament has matches', async () => {
    const move = holdResponse();
    mocks.moveDivision.mockReturnValue(move.promise);

    const el = mount(createElement(GeneratePanel, {
      tournamentId: 't1',
      blockedReason: null,
      overview: { ...specimen('one').overview, divisions: specimen('one').overview.divisions.slice(0, 2)
        .map((division, index) => ({ ...division, id: readinessTwo.divisions[index].id, name: readinessTwo.divisions[index].name })) },
      selectedId: null,
      revision: 1,
      isPublished: false,
      editCounts: { all: { lockedMatchCount: 0, adjustedMatchCount: 0, adjustedUnlockedCount: 0 }, byDivision: {} },
      totalMatchCount: 14,
      readiness: readinessTwo,
    }));

    const moveUpBtn = el.querySelector<HTMLButtonElement>('button[aria-label="上移「女子組」"]')!;
    act(() => { moveUpBtn.click(); });

    expect(mocks.moveDivision).not.toHaveBeenCalled();
    expect(el.textContent).toContain('上移「女子組」');
    expect(el.textContent).toContain('全部 14 場尚未開始的賽程都會清除');

    const cancelBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '取消')!;
    act(() => { cancelBtn.click(); });
    expect(mocks.moveDivision).not.toHaveBeenCalled();

    act(() => { moveUpBtn.click(); });
    const confirmBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '清除並調整')!;
    await act(async () => { confirmBtn.click(); confirmBtn.click(); });
    expect(el.querySelector('[role="dialog"]')).not.toBeNull();
    expect(confirmBtn.disabled).toBe(true);
    await act(async () => { move.settle({ ...response(2), notice: '已將組別移至第 1 順位。' }); });
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.moveDivision).toHaveBeenCalledTimes(1);
    const sent = mocks.moveDivision.mock.calls[0][1] as FormData;
    expect(sent.get('divisionId')).toBe('d2');
    expect(sent.get('targetOrder')).toBe('1');
  });
});

const STALE = '資料剛被其他分頁更新，請重新整理後再試。';
const UNKNOWN = '無法確認儲存結果。輸入已保留；請重新整理核對後再修改。';
const SAVING = '儲存中…';
const SAVED = '已自動儲存';

function response(revision?: number) {
  return { error: null, savedAt: 1, revision };
}

function holdResponse() {
  let settle!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise((resolve, fail) => { settle = resolve; reject = fail; });
  return { promise, settle, reject };
}

const board = (patch: Partial<DivisionBoardProps> = {}) =>
  createElement(DivisionBoard, { ...BASE_PROPS, ...patch });

function findButton(label: string, scope: ParentNode = host!) {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.textContent?.trim() === label || button.getAttribute('aria-label') === label,
  );
}

function clickScrim(scrim: HTMLElement) {
  for (const type of ['pointerdown', 'pointerup']) {
    scrim.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
  }
  scrim.click();
}

function click(label: string, scope?: ParentNode) {
  const button = findButton(label, scope);
  expect(button, label).toBeDefined();
  button!.click();
}

function court(no: number) {
  return findButton(`場地 ${no}`)!;
}

function selectDivision(name: string) {
  const rail = host!.querySelector('nav[aria-label="組別"]')!;
  const button = Array.from(rail.querySelectorAll('button')).find((item) => item.textContent?.includes(name));
  expect(button, name).toBeDefined();
  button!.click();
}

function editField(which: 'name' | 'cap', value: string) {
  const input = host!.querySelector<HTMLInputElement>(
    which === 'name' ? 'input[placeholder="例：男子雙人"]' : 'input[placeholder="不設定"]',
  )!;
  input.focus();
  setInputValue(input, value);
  return input;
}

function status() {
  return host!.querySelector('[aria-label="步驟操作"] [role="status"]')?.textContent;
}

function allocationCalls() {
  return mocks.replaceDivisionResources.mock.calls.map((call) => {
    const fields = call[1] as FormData;
    return {
      id: fields.get('divisionId'),
      revision: fields.get('revision'),
      courts: fields.getAll('courtIds').sort(),
      days: fields.getAll('dayIds'),
      start: fields.get('dayWindow:d1:0:start'),
      end: fields.get('dayWindow:d1:0:end'),
    };
  });
}

function allocation(id: string, revision: number, courts: string[]) {
  return { id, revision: String(revision), courts, days: ['d1'], start: null, end: null };
}

function confirmAllocation() {
  click('確認並儲存');
}

function confirmInDialog() {
  click('清除並修改', host!.querySelector('[role="dialog"]')!);
}

const court3 = { id: 'c3', courtNo: 3, name: null };
const threeCourts = [...COURTS, court3];
const scheduled = { unstartedMatchCounts: { div1: 4, div2: 0 } };
const withCourts = (index: number, courtNos: number[]) => BASE_PROPS.divisions.map(
  (division, i) => i === index ? { ...division, courtNos } : division,
);

describe('F2b V4 configuration and revision pairing', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.replaceDivisionResources.mockResolvedValue(response(6));
  });

  it('adopts the external court allocation in the same clean editor before the next write', async () => {
    mocks.renameDivision.mockResolvedValue(response(7));
    mocks.replaceDivisionResources.mockResolvedValue(response(8));
    mount(board({ courts: threeCourts }));
    await act(async () => { editField('name', '更名組').blur(); });
    expect(mocks.refresh).toHaveBeenCalled();
    rerender(board({ courts: threeCourts, revision: 7, divisions: withCourts(0, [1, 2, 3]) }));
    expect.soft(court(3).getAttribute('aria-pressed')).toBe('true');
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toEqual([allocation('div1', 7, ['c1', 'c3'])]);
  });

  it.each(['allocation', 'reindexed courts', 'team count', 'revision only'])(
    'keeps the draft and invalidates confirmation after an external %s snapshot',
    async (change) => {
      const patch: Partial<DivisionBoardProps> = { ...scheduled, revision: 6 };
      if (change === 'allocation') patch.divisions = withCourts(0, [1]);
      if (change === 'team count') patch.teamCounts = { div1: 9, div2: 4 };
      if (change === 'reindexed courts') patch.courts = [COURTS[0], { ...court3, courtNo: 2 }];
      mount(board(scheduled));
      act(() => { court(1).click(); });
      act(confirmAllocation);
      rerender(board(patch));
      if (host!.querySelector('[role="dialog"]')) await act(async () => { confirmInDialog(); });
      expect.soft(mocks.replaceDivisionResources).not.toHaveBeenCalled();
      expect.soft(host!.textContent).toContain(STALE);
      expect(court(1).getAttribute('aria-pressed')).toBe('false');
    },
  );

  it('sends the original revision before an external snapshot is visible and keeps a CAS conflict', async () => {
    mocks.replaceDivisionResources.mockResolvedValue({ error: STALE, savedAt: null, conflict: true });
    mount(board());
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    expect(host!.textContent).toContain(STALE);
    expect(court(2).getAttribute('aria-pressed')).toBe('false');
  });

  it('ignores a late older snapshot after adopting a complete newer pairing', async () => {
    mocks.replaceDivisionResources.mockResolvedValue(response(7));
    mount(board({ courts: threeCourts }));
    rerender(board({ courts: threeCourts, revision: 6, divisions: withCourts(0, [1, 2, 3]) }));
    rerender(board({ courts: threeCourts }));
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toEqual([allocation('div1', 6, ['c1', 'c3'])]);
  });

  it('does not send a remaining intent with a newer external version arriving in flight', async () => {
    const first = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise).mockResolvedValue(response(8));
    mount(board({ courts: threeCourts }));
    await act(async () => { court(2).click(); });
    await act(async () => { court(2).click(); court(3).click(); });
    rerender(board({ courts: threeCourts, revision: 7, divisions: withCourts(0, [1, 2]) }));
    await act(async () => { first.settle(response(6)); });
    expect.soft(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    expect.soft(host!.textContent).toContain(STALE);
    expect(court(3).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('F2b Board version continuation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.replaceDivisionResources.mockResolvedValue(response(6));
  });

  it('blocks B when a refresh at 7 precedes the in-flight details response at 8', async () => {
    const details = holdResponse();
    mocks.renameDivision.mockResolvedValue(response(6));
    mocks.updateDivisionRulesDetails.mockReturnValue(details.promise);
    mocks.replaceDivisionResources.mockResolvedValue(response(9));
    mount(board({ courts: threeCourts }));
    await act(async () => { editField('name', '更名組').blur(); });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    await act(async () => { editField('cap', '16').blur(); });
    expect(mocks.updateDivisionRulesDetails).toHaveBeenCalledTimes(1);
    rerender(board({ courts: threeCourts, revision: 7 }));
    await act(async () => { details.settle(response(8)); });
    act(() => { selectDivision('全齡組'); });
    await act(async () => { court(2).click(); });
    expect.soft(mocks.replaceDivisionResources).not.toHaveBeenCalled();
    expect.soft(host!.textContent).toContain(STALE);
    expect(court(2).getAttribute('aria-pressed')).toBe('true');
  });

  it.each(['name', 'cap', 'court'] as const)('continues an in-flight A %s write when B immediately edits courts', async (kind) => {
    const first = holdResponse();
    const target = kind === 'name' ? mocks.renameDivision : kind === 'cap'
      ? mocks.updateDivisionRulesDetails : mocks.replaceDivisionResources;
    target.mockReturnValueOnce(first.promise);
    mocks.replaceDivisionResources.mockResolvedValue(response(7));
    mount(board());
    await act(async () => {
      if (kind === 'court') court(2).click();
      else editField(kind, kind === 'name' ? '更名組' : '16').blur();
    });
    const firstCalls = kind === 'court' ? [allocation('div1', 5, ['c1'])] : [];
    expect(target).toHaveBeenCalledTimes(1);
    act(() => { selectDivision('全齡組'); });
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toEqual(firstCalls);
    await act(async () => { first.settle(response(6)); });
    expect(allocationCalls()).toEqual([...firstCalls, allocation('div2', 6, ['c1', 'c2'])]);
    expect(host!.textContent).not.toContain(STALE);
    expect(status()).toBe(SAVED);
  });

  it.each([
    ['jump with an earlier snapshot', 7, 6, false],
    ['higher snapshot before the response', 6, 7, false],
    ['missing write-after-read revision', undefined, undefined, false],
    ['same revision snapshot', 6, 5, true],
    ['matching new snapshot before the response', 6, 6, true],
    ['older snapshot', 6, 4, true],
  ] as const)('rechecks queued work after a %s', async (_case, reply, snapshot, allowed) => {
    const first = holdResponse();
    mocks.renameDivision.mockReturnValue(first.promise);
    mocks.replaceDivisionResources.mockResolvedValue(response(7));
    mount(board());
    await act(async () => { editField('name', '更名組').blur(); });
    act(() => { selectDivision('全齡組'); });
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toEqual([]);
    if (snapshot !== undefined) rerender(board({ revision: snapshot }));
    await act(async () => { first.settle(response(reply)); });
    expect.soft(allocationCalls()).toEqual(allowed ? [allocation('div2', 6, ['c1', 'c2'])] : []);
    expect(host!.textContent?.includes(STALE)).toBe(!allowed);
  });

  it('blocks an old same-division remount and adopts the committed allocation on discard', async () => {
    const first = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise).mockResolvedValue(response(7));
    mount(board({ courts: threeCourts }));
    await act(async () => { court(2).click(); });
    act(() => { selectDivision('全齡組'); });
    act(() => { selectDivision('公開組'); });
    await act(async () => { first.settle(response(6)); });
    await act(async () => { court(3).click(); });
    expect.soft(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    expect(host!.textContent).toContain(STALE);
    rerender(board({ courts: threeCourts, revision: 6, divisions: withCourts(0, [1]) }));
    await act(async () => { click('捨棄修改'); });
    expect(allocationCalls()).toHaveLength(1);
    await act(async () => { court(3).click(); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1']), allocation('div1', 6, ['c1', 'c3'])]);
  });

  it.each(['add', 'add and name', 'copy snapshot first', 'copy response first'] as const)(
    'saves the first edit from the completed new group snapshot after %s',
    async (kind) => {
      const isAdd = kind.startsWith('add');
      const first = holdResponse();
      const newId = 'new-division';
      const newRevision = isAdd ? 7 : 6;
      const newDivision = { ...BASE_PROPS.divisions[0], id: newId, divisionOrder: 3, name: '新組別', courtNos: [1, 3] };
      const newSnapshot = { revision: newRevision, courts: threeCourts, divisions: [...BASE_PROPS.divisions, newDivision] };
      (isAdd ? mocks.addDivision : mocks.copyDivision).mockReturnValue(first.promise);
      mocks.renameDivision.mockResolvedValue(response(8));
      const sent = kind === 'add and name' ? 8 : newRevision;
      mocks.replaceDivisionResources.mockResolvedValue(response(sent + 1));
      mount(board({ courts: threeCourts }));
      await act(async () => { click(isAdd ? '新增組別' : '複製這個組別'); });
      if (isAdd) {
        rerender(board({ ...newSnapshot, revision: 6, divisions: [...BASE_PROPS.divisions, { ...newDivision, courtNos: [] }] }));
      } else if (kind === 'copy snapshot first') {
        rerender(board(newSnapshot));
      }
      await act(async () => { first.settle({ ...response(newRevision), createdDivisionId: newId }); });
      if (isAdd) expect.soft(mocks.push).not.toHaveBeenCalled();
      if (kind !== 'copy snapshot first') rerender(board(newSnapshot));
      expect(mocks.push).toHaveBeenCalledWith('/t/t1?step=divisions&d=3', { scroll: false });
      if (kind === 'add and name') {
        act(() => { editField('name', '新組正式名稱'); });
        await act(async () => { court(2).focus(); court(2).click(); });
      } else {
        await act(async () => { court(2).click(); });
      }
      expect(allocationCalls()).toEqual([allocation(newId, sent, ['c1', 'c2', 'c3'])]);
      expect(status()).toBe(SAVED);
    },
  );

  it('revokes confirmation after compatible local metadata advances its revision', async () => {
    mocks.renameDivision.mockResolvedValue(response(6));
    mount(board(scheduled));
    act(() => { court(2).click(); });
    act(() => { editField('name', '更名組').blur(); confirmAllocation(); });
    await act(async () => {});
    if (host!.querySelector('[role="dialog"]')) await act(async () => { confirmInDialog(); });
    expect.soft(allocationCalls()).toEqual([]);
    expect(host!.textContent).toContain(STALE);
  });
});

describe('F2b V3 latest submitted intent', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.replaceDivisionResources.mockResolvedValue(response(6));
  });

  it.each([2, 3, 4])('coalesces %i rapid court toggles and stays saving until the last request settles', async (count) => {
    const first = holdResponse();
    const second = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise).mockReturnValue(second.promise);
    mount(board());
    await act(async () => { court(2).click(); });
    for (let i = 1; i < count; i++) act(() => { court(2).click(); });
    expect.soft(status()).toBe(SAVING);
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    await act(async () => { first.settle(response(6)); });
    const expected = [allocation('div1', 5, ['c1'])];
    if (count % 2 === 0) {
      expected.push(allocation('div1', 6, ['c1', 'c2']));
      expect.soft(status()).toBe(SAVING);
    }
    expect.soft(allocationCalls()).toEqual(expected);
    await act(async () => { second.settle(response(7)); });
    expect(status()).toBe(SAVED);
    expect(court(2).getAttribute('aria-pressed')).toBe(String(count % 2 === 0));
  });

  it.each([3, 4])('does not blindly retry after an explicit rejection and %i toggles', async (count) => {
    const first = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise).mockResolvedValue(response(6));
    mount(board());
    await act(async () => { court(2).click(); });
    for (let i = 1; i < count; i++) act(() => { court(2).click(); });
    await act(async () => { first.settle({ error: '修改被拒絕', savedAt: null }); });
    expect.soft(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    expect(host!.textContent?.includes('修改被拒絕')).toBe(count === 3);
    expect(status()).toBe(count === 3 ? '尚未儲存，請查看錯誤提示' : SAVED);
  });

  it.each(['conflict', 'locked'] as const)('retains a %s even when the latest intent equals the old configuration', async (kind) => {
    const first = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise).mockResolvedValue(response(6));
    mount(board());
    await act(async () => { court(2).click(); });
    act(() => { court(2).click(); });
    await act(async () => { first.settle({ error: '修改被阻擋', savedAt: null, [kind]: true }); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    expect(host!.textContent).toContain('修改被阻擋');
    expect(status()).toBe('尚未儲存，請查看錯誤提示');
    expect(findButton('重新整理')).toBeDefined();
    expect(court(2).getAttribute('aria-pressed')).toBe('true');
  });

  it.each(['reject', 'marker', 'missing', 'unproven revision'])(
    'stops after an unknown result (%s) even when the server could have committed',
    async (kind) => {
      const first = holdResponse();
      let serverCourts = ['c1', 'c2'];
      mocks.replaceDivisionResources.mockImplementationOnce((_state, fields: FormData) => {
        serverCourts = fields.getAll('courtIds').map(String);
        return first.promise;
      }).mockResolvedValue(response(7));
      mount(board());
      await act(async () => { court(2).click(); });
      act(() => { court(2).click(); });
      await act(async () => {
        if (kind === 'reject') first.reject(new Error('transport'));
        else if (kind === 'marker') first.settle({ error: '無法儲存，請稍後再試。', savedAt: null, outcomeUnknown: true });
        else first.settle(response(kind === 'unproven revision' ? 7 : undefined));
      });
      expect(serverCourts).toEqual(['c1']);
      expect.soft(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
      expect.soft(status()).toBe('尚未儲存，請查看錯誤提示');
      expect.soft(host!.textContent).toContain(UNKNOWN);
      expect.soft(findButton('重新整理')).toBeDefined();
      expect(findButton('捨棄修改')).toBeUndefined();
      expect(court(2).getAttribute('aria-pressed')).toBe('true');
    },
  );

  it.each(['name', 'format'] as const)('saves the last submitted %s when returning to the initial value mid-flight', async (kind) => {
    const first = holdResponse();
    const last = holdResponse();
    const action = kind === 'name' ? mocks.renameDivision : mocks.updateDivisionRulesDetails;
    action.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
    mount(board());
    const change = (original: boolean) => {
      if (kind === 'name') editField('name', original ? '公開組' : '更名組').blur();
      else {
        const select = host!.querySelector('select')!;
        select.value = original ? '' : 'triples';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };
    await act(async () => { change(false); });
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => { change(true); });
    await act(async () => { first.settle(response(6)); });
    const field = kind === 'name' ? 'name' : 'playFormat';
    expect.soft(action.mock.calls.map(([, form]) => form.get(field))).toEqual(
      kind === 'name' ? ['更名組', '公開組'] : ['triples', ''],
    );
    expect.soft(status()).toBe(SAVING);
    await act(async () => { last.settle(response(7)); });
    expect(status()).toBe(SAVED);
    expect(host!.querySelector<HTMLInputElement | HTMLSelectElement>(
      kind === 'name' ? 'input[placeholder="例：男子雙人"]' : 'select',
    )!.value).toBe(kind === 'name' ? '公開組' : '');
  });

  it('prioritizes the dirty configuration over a successful name save', async () => {
    const rename = holdResponse();
    mocks.renameDivision.mockReturnValue(rename.promise);
    mount(board(scheduled));
    await act(async () => { editField('name', '更名組').blur(); });
    act(() => { court(2).click(); });
    await act(async () => { rename.settle(response(6)); });
    expect(status()).toBe('有修改尚未儲存');
  });

  it('coalesces day and bulk court intents while preserving the last full payload', async () => {
    const first = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise).mockResolvedValue(response(7));
    mount(board());
    await act(async () => { click('全不選'); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, [])]);
    await act(async () => { click('全選'); });
    const dayControl = host!.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    await act(async () => { dayControl.click(); });
    await act(async () => { first.settle(response(6)); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, []), { ...allocation('div1', 6, ['c1', 'c2']), days: [] }]);
    expect(status()).toBe(SAVED);
  });
});

describe('F2b discard and recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.replaceDivisionResources.mockResolvedValue(response(6));
  });

  it.each(['cancel', 'escape', 'backdrop'])('keeps a confirmation draft after %s and discards with zero writes', async (reason) => {
    mocks.replaceDivisionResources.mockResolvedValue(response(6));
    mount(board(scheduled));
    act(() => { court(2).click(); });
    const trigger = findButton('確認並儲存')!;
    act(() => { trigger.focus(); trigger.click(); });
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(findButton('捨棄修改', dialog)).toBeUndefined();
    act(() => {
      if (reason === 'cancel') click('取消', dialog);
      else if (reason === 'escape') (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else clickScrim(dialog.parentElement!);
    });
    expect(host!.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(court(2).getAttribute('aria-pressed')).toBe('false');
    expect(status()).toBe('有修改尚未儲存');
    await act(async () => { click('捨棄修改'); });
    expect(allocationCalls()).toEqual([]);
    expect(court(2).getAttribute('aria-pressed')).toBe('true');
    expect(status()).toBe(SAVED);
    act(() => { court(1).click(); });
    act(confirmAllocation);
    await act(async () => { confirmInDialog(); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c2'])]);
  });

  it('restores the first confirmed configuration when the follow-up is rejected', async () => {
    const first = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ error: '補送被拒絕', savedAt: null })
      .mockResolvedValue(response(7));
    mount(board({ courts: threeCourts }));
    await act(async () => { court(2).click(); });
    act(() => { court(2).click(); });
    await act(async () => { first.settle(response(6)); });
    expect.soft(host!.textContent).toContain('補送被拒絕');
    expect(court(2).getAttribute('aria-pressed')).toBe('true');
    expect.soft(allocationCalls()).toEqual([allocation('div1', 5, ['c1']), allocation('div1', 6, ['c1', 'c2'])]);
    await act(async () => { click('捨棄修改'); });
    expect(allocationCalls()).toHaveLength(2);
    expect(court(2).getAttribute('aria-pressed')).toBe('false');
    expect(status()).toBe(SAVED);
    await act(async () => { court(3).click(); });
    expect(allocationCalls()[2]).toEqual(allocation('div1', 6, ['c1', 'c3']));
  });

  it.each([true, false])('discards a conflict (snapshot already delivered: %s) without writing', async (beforeDiscard) => {
    mocks.replaceDivisionResources.mockResolvedValueOnce({ error: STALE, savedAt: null, conflict: true })
      .mockResolvedValue(response(7));
    const refreshed = { courts: threeCourts, revision: 6, divisions: withCourts(0, [1, 2, 3]) };
    mount(board({ courts: threeCourts }));
    await act(async () => { court(2).click(); });
    if (beforeDiscard) rerender(board(refreshed));
    else expect.soft(findButton('重新整理')).toBeDefined();
    await act(async () => { click('捨棄修改'); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    expect(court(2).getAttribute('aria-pressed')).toBe('true');
    if (!beforeDiscard) {
      expect(status()).toBe('尚未儲存，請查看錯誤提示');
      expect(host!.textContent).toContain(STALE);
      rerender(board(refreshed));
    }
    expect(host!.textContent).not.toContain(STALE);
    expect(court(3).getAttribute('aria-pressed')).toBe('true');
    await act(async () => { court(1).click(); });
    expect(allocationCalls()[1]).toEqual(allocation('div1', 6, ['c2', 'c3']));
  });

  it('discards a locked draft but preserves the lock until reload', async () => {
    const error = '目前有比賽正在進行，無法修改組別資源。';
    mocks.replaceDivisionResources.mockResolvedValue({ error, savedAt: null, locked: true });
    mount(board());
    await act(async () => { court(2).click(); });
    await act(async () => { click('捨棄修改'); });
    expect(allocationCalls()).toHaveLength(1);
    expect(court(2).getAttribute('aria-pressed')).toBe('true');
    expect(status()).toBe('尚未儲存，請查看錯誤提示');
    expect(host!.textContent).toContain(error);
    expect(findButton('重新整理')).toBeDefined();
    await act(async () => { court(1).click(); });
    expect(allocationCalls()).toHaveLength(1);
  });

  it('preserves unknown blocking across remount and spontaneous snapshot delivery', async () => {
    mocks.replaceDivisionResources.mockResolvedValueOnce({ error: '失敗', savedAt: null, outcomeUnknown: true })
      .mockResolvedValue(response(7));
    mount(board());
    await act(async () => { court(2).click(); });
    act(() => { selectDivision('全齡組'); });
    rerender(board({ revision: 6, divisions: withCourts(0, [1]) }));
    act(() => { selectDivision('公開組'); });
    expect.soft(host!.textContent).toContain(UNKNOWN);
    expect(findButton('捨棄修改')).toBeUndefined();
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toHaveLength(1);
    expect(status()).toBe('尚未儲存，請查看錯誤提示');
  });

  it.each(['09:00', 'invalid'])('discards focused window text %s without a blur write', async (value) => {
    mocks.replaceDivisionResources.mockResolvedValue(response(6));
    const withWindow = BASE_PROPS.divisions.map((division) => ({
      ...division, dayWindows: [{ eventDayId: 'd1', startMinute: 480, endMinute: 600 }],
    }));
    mount(board({ divisions: withWindow }));
    const start = () => host!.querySelector<HTMLInputElement>('input[aria-label*="時段 1 開始時間"]')!;
    act(() => { start().focus(); setInputValue(start(), value); });
    const discard = findButton('捨棄修改');
    expect(discard).toBeDefined();
    await act(async () => { discard!.focus(); discard!.click(); });
    expect(allocationCalls()).toEqual([]);
    expect(status()).toBe(SAVED);
    expect(start().value).toBe('08:00');
    expect(start().validity.valid).toBe(true);
    expect(start().getAttribute('aria-invalid')).not.toBe('true');
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toEqual([{ ...allocation('div1', 5, ['c1']), start: '08:00', end: '10:00' }]);
  });

  it('offers no discard when clean, queued, or in flight', async () => {
    const rename = holdResponse();
    const first = holdResponse();
    mocks.renameDivision.mockReturnValue(rename.promise);
    mocks.replaceDivisionResources.mockReturnValue(first.promise);
    mount(board());
    expect(findButton('捨棄修改')).toBeUndefined();
    await act(async () => { editField('name', '更名組').blur(); });
    await act(async () => { court(2).click(); });
    expect(status()).toBe(SAVING);
    expect(findButton('捨棄修改')).toBeUndefined();
    expect(allocationCalls()).toHaveLength(0);
    await act(async () => { rename.settle(response(6)); });
    expect(status()).toBe(SAVING);
    expect(findButton('捨棄修改')).toBeUndefined();
    expect(allocationCalls()).toEqual([allocation('div1', 6, ['c1'])]);
    await act(async () => { first.settle(response(7)); });
    expect(status()).toBe(SAVED);
    expect(findButton('捨棄修改')).toBeUndefined();
  });

  it('keeps confirmation busy through Escape and saves a window blur then removal', async () => {
    const first = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(first.promise).mockResolvedValue(response(7));
    mount(board(scheduled));
    act(() => { click('指定時段'); });
    const start = host!.querySelector<HTMLInputElement>('input[aria-label*="時段 1 開始時間"]')!;
    act(() => { start.focus(); setInputValue(start, '09:00'); });
    await act(async () => { start.blur(); });
    expect(allocationCalls()).toEqual([]);
    act(confirmAllocation);
    await act(async () => { confirmInDialog(); });
    expect(allocationCalls()).toEqual([{ ...allocation('div1', 5, ['c1', 'c2']), start: '09:00', end: '17:00' }]);
    act(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host!.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => { first.settle(response(6)); });
    rerender(board({ revision: 6, divisions: BASE_PROPS.divisions.map((d) => d.id === 'div1'
      ? { ...d, dayWindows: [{ eventDayId: 'd1', startMinute: 540, endMinute: 1020 }] } : d) }));
    const remove = host!.querySelector<HTMLButtonElement>('button[aria-label^="移除"][aria-label$="時段 1"]')!;
    await act(async () => { remove.click(); });
    expect(allocationCalls()[1]).toEqual(allocation('div1', 6, ['c1', 'c2']));
  });
});

describe('F2b configuration boundaries', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.replaceDivisionResources.mockResolvedValue(response(7));
  });

  it('saves a same-editor court edit after moving focus directly from the team cap', async () => {
    const cap = holdResponse();
    mocks.updateDivisionRulesDetails.mockReturnValue(cap.promise);
    mount(board());
    act(() => { editField('cap', '16'); });
    await act(async () => { court(2).focus(); court(2).click(); });
    expect(mocks.updateDivisionRulesDetails).toHaveBeenCalledTimes(1);
    expect(allocationCalls()).toEqual([]);
    expect(status()).toBe(SAVING);
    await act(async () => { cap.settle(response(6)); });
    expect(allocationCalls()).toEqual([allocation('div1', 6, ['c1'])]);
    expect(host!.textContent).not.toContain(STALE);
    expect(status()).toBe(SAVED);
  });

  it('holds unsubmitted window text against a newer resource map until discard', async () => {
    mount(board({ courts: threeCourts }));
    act(() => { click('指定時段'); });
    const start = host!.querySelector<HTMLInputElement>('input[aria-label*="時段 1 開始時間"]')!;
    act(() => { setInputValue(start, '09:00'); });
    rerender(board({
      revision: 6,
      courts: [COURTS[0], { ...court3, courtNo: 2 }],
      divisions: withCourts(0, [1, 2]),
    }));
    expect(host!.textContent).toContain(STALE);
    expect(start.value).toBe('09:00');
    expect(allocationCalls()).toEqual([]);
    await act(async () => { click('捨棄修改'); });
    expect(allocationCalls()).toEqual([]);
    expect(host!.querySelector('input[aria-label*="時段 1 開始時間"]')).toBeNull();
    await act(async () => { court(1).click(); });
    expect(allocationCalls()).toEqual([allocation('div1', 6, ['c3'])]);
  });

  it('does not adopt a later snapshot when discarding a locked draft and keeps the lock on remount', async () => {
    const error = '目前有比賽正在進行，無法修改組別資源。';
    mocks.replaceDivisionResources.mockResolvedValue({ error, savedAt: null, locked: true });
    mount(board({ courts: threeCourts }));
    await act(async () => { court(2).click(); });
    rerender(board({ revision: 6, courts: threeCourts, divisions: withCourts(0, [1, 3]) }));
    await act(async () => { click('捨棄修改'); });
    expect(court(2).getAttribute('aria-pressed')).toBe('true');
    expect(court(3).getAttribute('aria-pressed')).toBe('false');
    act(() => { selectDivision('全齡組'); });
    act(() => { selectDivision('公開組'); });
    expect(host!.textContent).toContain(error);
    expect(findButton('重新整理')).toBeDefined();
    await act(async () => { court(2).click(); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
  });

  it('uses the reloaded full snapshot after an unknown allocation result', async () => {
    mocks.replaceDivisionResources.mockResolvedValueOnce({ error: '失敗', savedAt: null, outcomeUnknown: true });
    mount(board({ courts: threeCourts }));
    await act(async () => { court(2).click(); });
    const next = { revision: 6, courts: threeCourts, divisions: withCourts(0, [1]) };
    rerender(board(next));
    expect(host!.textContent).toContain(UNKNOWN);
    expect(findButton('重新整理')).toBeDefined();
    expect(allocationCalls()).toHaveLength(1);
    // A new document mount represents the reload boundary in jsdom.
    act(() => root!.unmount());
    host!.remove();
    mount(board(next));
    expect(host!.textContent).not.toContain(UNKNOWN);
    expect(court(2).getAttribute('aria-pressed')).toBe('false');
    await act(async () => { court(3).click(); });
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1']), allocation('div1', 6, ['c1', 'c3'])]);
  });
});

describe('F6 division pending row', () => {
  let scroll: ReturnType<typeof vi.spyOn>;
  let visible: boolean;

  function rect(top = 0, width = 0, height = 0): DOMRect {
    return { x: 0, y: top, top, left: 0, width, height, bottom: top + height, right: width, toJSON: () => ({}) };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.replaceDivisionResources.mockResolvedValue(response(6));
    visible = false;
    scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1500);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('[class*="pendingConfirmBar"]')) return rect(visible ? 650 : 690, 300, 50);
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

  function open() {
    const trigger = findButton('確認並儲存')!;
    act(() => { trigger.focus(); trigger.click(); });
    return trigger;
  }

  function close(reason: string = 'cancel') {
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() => {
      if (reason === 'cancel') click('取消', dialog);
      else if (reason === 'escape') dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else clickScrim(dialog.parentElement!);
    });
  }

  it.each(['cancel', 'escape', 'backdrop'])('reveals the whole row after %s and preserves restored focus', async (reason) => {
    mount(board(scheduled));
    act(() => { court(2).click(); });
    await frames();
    expect(scroll).not.toHaveBeenCalled();
    const trigger = open();
    close(reason);
    await frames();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: 'instant' });
    expect(document.activeElement).toBe(trigger);
    expect(allocationCalls()).toEqual([]);
  });

  it('reveals a focused 17:99 edit once while the discard button stays available', async () => {
    mount(board({ divisions: BASE_PROPS.divisions.map((division) => ({
      ...division, dayWindows: [{ eventDayId: 'd1', startMinute: 480, endMinute: 600 }],
    })) }));
    const start = host!.querySelector<HTMLInputElement>('input[aria-label*="時段 1 開始時間"]')!;
    act(() => { start.focus(); setInputValue(start, '17:99'); });
    await frames();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: 'instant' });
    expect(document.activeElement).toBe(start);
    act(() => setInputValue(start, '17:98'));
    await frames();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(allocationCalls()).toEqual([]);
  });

  it('keeps a request through same-time text normalization on blur', async () => {
    mount(board({ ...scheduled, divisions: BASE_PROPS.divisions.map((division) => ({
      ...division, dayWindows: [{ eventDayId: 'd1', startMinute: 480, endMinute: 600 }],
    })) }));
    const start = host!.querySelector<HTMLInputElement>('input[aria-label*="時段 1 開始時間"]')!;
    act(() => { start.focus(); setInputValue(start, '9'); });
    act(() => start.blur());
    await frames();
    expect(start.value).toBe('09:00');
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: 'instant' });
    expect(allocationCalls()).toEqual([]);
  });

  it('skips the old close after immediate reopen or snapshot revocation', async () => {
    mount(board(scheduled));
    act(() => { court(2).click(); });
    open();
    close();
    open();
    await frames();
    expect(scroll).not.toHaveBeenCalled();
    rerender(board({ ...scheduled, revision: 6 }));
    await frames();
    expect(host!.querySelector('[role="dialog"]')).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
  });

  it('skips when native focus restoration reveals the row', async () => {
    mount(board(scheduled));
    act(() => { court(2).click(); });
    const trigger = open();
    trigger.addEventListener('focus', () => { visible = true; }, { once: true });
    close();
    await frames();
    expect(visible).toBe(true);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('skips a busy close and successful confirmation', async () => {
    const result = holdResponse();
    mocks.replaceDivisionResources.mockReturnValueOnce(result.promise);
    mount(board(scheduled));
    act(() => { court(2).click(); });
    open();
    await act(async () => { confirmInDialog(); });
    close('escape');
    await frames();
    expect(host!.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => { result.settle(response(6)); });
    await frames();
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe('P3c navigation and committed names', () => {
  const rails = () => [...host!.querySelectorAll('nav[aria-label="組別"] button')].slice(0, 2);

  it.each([
    ['全齡組', '已有同名的組別', 0],
    ['', '請輸入組別名稱', 0],
    ['伺服器拒絕', '無法修改組別', 1],
  ] as const)('keeps the rail name when the input is %j', async (value, error, writes) => {
    mocks.renameDivision.mockResolvedValue({ error: '無法修改組別', savedAt: null });
    mount(board());
    await act(async () => { editField('name', value).blur(); });
    expect(mocks.renameDivision).toHaveBeenCalledTimes(writes);
    expect(host!.textContent).toContain(error);
    expect(host!.querySelector<HTMLInputElement>('input[placeholder="例：男子雙人"]')?.value).toBe(value);
    expect(rails()[0].textContent).toContain('公開組');
  });

  it('warns on document unload while allocation awaits confirmation', () => {
    mount(board(scheduled));
    act(() => { court(2).click(); });
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('blocks the Next link while allocation awaits confirmation', () => {
    mount(board(scheduled));
    const link = host!.querySelector('a[href$="/teams"]')!;
    act(() => { court(2).click(); });
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => { link.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(findButton('確認並儲存')).toBeDefined();
    expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
  });

  it('keeps a confirmation draft when asked to switch A to B and back', () => {
    mount(board(scheduled));
    act(() => { court(2).click(); });
    act(() => { selectDivision('全齡組'); });
    act(() => { selectDivision('公開組'); });
    expect(findButton('確認並儲存')).toBeDefined();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
  });
});

describe('P3c draft transitions', () => {
  const teamsHref = '/t/t1/d/div1/teams';
  const nameInput = () => host!.querySelector<HTMLInputElement>('input[placeholder="例：男子雙人"]')!;
  const clock = () => host!.querySelector<HTMLInputElement>('input[aria-label*="時段 1 開始時間"]')!;
  const rail = () => host!.querySelector('nav[aria-label="組別"] button')!;
  const next = () => host!.querySelector<HTMLAnchorElement>('a[href$="/teams"]')!;
  const activate = (target: HTMLElement, options: MouseEventInit = {}) =>
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...options }));
  const shellLinks = () => createElement('header', null,
    createElement('a', { href: '/t/t1' }, '賽事首頁'),
    createElement('a', { href: '/t/t1?step=resources' }, '賽事設定'),
  );

  beforeEach(() => {
    vi.resetAllMocks();
    window.history.replaceState(null, '', '/t/t1?step=divisions&d=1');
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('changes the rail only after accepting the saved name in a complete snapshot', async () => {
    mocks.renameDivision.mockResolvedValue(response(6));
    mount(board());
    await act(async () => { editField('name', '更名組').blur(); });
    expect(rail().textContent).toContain('公開組');
    expect(mocks.renameDivision.mock.calls[0][1].get('name')).toBe('更名組');
    rerender(board({ revision: 4 }));
    expect(rail().textContent).toContain('公開組');
    rerender(board({ revision: 6, divisions: [{ ...BASE_PROPS.divisions[0], name: '更名組' }, BASE_PROPS.divisions[1]] }));
    expect(rail().textContent).toContain('更名組');
    rerender(board({ revision: 5 }));
    expect(rail().textContent).toContain('更名組');
  });

  it.each(['before', 'after'] as const)('converges the name input and rail when the rename response arrives %s remount', async (order) => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValue(pending.promise);
    mount(board());

    await act(async () => { editField('name', '更名組').blur(); });
    act(() => { selectDivision('全齡組'); });

    const settle = () => act(async () => { pending.settle(response(6)); });
    if (order === 'before') await settle();
    act(() => { selectDivision('公開組'); });
    if (order === 'after') await settle();

    // Navigation can remount A from revision 5 before the refresh delivers revision 6.
    expect(rail().textContent).toContain('公開組');
    const nameBeforeRefresh = nameInput().value;
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    rerender(board({ revision: 6, divisions: [{ ...BASE_PROPS.divisions[0], name: '更名組' }, BASE_PROPS.divisions[1]] }));
    expect(rail().textContent).toContain('更名組');
    expect(nameInput().value).toBe('更名組');
    expect(nameBeforeRefresh).toBe('更名組');
    await act(async () => { nameInput().focus(); nameInput().blur(); });
    expect(mocks.renameDivision.mock.calls.map(([, data]) => [data.get('divisionId'), data.get('name')]))
      .toEqual([['div1', '更名組']]);
    expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
  });

  it('does not publish a specimen name draft when saving its court configuration', async () => {
    mount(board({ specimenMode: true }));
    act(() => { editField('name', '暫存名稱'); });
    await act(async () => { court(2).click(); });
    expect(nameInput().value).toBe('暫存名稱');
    expect(rail().textContent).toContain('公開組');
    expect(rail().textContent).toContain('場地 1');
    expect(mocks.renameDivision).not.toHaveBeenCalled();
    expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
  });

  it.each(['場地待確認', '無效時段', '無效名稱', '無效規程'] as const)(
    'keeps %s and its reason when navigating to the rail, Next, header or stepper',
    async (kind) => {
      mount(createElement(Fragment, null, shellLinks(), board(scheduled)));
      let reason: string;
      if (kind === '無效時段') act(() => { click('指定時段'); });
      act(() => {
        switch (kind) {
          case '場地待確認':
            court(2).click(); reason = '有修改尚未儲存'; break;
          case '無效時段':
            setInputValue(clock(), '06:00'); reason = '開放時間內'; break;
          case '無效名稱':
            editField('name', '全齡組'); reason = '已有同名的組別'; break;
          case '無效規程':
            editField('cap', '0'); reason = '隊數上限'; break;
        }
      });
      await act(async () => {
        selectDivision('全齡組');
        // detail=0 is the click dispatched by keyboard activation.
        for (const target of [next(), ...host!.querySelectorAll<HTMLElement>('header a')]) {
          expect(activate(target, { detail: 0 })).toBe(false);
        }
        await Promise.resolve();
      });
      expect(host!.textContent).toContain(reason!);
      expect(host!.textContent).toContain('組別修改尚未儲存');
      expect(rail().getAttribute('aria-current')).toBe('true');
      expect(mocks.push).not.toHaveBeenCalled();
      expect(mocks.renameDivision).not.toHaveBeenCalled();
      expect(mocks.updateDivisionRulesDetails).not.toHaveBeenCalled();
      expect(mocks.replaceDivisionResources).not.toHaveBeenCalled();
    },
  );

  it('guards an editor link and keeps native anchor, modifier, new-tab and download handling', () => {
    mount(createElement(Fragment, null,
      createElement('a', { href: '#divisions' }, '頁內'),
      createElement('a', { href: '/other', target: '_blank' }, '新分頁'),
      createElement('a', { href: '/download', download: true }, '下載'),
      board({ courts: [] }),
    ));
    act(() => { editField('name', '全齡組'); });
    const inside = host!.querySelector<HTMLAnchorElement>('a[href$="sub=courts"]')!;
    expect(inside).toBeTruthy();
    const reached = vi.fn((event: Event) => event.preventDefault());
    const native = [...host!.querySelectorAll<HTMLAnchorElement>('a')].filter((link) => link === inside
      || link.hasAttribute('download') || link.target === '_blank' || link.hash === '#divisions');
    for (const link of native) link.addEventListener('click', reached);
    act(() => {
      for (const link of native) activate(link, link === inside ? { metaKey: true } : {});
      expect(reached).toHaveBeenCalledTimes(4);
      expect(activate(inside)).toBe(false);
    });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.renameDivision).not.toHaveBeenCalled();
  });

  it('leaves after the first requested link once its exact draft settles', async () => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValue(pending.promise);
    mount(createElement(Fragment, null, shellLinks(), board()));
    await act(async () => {
      editField('name', '新名稱');
      activate(next());
      activate(next());
      activate(host!.querySelector('header a')!);
    });
    expect(mocks.renameDivision).toHaveBeenCalledTimes(1);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(status()).toContain('完成後會前往所選頁面');
    await act(async () => { pending.settle(response(6)); });
    expect(mocks.push.mock.calls).toEqual([[teamsHref]]);
  });

  it.each(['edit', 'history'] as const)('cancels an older destination on %s', async (kind) => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValue(pending.promise);
    mount(board());
    await act(async () => {
      editField('name', '先送出').blur();
      activate(next());
    });
    act(() => {
      if (kind === 'edit') editField('name', '後輸入');
      else {
        window.history.replaceState(null, '', '/t/t1?step=divisions&d=2');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    });
    await act(async () => { pending.settle(response(6)); });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.renameDivision).toHaveBeenCalledTimes(1);
    expect(nameInput().value).toBe(kind === 'edit' ? '後輸入' : '先送出');
  });

  it('lets a valid draft flush before a rail switch without duplicate writes', async () => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValue(pending.promise);
    mount(board());
    await act(async () => {
      editField('name', '尚有焦點');
      selectDivision('全齡組');
      nameInput().blur();
    });
    expect(nameInput().value).toBe('尚有焦點');
    expect(mocks.renameDivision).toHaveBeenCalledTimes(1);
    await act(async () => { pending.settle(response(6)); });
    expect(nameInput().value).toBe('全齡組');
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/t/t1?step=divisions&d=2', { scroll: false });
  });

  it('settles A while B queues a write and restores A rejection on remount', async () => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValue(pending.promise);
    mocks.updateDivisionRulesDetails.mockResolvedValue(response(6));
    mount(board());
    await act(async () => { editField('name', '被拒絕').blur(); });
    act(() => { selectDivision('全齡組'); });
    expect(host!.textContent).not.toContain('被拒絕');
    await act(async () => { editField('cap', '16').blur(); });
    expect(mocks.updateDivisionRulesDetails).not.toHaveBeenCalled();
    act(() => { selectDivision('公開組'); });
    expect(nameInput().value).toBe('被拒絕');
    expect(nameInput().closest('[inert]')).not.toBeNull();
    await act(async () => { pending.settle({ error: '無法修改組別', savedAt: null }); });
    expect(nameInput().closest('[inert]')).toBeNull();
    expect(nameInput().value).toBe('被拒絕');
    expect(host!.textContent).toContain('無法修改組別');
    expect(mocks.renameDivision.mock.calls.map(([, data]) => [data.get('divisionId'), data.get('name')]))
      .toEqual([['div1', '被拒絕']]);
    expect(mocks.updateDivisionRulesDetails.mock.calls.map(([, data]) => [data.get('divisionId'), data.get('teamCap')]))
      .toEqual([['div2', '16']]);
    act(() => { click('捨棄修改'); });
    expect(nameInput().value).toBe('公開組');
    expect(mocks.renameDivision).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('waits for background A before leaving B (success=%s)', async (success) => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValue(pending.promise);
    mount(board());
    await act(async () => { editField('name', '來源組別的名稱').blur(); });
    act(() => { selectDivision('全齡組'); });
    mocks.push.mockClear();
    await act(async () => { expect(activate(next())).toBe(false); });
    expect(mocks.push).not.toHaveBeenCalled();
    await act(async () => {
      pending.settle(success ? response(6) : { error: '來源組別無法儲存', savedAt: null });
    });
    expect(mocks.push.mock.calls).toEqual(success ? [['/t/t1/d/div2/teams']] : []);
    if (!success) {
      expect(host!.textContent).toContain('組別修改尚未儲存');
      act(() => { selectDivision('公開組'); });
      expect(nameInput().value).toBe('來源組別的名稱');
      expect(host!.textContent).toContain('來源組別無法儲存');
    }
  });

  it('restores A’s latest submitted name when A→B→A happens before its follow-up', async () => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response(7));
    mount(board());
    await act(async () => { editField('name', '第一筆').blur(); });
    act(() => { editField('name', '第二筆').blur(); });
    act(() => { selectDivision('全齡組'); });
    act(() => { selectDivision('公開組'); });
    expect(nameInput().value).toBe('第二筆');
    expect(nameInput().closest('[inert]')).not.toBeNull();
    await act(async () => { pending.settle(response(6)); });
    expect(nameInput().value).toBe('第二筆');
    expect(mocks.renameDivision.mock.calls.map(([, data]) => [data.get('divisionId'), data.get('name')]))
      .toEqual([['div1', '第一筆'], ['div1', '第二筆']]);
    expect(rail().textContent).toContain('公開組');
  });

  it('isolates an unknown allocation outcome to the originating division across remounts', async () => {
    const pending = holdResponse();
    mocks.replaceDivisionResources.mockReturnValue(pending.promise);
    mount(board());
    await act(async () => { court(2).click(); });
    act(() => { selectDivision('全齡組'); });
    await act(async () => { pending.settle({ error: '連線中斷', savedAt: null, outcomeUnknown: true }); });
    expect(host!.textContent).not.toContain(UNKNOWN);
    act(() => { selectDivision('公開組'); });
    expect(host!.textContent).toContain(UNKNOWN);
    expect(court(2).getAttribute('aria-pressed')).toBe('false');
    expect(allocationCalls()).toEqual([allocation('div1', 5, ['c1'])]);
    act(() => { expect(activate(next())).toBe(false); });
    expect(findButton('重新整理')).toBeDefined();
    expect(findButton('捨棄修改')).toBeUndefined();
  });

  it('recovers a draft through the organizer layout across history with fresh consent', async () => {
    const scope = (child: ReturnType<typeof createElement>) => createElement(DivisionDraftScope, null, child);
    mount(scope(board(scheduled)));
    act(() => { court(2).click(); });
    act(confirmAllocation);
    expect(host!.querySelector('[role="dialog"]')).not.toBeNull();
    act(() => {
      window.history.replaceState(null, '', '/t/t1?step=resources');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    rerender(scope(createElement('p', null, '同場賽事的設定')));
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    window.history.replaceState(null, '', '/t/t1?step=divisions&d=1');
    rerender(scope(board(scheduled)));
    expect(host!.querySelector('[role="dialog"]')).toBeNull();
    expect(court(2).getAttribute('aria-pressed')).toBe('false');
    expect([...host!.querySelectorAll('[data-f6-division-row] button')].map((button) => button.textContent?.trim()))
      .toEqual(['捨棄修改', '確認並儲存']);
    expect(allocationCalls()).toEqual([]);
  });

  it('settles started work after leaving but cancels a queued follow-up and recovers its input', async () => {
    const pending = holdResponse();
    mocks.renameDivision.mockReturnValue(pending.promise);
    const scope = (child: ReturnType<typeof createElement>) => createElement(DivisionDraftScope, null, child);
    mount(scope(board()));
    await act(async () => { editField('name', '第一筆').blur(); });
    act(() => { editField('name', '尚未開始').blur(); });
    rerender(scope(createElement('p', null, '同場賽事的隊伍')));
    await act(async () => { pending.settle(response(6)); });
    rerender(scope(board({ revision: 6 })));
    expect(nameInput().value).toBe('尚未開始');
    expect(mocks.renameDivision.mock.calls.map(([, data]) => data.get('name'))).toEqual(['第一筆']);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it.each(['新增組別', '複製這個組別'] as const)('blocks %s when metadata cannot be saved', (button) => {
    mount(board());
    act(() => { editField('name', '全齡組'); click(button); });
    expect(nameInput().value).toBe('全齡組');
    expect(host!.textContent).toContain('已有同名的組別');
    expect(mocks.addDivision).not.toHaveBeenCalled();
    expect(mocks.copyDivision).not.toHaveBeenCalled();
  });

  it.each(['add', 'partial add', 'copy'] as const)('keeps a new source edit when %s completes', async (kind) => {
    const pending = holdResponse();
    const action = kind === 'copy' ? mocks.copyDivision : mocks.addDivision;
    action.mockReturnValue(pending.promise);
    mount(board());
    await act(async () => { click(kind === 'copy' ? '複製這個組別' : '新增組別'); });
    act(() => { editField('name', '仍在輸入'); });
    await act(async () => {
      pending.settle({ ...response(6), createdDivisionId: 'new',
        ...(kind === 'partial add' ? { error: '有部分資料尚未新增' } : {}) });
    });
    rerender(board({ revision: 6, divisions: [...BASE_PROPS.divisions,
      { ...BASE_PROPS.divisions[0], id: 'new', divisionOrder: 3, name: '新增的組別' }] }));
    expect(nameInput().value).toBe('仍在輸入');
    expect(host!.textContent).toContain('新增的組別');
    expect(mocks.push).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(1);
    expect(mocks.renameDivision).not.toHaveBeenCalled();
  });

  it('keeps the division on a failed delete', async () => {
    mocks.deleteDivision.mockResolvedValue({ error: '刪除被拒絕', savedAt: null });
    mount(board());
    act(() => { click('刪除這個組別'); });
    const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() => { setInputValue(dialog.querySelector('input[name="confirmationName"]')!, '公開組'); });
    await act(async () => { dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(); });
    expect(dialog.textContent).toContain('刪除被拒絕');
    expect(rail().getAttribute('aria-current')).toBe('true');
    expect(mocks.deleteDivision).toHaveBeenCalledTimes(1);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('discards the valid time draft with the input still focused and zero writes', async () => {
    mount(board());
    act(() => { click('指定時段'); });
    const start = clock();
    act(() => { start.focus(); setInputValue(start, '09:00'); });
    const discard = findButton('捨棄修改')!;
    expect(document.activeElement).toBe(start);
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => { discard.dispatchEvent(press); discard.click(); });
    expect(press.defaultPrevented).toBe(true);
    expect(clock()).toBeNull();
    expect(allocationCalls()).toEqual([]);
  });
});
