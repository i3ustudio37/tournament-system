// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawSnapshot, StageConfig } from '@/lib/engine';
import { defaultStageConfig } from './config';
import type { StagePlanItem } from './stage-plan';
import type { MatchRecord, StageRecord } from './types';
import { StagePlanEditor, type StagePlanEditorProps } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { draftOperationPresentation } from '@/app/(app)/t/[id]/stages/stage-editor-model';
import type { StageRedrawData, StageSetupDrawData } from '@/app/(app)/t/[id]/stages/StageRedrawDialog';
import { StageAdjustDialog } from '@/app/(app)/t/[id]/stages/StageAdjustDialog';
import { adjustStageDrawAtSetup, drawStageAtSetup, redrawStage } from '@/app/(app)/t/[id]/stages/actions';
import { stagePlanSessionKey } from '@/app/(app)/t/[id]/stages/stage-plan-session';
import { deriveStageDrawRowVerdict } from '@/app/(app)/t/[id]/stages/stage-editor-model';
import type {
  applyStagePlanFromDivision,
  CrossApplyPreview,
  previewStagePlanFromDivision,
  saveStagePlan,
  SaveStagePlanResult,
} from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(),
  editStage: vi.fn(),
  removeStage: vi.fn(),
  reorderStage: vi.fn(),
  changeStageStructure: vi.fn(),
  drawStageAtSetup: vi.fn(),
  redrawStage: vi.fn(),
  adjustStageDraw: vi.fn(),
  adjustStageDrawAtSetup: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T_ID = '00000000-0000-4000-8000-000000000001';
const D_TARGET = '00000000-0000-4000-8000-000000000002';
const D_OPEN = '00000000-0000-4000-8000-000000000003';
const D_EMPTY = '00000000-0000-4000-8000-000000000004';
const S1_ID = '10000000-0000-4000-8000-000000000001';
const S2_ID = '10000000-0000-4000-8000-000000000002';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function makeTwoStages(): { items: StagePlanItem[]; baseline: PlanBaseline } {
  const s1Config: StageConfig = {
    ...defaultStageConfig('group_double_elim'),
    groupCount: 8,
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, extraEnds: 1, bufferMinutes: 10 },
    advanceCount: 8,
    placementScope: 2,
    tieMode: 'playoff',
  };
  const s2Config: StageConfig = {
    ...defaultStageConfig('single_elim'),
    pointsToWin: 13,
    time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
    advanceCount: null,
    placementScope: 4,
    tieMode: 'playoff',
    pairingRule: 'crossover-v1',
    finalRankingRule: 'bands-v1',
  };
  const items: StagePlanItem[] = [
    { clientKey: S1_ID, existingStageId: S1_ID, name: '預賽', config: s1Config },
    { clientKey: S2_ID, existingStageId: S2_ID, name: '決賽', config: s2Config },
  ];
  const baseline: PlanBaseline = {
    revision: 3,
    stages: [
      { id: S1_ID, order: 1, name: '預賽', format: 'group_double_elim', config: s1Config },
      { id: S2_ID, order: 2, name: '決賽', format: 'single_elim', config: s2Config },
    ],
    matchCount: 6,
    currentDraws: [{ stageId: S1_ID, version: 1 }],
    rosterCount: 32,
  };
  return { items, baseline };
}

function makePreview(): CrossApplyPreview {
  const rrCfg: StageConfig = { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 8 };
  const seCfg: StageConfig = { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null };
  return {
    impact: { revision: 3, clearedMatchCount: 6, clearedDrawStageIds: [S1_ID] },
    replacedStages: [
      { name: '預賽', format: 'group_double_elim' },
      { name: '決賽', format: 'single_elim' },
    ],
    newStages: [
      { name: '分組循環預賽', format: 'round_robin', groupCount: 4, advanceCount: 8 },
      { name: '淘汰決賽', format: 'single_elim', groupCount: null, advanceCount: null },
    ],
    draft: {
      divisionId: D_TARGET,
      expectedRevision: 3,
      stages: [
        { clientKey: 'ca-1', existingStageId: null, name: '分組循環預賽', config: rrCfg },
        { clientKey: 'ca-2', existingStageId: null, name: '淘汰決賽', config: seCfg },
      ],
    },
  };
}

function renderEditor(props: Partial<StagePlanEditorProps> = {}) {
  const { items, baseline } = makeTwoStages();
  act(() => {
    root!.render(
      createElement(StagePlanEditor, {
        tournamentId: T_ID,
        divisionId: D_TARGET,
        divisionName: 'U13',
        rosterCount: 32,
        expectedRevision: baseline.revision,
        baseline,
        initialStages: items,
        locked: false,
        crossApplyDivisions: [
          { id: D_OPEN, name: '公開組', stageSummary: '預賽 → 決賽', hasStages: true },
          { id: D_EMPTY, name: '推廣組', stageSummary: '尚無階段', hasStages: false },
        ],
        ...props,
      }),
    );
  });
}

function mountEditor(props: Partial<StagePlanEditorProps> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  renderEditor(props);
  return container;
}

async function openDivisionMenu(host: HTMLElement) {
  const applyBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    b.textContent?.includes('套用賽制'),
  )!;
  act(() => { applyBtn.click(); });
  const crossMenuItem = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
    b.textContent?.includes('套用其他組別的賽制'),
  )!;
  act(() => { crossMenuItem.click(); });
}

function button(host: ParentNode, label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent === label)!;
}

function enterName(host: HTMLElement, value: string) {
  const input = host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function tick(ms = 600) {
  return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

describe('Autosave presentation for plan operations', () => {
  type State = Parameters<typeof draftOperationPresentation>[0];
  const debounce: State = {
    hasPlanOperation: true, hasDraftBlock: true, locked: false,
    dirty: true, conflict: false, otherOperation: false, planValid: true,
    debouncing: true, requestInFlight: false, status: 'dirty',
  };

  it.each([
    { phase: 'debounce', overrides: {}, showSaving: true },
    { phase: 'request', overrides: { status: 'saving', debouncing: false }, showSaving: true },
    { phase: 'new valid edits queued behind a request', overrides: { debouncing: false, requestInFlight: true }, showSaving: true },
    { phase: 'saved', overrides: { status: 'saved', debouncing: false, dirty: false, hasDraftBlock: false }, showSaving: false },
    { phase: 'conflict', overrides: { status: 'conflict', conflict: true }, showSaving: false },
    { phase: 'structural confirmation', overrides: { status: 'needs_confirmation', otherOperation: true }, showSaving: false },
    { phase: 'template confirmation', overrides: { otherOperation: true }, showSaving: false },
    { phase: 'invalid draft', overrides: { planValid: false }, showSaving: false },
    { phase: 'save error', overrides: { status: 'error' }, showSaving: false },
    { phase: 'drawing', overrides: { otherOperation: true, dirty: false }, showSaving: false },
    { phase: 'cross apply', overrides: { otherOperation: true }, showSaving: false },
    { phase: 'locked', overrides: { locked: true }, showSaving: false },
    { phase: 'paused draft', overrides: { debouncing: false }, showSaving: false },
    { phase: 'no draw or cross apply', overrides: { hasPlanOperation: false, planValid: false }, showSaving: false },
  ] satisfies { phase: string; overrides: Partial<State>; showSaving: boolean }[])(
    'matches the warning and discard conditions in $phase unless autosave replaces them',
    ({ overrides, showSaving }) => {
      const state: State = { ...debounce, ...overrides };
      const oldWarning = state.hasPlanOperation && !state.locked && state.hasDraftBlock;
      const oldDiscard = oldWarning && state.dirty && !state.conflict;
      expect(draftOperationPresentation(state)).toEqual({
        showSaving,
        showWarning: !showSaving && oldWarning,
        showDiscard: !showSaving && oldDiscard,
      });
    },
  );
});

function expectSavingStatus(host: HTMLElement) {
  const statuses = [...host.querySelectorAll('[role="status"]')]
    .filter((status) => status.textContent === '儲存中…');
  expect(statuses).toHaveLength(1);
  expect(statuses[0].closest('footer')).toBeNull();
  expect(button(host, '捨棄修改')).toBeUndefined();
  expect(host.textContent).not.toContain('尚未儲存');
  expect(host.textContent).not.toContain('請先儲存或捨棄修改。');
  expect(host.textContent).not.toContain('請等待目前的操作完成。');
}

function drawProps(mode: 'first' | 'setup' | 'scheduled', detailEntry = false): Partial<StagePlanEditorProps> {
  const { items, baseline } = makeTwoStages();
  const stage: StageRecord = {
    id: S1_ID, divisionId: D_TARGET, stageOrder: 1, name: '預賽', format: 'group_double_elim',
    status: 'draft', config: items[0].config,
  };
  const teams = [{ id: 't1', name: '隊伍 1', org: null, seed: null }, { id: 't2', name: '隊伍 2', org: null, seed: null }];
  const snapshot: DrawSnapshot = {
    version: 1, kind: 'group_double_elim', method: 'random', sameUnit: 'separate',
    groupCount: 8, inputTeamIds: teams.map(({ id }) => id), groups: [['t1'], ['t2']], bracketOrders: [['t1'], ['t2']],
  };
  const common = {
    stageId: S1_ID, stageOrder: 1, format: stage.format, entrantCount: 32, teams,
    affectedStages: [], affectedMatchCount: mode === 'scheduled' ? 6 : 0, blockedMatchCount: 0, audits: [],
  };
  const adjustmentTeams = [...teams, { id: 't3', name: '隊伍 3', org: null, seed: null },
    { id: 't4', name: '隊伍 4', org: null, seed: null }];
  const adjustmentGroups = [['t1', 't2'], ['t3', 't4']];
  const redrawData: StageRedrawData | StageSetupDrawData = mode === 'scheduled'
    ? { ...common, drawVersion: 1, snapshot }
    : mode === 'setup'
      ? { ...common, drawVersion: 1, snapshot, beforeSchedule: { drawState: 'current' } }
      : { ...common, drawVersion: null, snapshot: null, beforeSchedule: { drawState: 'none' } };
  return {
    initialSelectedStageId: S1_ID,
    baseline: { ...baseline, matchCount: common.affectedMatchCount, currentDraws: mode === 'first' ? [] : baseline.currentDraws },
    redrawData,
    ...(mode === 'setup' ? { adjustmentData: {
      stageId: S1_ID, stageOrder: 1, format: stage.format, drawVersion: 1,
      snapshot: { ...snapshot, groupCount: 2, inputTeamIds: adjustmentTeams.map(({ id }) => id),
        groups: adjustmentGroups, bracketOrders: adjustmentGroups },
      teams: adjustmentTeams, beforeSchedule: true,
    } } : {}),
    drawPanel: detailEntry ? undefined : { stages: [stage], teams, rows: [{ stage, entries: [], matches: [] }] },
  };
}

function unmountCurrent() {
  if (root) {
    act(() => {
      root!.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
}

afterEach(() => {
  vi.useRealTimers();
  unmountCurrent();
  window.sessionStorage.clear();
  vi.mocked(drawStageAtSetup).mockReset();
  vi.mocked(redrawStage).mockReset();
});

describe('S09 C cross-division apply, 494 cancel restore, and 3-state draw card', () => {
  it('switches 套用賽制 menu to division list, navigates back, and disables empty divisions', () => {
    const host = mountEditor();
    void openDivisionMenu(host);

    const items = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items.some((el) => el.textContent?.includes('套用其他組別的賽制'))).toBe(true);
    const openItem = items.find((el) => el.textContent?.includes('公開組'))!;
    const emptyItem = items.find((el) => el.textContent?.includes('推廣組'))!;
    expect(openItem.disabled).toBe(false);
    expect(openItem.textContent).toContain('預賽 → 決賽');
    expect(emptyItem.disabled).toBe(true);
    expect(emptyItem.textContent).toContain('尚無階段');

    const backBtn = items.find((el) => el.textContent?.includes('套用其他組別的賽制'))!;
    act(() => { backBtn.click(); });
    expect(host.textContent).toContain('更換範本');
  });

  it('P3a 07: blocks cross-division apply while an invalid draft is backed up', async () => {
    const previewCrossApplyAction = vi.fn();
    const host = mountEditor({ initialSelectedStageId: S1_ID, previewCrossApplyAction });
    const name = host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await openDivisionMenu(host);
    const source = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((button) => button.textContent?.includes('公開組'));
    await act(async () => { source?.click(); });
    expect(previewCrossApplyAction).not.toHaveBeenCalled();
    expect(host.textContent).toContain('請先儲存或捨棄修改。');
  });

  it.each(['first', 'setup', 'scheduled'] as const)('P3a 07: %s draw gates both editor entries during edits, writes and conflict', async (mode) => {
    vi.useFakeTimers();
    const pending = deferred<SaveStagePlanResult>();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockReturnValue(pending.promise);
    const props = { ...drawProps(mode, mode === 'scheduled'), autosaveAction };
    const host = mountEditor(props);
    const label = mode === 'first' ? '抽籤' : '重新抽籤';
    expect(button(host, label).disabled).toBe(false);
    if (mode !== 'first') act(() => { button(host, label).click(); });
    enterName(host, '資格賽');
    expect(button(host, label).disabled).toBe(true);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expectSavingStatus(host);

    enterName(host, '');
    await tick();
    expect(button(host, label).disabled).toBe(true);
    expect(autosaveAction).not.toHaveBeenCalled();

    enterName(host, '資格賽');
    await tick();
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    expect(button(host, label).disabled).toBe(true);
    expectSavingStatus(host);

    await act(async () => pending.resolve({ status: 'conflict', revision: 4 }));
    expect(button(host, label).disabled).toBe(true);
    expect(host.textContent).toContain('請先重新整理以取得最新賽制。');
    expect(window.sessionStorage.getItem(stagePlanSessionKey(T_ID, D_TARGET))).toContain('資格賽');
    enterName(host, '衝突後修改');
    await tick();
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    expect(button(host, label).disabled).toBe(true);
    expect(host.textContent).toContain('請先重新整理以取得最新賽制。');
    expect(drawStageAtSetup).not.toHaveBeenCalled();
    expect(redrawStage).not.toHaveBeenCalled();
  });

  it('P3a 07: numeric blur blocks an initial draw even before the button rerenders', async () => {
    vi.useFakeTimers();
    const host = mountEditor(drawProps('first'));
    const input = host.querySelector<HTMLInputElement>('[aria-label="分組數"]')!;
    const draw = button(host, '抽籤');
    act(() => { input.focus(); });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '4');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.blur();
      draw.click();
    });
    expect(drawStageAtSetup).not.toHaveBeenCalled();
    expect(draw.disabled).toBe(true);
    expect(window.sessionStorage.getItem(stagePlanSessionKey(T_ID, D_TARGET))).toContain('"groupCount":4');
  });

  it.each([false, true])('W4 blocks manual adjustment with an invalid draft from either draw entry (%s)', async (detailEntry) => {
    vi.mocked(adjustStageDrawAtSetup).mockResolvedValue({ error: '應攔截的操作', savedAt: null, matchCount: 0 });
    const host = mountEditor(drawProps('setup', detailEntry));
    const trigger = button(host, '手動調整');
    expect(trigger.disabled).toBe(false);
    act(() => trigger.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    act(() => dialog.querySelector<HTMLButtonElement>('button[aria-label^="隊伍 1；"]')!.click());
    act(() => dialog.querySelector<HTMLButtonElement>('button[aria-label^="隊伍 2；"]')!.click());
    act(() => button(dialog, '儲存調整…').click());
    const form = host.querySelector('form[id^="stage-adjust-"]')!;
    expect(form).not.toBeNull();
    enterName(host, '');
    expect(trigger.disabled).toBe(true);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(adjustStageDrawAtSetup).not.toHaveBeenCalled();
  });

  it('W4 checks the current guard again on manual adjustment submit', async () => {
    const data = drawProps('setup').adjustmentData!;
    const begin = vi.fn(() => false);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(createElement(StageAdjustDialog, {
      tournamentId: T_ID, divisionId: D_TARGET, stageName: '預賽', data, stages: [], published: false,
      guard: { canOpen: () => true, begin, finish: vi.fn() },
    })));
    const host = container;
    act(() => button(host, '手動調整').click());
    const dialog = host.querySelector('[role="dialog"]')!;
    act(() => dialog.querySelector<HTMLButtonElement>('button[aria-label^="隊伍 1；"]')!.click());
    act(() => dialog.querySelector<HTMLButtonElement>('button[aria-label^="隊伍 2；"]')!.click());
    act(() => button(dialog, '儲存調整…').click());
    await act(async () => button(host, '儲存調整').click());
    expect(begin).toHaveBeenCalledOnce();
    expect(adjustStageDrawAtSetup).not.toHaveBeenCalled();
  });

  it('P3a 07: draw failure releases the editor and draw success waits for its new baseline', async () => {
    vi.useFakeTimers();
    const pending = deferred<{ error: null; savedAt: number }>();
    vi.mocked(drawStageAtSetup)
      .mockResolvedValueOnce({ error: '無法抽籤', savedAt: null })
      .mockReturnValueOnce(pending.promise);
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockResolvedValue({ status: 'unchanged', revision: 4 });
    const props = { ...drawProps('first'), autosaveAction };
    const host = mountEditor(props);
    await act(async () => { button(host, '抽籤').click(); });
    expect(host.textContent).toContain('無法抽籤');
    expect(button(host, '抽籤').disabled).toBe(false);

    // A draft can be edited and discarded after a failed write.
    enterName(host, '');
    expect(button(host, '抽籤').disabled).toBe(true);
    act(() => { button(host, '捨棄修改').click(); });

    await act(async () => {
      const draw = button(host, '抽籤');
      draw.click();
      draw.click();
    });
    expect(drawStageAtSetup).toHaveBeenCalledTimes(2);
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.disabled).toBe(true);
    await act(async () => pending.resolve({ error: null, savedAt: 1 }));
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.disabled).toBe(true);

    const fresh = { ...props.baseline!, revision: 4, currentDraws: [{ stageId: S1_ID, version: 1 }] };
    renderEditor({ ...props, ...drawProps('setup'), baseline: fresh, expectedRevision: 4, autosaveAction });
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.disabled).toBe(false);
    enterName(host, '第一次抽籤後改名');
    await tick();
    expect(autosaveAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: fresh }));
  });

  it.each(['setup', 'scheduled'] as const)('P3a 07: %s redraw submits once after confirmation and accepts refreshed props first', async (mode) => {
    vi.useFakeTimers();
    const pending = deferred<{ error: null; savedAt: number }>();
    const redraw = vi.mocked(mode === 'setup' ? drawStageAtSetup : redrawStage);
    redraw.mockReturnValueOnce(pending.promise);
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockResolvedValue({ status: 'unchanged', revision: 4 });
    const props = { ...drawProps(mode, mode === 'scheduled'), autosaveAction };
    const host = mountEditor(props);
    act(() => { button(host, '重新抽籤').click(); });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    if (mode === 'scheduled') {
      const reason = dialog.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, '調整分組');
        reason.dispatchEvent(new Event('input', { bubbles: true }));
        dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
      });
    }
    const confirm = button(dialog, '重新抽籤');
    await act(async () => { confirm.click(); confirm.click(); });
    expect(redraw).toHaveBeenCalledTimes(1);

    const nextBaseline = { ...props.baseline!, revision: 4, currentDraws: [{ stageId: S1_ID, version: 2 }] };
    renderEditor({
      ...props, baseline: nextBaseline, redrawData: { ...props.redrawData!, drawVersion: 2 }, expectedRevision: 4,
    });
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.disabled).toBe(true);
    await act(async () => pending.resolve({ error: null, savedAt: 1 }));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    enterName(host, '重抽後改名');
    await tick();
    expect(autosaveAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: nextBaseline }));
  });

  it.each([true, false])('P3a 07: gates cross apply during draft and in-flight save (empty baseline: %s)', async (empty) => {
    vi.useFakeTimers();
    const pending = deferred<SaveStagePlanResult>();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockReturnValue(pending.promise);
    const previewCrossApplyAction = vi.fn();
    const applyCrossApplyAction = vi.fn();
    const { baseline } = makeTwoStages();
    const emptyBaseline = { ...baseline, stages: [], currentDraws: [], matchCount: 0 };
    const host = mountEditor({
      ...(empty ? { initialStages: [], baseline: emptyBaseline } : {}),
      initialSelectedStageId: S1_ID, autosaveAction, previewCrossApplyAction, applyCrossApplyAction,
    });
    if (empty) {
      act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="將「循環」加到流程最後"]')!.click(); });
    }
    enterName(host, '');
    void openDivisionMenu(host);
    expect(button(host, '套用其他組別的賽制').disabled).toBe(true);
    expect(host.textContent).toContain('請先儲存或捨棄修改。');

    enterName(host, '資格賽');
    expectSavingStatus(host);
    expect(button(host, '套用賽制').disabled).toBe(true);
    expect(autosaveAction).not.toHaveBeenCalled();
    await tick();
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    expect(button(host, '套用賽制').disabled).toBe(true);
    expectSavingStatus(host);
    await act(async () => pending.resolve({ status: 'conflict', revision: 4 }));
    expect(button(host, '套用其他組別的賽制').disabled).toBe(true);
    expect(previewCrossApplyAction).not.toHaveBeenCalled();
    expect(applyCrossApplyAction).not.toHaveBeenCalled();
  });

  it('reenables cross apply and redraw when autosave finishes', async () => {
    vi.useFakeTimers();
    const pending = deferred<SaveStagePlanResult>();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockReturnValue(pending.promise);
    const props = drawProps('setup');
    const host = mountEditor({ ...props, autosaveAction });
    enterName(host, '資格賽');
    expectSavingStatus(host);
    expect(button(host, '套用賽制').disabled).toBe(true);
    expect(button(host, '重新抽籤').disabled).toBe(true);
    await tick();
    expectSavingStatus(host);
    expect(button(host, '套用賽制').disabled).toBe(true);
    expect(button(host, '重新抽籤').disabled).toBe(true);
    const oldBaseline = props.baseline!;
    const baseline = {
      ...oldBaseline, revision: 4,
      stages: oldBaseline.stages.map((stage) => stage.id === S1_ID ? { ...stage, name: '資格賽' } : stage),
    };
    await act(async () => pending.resolve({ status: 'saved', baseline, clearedMatchCount: 0, clearedDrawStageIds: [] }));
    expect(host.textContent).toContain('已自動儲存');
    expect(host.textContent).not.toContain('儲存中…');
    expect(button(host, '套用賽制').disabled).toBe(false);
    expect(button(host, '重新抽籤').disabled).toBe(false);
    await openDivisionMenu(host);
    expect(button(host, '套用其他組別的賽制').disabled).toBe(false);
  });

  it('P3a 07: cross apply requires a new preview after edits and acquires the write only once', async () => {
    const preview = makePreview();
    const firstPreview = deferred<Awaited<ReturnType<typeof previewStagePlanFromDivision>>>();
    const previewCrossApplyAction = vi.fn<typeof previewStagePlanFromDivision>()
      .mockReturnValueOnce(firstPreview.promise)
      .mockResolvedValue({ status: 'preview', preview });
    const pendingWrite = deferred<Awaited<ReturnType<typeof applyStagePlanFromDivision>>>();
    const applyCrossApplyAction = vi.fn<typeof applyStagePlanFromDivision>()
      .mockReturnValueOnce(pendingWrite.promise)
      .mockResolvedValueOnce({ status: 'unchanged', revision: 4 });
    const host = mountEditor({ initialSelectedStageId: S1_ID, previewCrossApplyAction, applyCrossApplyAction });
    async function startPreview() {
      await openDivisionMenu(host);
      const source = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.includes('公開組'))!;
      await act(async () => { source.click(); });
    }
    await startPreview();
    enterName(host, '');
    await act(async () => firstPreview.resolve({ status: 'preview', preview }));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(applyCrossApplyAction).not.toHaveBeenCalled();
    act(() => { button(host, '捨棄修改').click(); });

    await startPreview();
    const oldConfirm = button(host.querySelector('[role="dialog"]')!, '套用');
    enterName(host, '');
    await act(async () => oldConfirm.click());
    expect(applyCrossApplyAction).not.toHaveBeenCalled();
    act(() => { button(host, '捨棄修改').click(); });

    await startPreview();
    const confirm = button(host.querySelector('[role="dialog"]')!, '套用');
    await act(async () => { confirm.click(); confirm.click(); });
    expect(applyCrossApplyAction).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.disabled).toBe(true);
    await act(async () => pendingWrite.resolve({ status: 'error', code: 'unavailable' }));
    expect(host.textContent).toContain('無法套用其他組別的賽制，請稍後再試。');
    expect(button(host.querySelector('[role="dialog"]')!, '套用').disabled).toBe(false);
    await act(async () => { button(host.querySelector('[role="dialog"]')!, '套用').click(); });
    expect(applyCrossApplyAction).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each([
    [6, [S1_ID], true], [6, [], true], [0, [S1_ID], true], [0, [], false],
  ] as const)('P3a D8: uses the danger variant for %i matches and draws %j', async (clearedMatchCount, draws, danger) => {
    const preview = makePreview();
    preview.impact = { ...preview.impact, clearedMatchCount, clearedDrawStageIds: [...draws] };
    const previewCrossApplyAction = vi.fn<typeof previewStagePlanFromDivision>().mockResolvedValue({ status: 'preview', preview });
    const host = mountEditor({ previewCrossApplyAction });
    await openDivisionMenu(host);
    const source = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes('公開組'))!;
    await act(async () => { source.click(); });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(button(dialog, '套用').style.background === 'transparent').toBe(danger);
    expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('P3a V9: downstream placeholders only count once a team or qualifier is assigned', () => {
    const { items } = makeTwoStages();
    const first: StageRecord = {
      id: S1_ID, divisionId: D_TARGET, stageOrder: 1, name: '預賽', format: 'group_double_elim',
      status: 'active', config: items[0].config,
    };
    const final: StageRecord = {
      id: S2_ID, divisionId: D_TARGET, stageOrder: 2, name: '決賽', format: 'single_elim',
      status: 'active', config: { ...items[1].config, pairingRule: 'draw-v1' },
    };
    const match: MatchRecord = {
      id: 'match', stageId: S2_ID, matchKey: 'final-placeholder', roundNo: 1, groupNo: 1,
      teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: 1, courtNo: null,
      scheduledAt: null, exactTime: false, conditional: false, status: 'pending',
    };
    const stages = [first, final];
    const teams = [{ id: 't1', name: '晉級隊伍', org: null, seed: null }];
    const firstRow = { stage: first, entries: [], matches: [], drawState: 'stale' as const };
    const finalRow = { stage: final, entries: [], matches: [match] };
    const host = mountEditor({ drawPanel: { stages, teams, rows: [firstRow, finalRow] } });
    const drawStatus = () => host.querySelector(`[data-draw-stage="${S2_ID}"]`)?.getAttribute('data-draw-status');
    expect(drawStatus()).toBe('undrawn');
    expect(host.textContent).toContain('尚未抽籤：將依預賽晉級隊伍隨機抽籤');
    expect(host.querySelector(`[data-draw-stage="${S1_ID}"]`)?.getAttribute('data-draw-status')).toBe('undrawn');
    renderEditor({ drawPanel: { stages, teams, rows: [firstRow, { ...finalRow, matches: [{ ...match, teamAId: 't1' }] }] } });
    expect(drawStatus()).toBe('drawn');
    renderEditor({ drawPanel: {
      stages, teams, rows: [firstRow, {
        ...finalRow, entries: [{ stageId: S2_ID, teamId: 't1', groupNo: null, seedInStage: 1 }],
      }],
    } });
    expect(drawStatus()).toBe('drawn');
  });

  it('applies directly when target division has no stages and shows saved status', async () => {
    const previewFn = vi.fn();
    const preview = makePreview();
    const newBaseline: PlanBaseline = {
      revision: 4,
      stages: [
        { id: '30000000-0000-4000-8000-000000000001', order: 1, name: '分組循環預賽', format: 'round_robin', config: preview.draft.stages[0].config },
        { id: '30000000-0000-4000-8000-000000000002', order: 2, name: '淘汰決賽', format: 'single_elim', config: preview.draft.stages[1].config },
      ],
      matchCount: 0,
      currentDraws: [],
      rosterCount: 32,
    };
    const applyFn = vi.fn<typeof applyStagePlanFromDivision>().mockResolvedValueOnce({
      status: 'saved',
      baseline: newBaseline,
      clearedMatchCount: 0,
      clearedDrawStageIds: [],
    });

    const emptyBaseline: PlanBaseline = { revision: 3, stages: [], matchCount: 0, currentDraws: [], rosterCount: 32 };
    const host = mountEditor({
      baseline: emptyBaseline,
      initialStages: [],
      previewCrossApplyAction: previewFn,
      applyCrossApplyAction: applyFn,
    });

    await openDivisionMenu(host);
    const openItem = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
      b.textContent?.includes('公開組'),
    )!;
    await act(async () => { openItem.click(); });

    expect(previewFn).not.toHaveBeenCalled();
    expect(applyFn).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('分組循環預賽');
    expect(host.textContent).toContain('淘汰決賽');
    expect(host.textContent).toContain('已自動儲存');
  });

  it('previews non-empty target, opens 494 sheet, handles cancel and confirm saved', async () => {
    const preview = makePreview();
    const previewFn = vi.fn<typeof previewStagePlanFromDivision>().mockResolvedValue({
      status: 'preview',
      preview,
    });
    const newBaseline: PlanBaseline = {
      revision: 4,
      stages: [
        { id: '30000000-0000-4000-8000-000000000001', order: 1, name: '分組循環預賽', format: 'round_robin', config: preview.draft.stages[0].config },
        { id: '30000000-0000-4000-8000-000000000002', order: 2, name: '淘汰決賽', format: 'single_elim', config: preview.draft.stages[1].config },
      ],
      matchCount: 0,
      currentDraws: [],
      rosterCount: 32,
    };
    const applyFn = vi.fn<typeof applyStagePlanFromDivision>().mockResolvedValueOnce({
      status: 'saved',
      baseline: newBaseline,
      clearedMatchCount: 6,
      clearedDrawStageIds: [S1_ID],
    });

    const host = mountEditor({
      previewCrossApplyAction: previewFn,
      applyCrossApplyAction: applyFn,
    });

    await openDivisionMenu(host);
    const openItem = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
      b.textContent?.includes('公開組'),
    )!;
    await act(async () => { openItem.click(); });

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('把公開組的賽制套用到U13');
    expect(dialog.textContent).toContain('2 個U13現在的階段會被取代');
    expect(dialog.textContent).toContain('分組循環預賽');
    expect(dialog.textContent).toContain('會清除U13目前的 6 場賽程');
    expect(dialog.textContent).toContain('分組數、晉級數會依U13的 32 隊重新計算。');

    // Cancel closes without calling apply
    const cancelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '取消')!;
    act(() => { cancelBtn.click(); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(applyFn).not.toHaveBeenCalled();

    // Open again and confirm
    await openDivisionMenu(host);
    const openItem2 = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
      b.textContent?.includes('公開組'),
    )!;
    await act(async () => { openItem2.click(); });
    const dialog2 = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const confirmBtn = [...dialog2.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '套用')!;
    await act(async () => { confirmBtn.click(); });

    expect(applyFn).toHaveBeenCalledWith(expect.objectContaining({
      sourceDivisionId: D_OPEN,
      confirm: preview.impact,
    }));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain('分組循環預賽');
    expect(host.textContent).toContain('已自動儲存');
  });

  it('handles conflict, needs_confirmation, invalid, locked, and error states for cross-apply', async () => {
    const preview1 = makePreview();
    preview1.impact = { ...preview1.impact, clearedMatchCount: 0, clearedDrawStageIds: [] };
    const preview2: CrossApplyPreview = {
      ...preview1,
      impact: { revision: 4, clearedMatchCount: 9, clearedDrawStageIds: [S1_ID] },
    };

    const previewFn = vi.fn<typeof previewStagePlanFromDivision>()
      .mockResolvedValueOnce({ status: 'preview', preview: preview1 })
      .mockResolvedValueOnce({ status: 'preview', preview: preview2 })
      .mockResolvedValueOnce({ status: 'conflict', revision: 8 })
      .mockResolvedValueOnce({ status: 'error', code: 'not_found' })
      .mockResolvedValueOnce({ status: 'locked', reason: 'event_started' });

    const applyFn = vi.fn<typeof applyStagePlanFromDivision>()
      .mockResolvedValueOnce({ status: 'invalid', issueCount: 2 })
      .mockResolvedValueOnce({ status: 'needs_confirmation', impact: preview2.impact });

    let host = mountEditor({
      previewCrossApplyAction: previewFn,
      applyCrossApplyAction: applyFn,
    });

    // 1. invalid keeps dialog open with issue count
    await openDivisionMenu(host);
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('公開組'))!.click();
    });
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === '套用')!.click();
    });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('2 項設定');

    // 2. needs_confirmation re-opens/updates with fresh impact
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === '套用')!.click();
    });
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('9 場賽程');
    expect(button(host.querySelector('[role="dialog"]')!, '套用').style.background).toBe('transparent');
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('目標組別內容已有變動');
    act(() => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === '取消')!.click();
    });

    // 3. conflict shows reload prompt
    await openDivisionMenu(host);
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('公開組'))!.click();
    });
    expect(host.textContent).toContain('重新整理');

    // 4. After reloading, error/not_found shows an error callout.
    unmountCurrent();
    host = mountEditor({ previewCrossApplyAction: previewFn, applyCrossApplyAction: applyFn });
    await openDivisionMenu(host);
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('公開組'))!.click();
    });
    expect(host.textContent).toContain('無法套用：找不到來源或目標組別');

    // 5. locked shows locked state
    await openDivisionMenu(host);
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('公開組'))!.click();
    });
    expect(host.textContent).toContain('已有比賽開始或紀錄比分');
  });

  it('restores displayed fields to saved baseline without writing to DB when 494 change-format dialog is cancelled', async () => {
    vi.useFakeTimers();
    const { items, baseline } = makeTwoStages();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockResolvedValueOnce({
      status: 'needs_confirmation',
      impact: { revision: baseline.revision, clearedMatchCount: 6, clearedDrawStageIds: [S1_ID] },
    });

    const host = mountEditor({
      baseline,
      initialStages: items,
      initialSelectedStageId: S1_ID,
      autosaveAction,
    });

    // Change 每組晉級 from 1 (8 teams) to 2 (16 teams)
    const adv2Btn = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="每組晉級"] button')].find((b) => b.textContent === '2')!;
    act(() => { adv2Btn.click(); });
    expect(host.textContent).toContain('單敗淘汰 · 16 強');

    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(autosaveAction).toHaveBeenCalledTimes(1);

    // Click 取消 -> restores to 8 強 / 每組晉級 1 without extra DB save!
    const cancelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '取消')!;
    act(() => { cancelBtn.click(); });

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain('單敗淘汰 · 8 強');
    const adv1BtnAfter = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="每組晉級"] button')].find((b) => b.textContent === '1')!;
    expect(adv1BtnAfter.getAttribute('aria-pressed')).toBe('true');

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(autosaveAction).toHaveBeenCalledTimes(1);
  });

  it('derives all 3 draw states and shows/hides roster unconfirmed warning by S07 state', () => {
    const s1Cfg: StageConfig = { ...defaultStageConfig('group_double_elim'), groupCount: 7, advanceCount: 14, placementScope: 2 };
    const s2Crossover: StageConfig = { ...defaultStageConfig('single_elim'), placementScope: 8, pairingRule: 'crossover-v1', advanceCount: null };
    const s2Draw: StageConfig = { ...defaultStageConfig('single_elim'), placementScope: 8, pairingRule: 'draw-v1', advanceCount: null };
    const legacyRr: StageConfig = { ...defaultStageConfig('round_robin'), groupCount: 1, advanceCount: null };
    delete legacyRr.groupMethod;
    delete legacyRr.sameUnit;

    const s1: StageRecord = { id: S1_ID, divisionId: D_TARGET, stageOrder: 1, name: '預賽', format: 'group_double_elim', status: 'active', config: s1Cfg };
    const s2Cross: StageRecord = { id: S2_ID, divisionId: D_TARGET, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'active', config: s2Crossover };
    const s2Rand: StageRecord = { id: S2_ID, divisionId: D_TARGET, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'active', config: s2Draw };
    const sLegacy: StageRecord = { id: S1_ID, divisionId: D_TARGET, stageOrder: 1, name: '循環', format: 'round_robin', status: 'active', config: legacyRr };

    expect(deriveStageDrawRowVerdict({
      stage: s1, stageIndex: 0, teamCount: 28, hasDraw: true, hasEntries: false, hasMatches: false, beforeScheduleSetupDrawState: 'current',
    }).status).toBe('drawn');
    expect(deriveStageDrawRowVerdict({
      stage: s1, stageIndex: 0, teamCount: 28, hasDraw: false, hasEntries: false, hasMatches: false, beforeScheduleSetupDrawState: 'none',
    }).status).toBe('undrawn');
    expect(deriveStageDrawRowVerdict({
      stage: s1, stageIndex: 0, teamCount: 28, hasDraw: false, hasEntries: false, hasMatches: false, beforeScheduleSetupDrawState: 'stale',
    })).toMatchObject({ status: 'undrawn', stale: true });
    expect(deriveStageDrawRowVerdict({
      stage: s2Cross, stageIndex: 1, prevStage: s1, hasDraw: false, hasEntries: false, hasMatches: false,
    }).status).toBe('not_needed');
    expect(deriveStageDrawRowVerdict({
      stage: s2Rand, stageIndex: 1, prevStage: s1, hasDraw: false, hasEntries: false, hasMatches: false,
    }).status).toBe('undrawn');
    expect(deriveStageDrawRowVerdict({
      stage: sLegacy, stageIndex: 0, hasDraw: false, hasEntries: false, hasMatches: false,
    }).status).toBe('not_needed');

    const drawSnap: DrawSnapshot = {
      version: 1,
      kind: 'group_double_elim',
      method: 'random',
      sameUnit: 'separate',
      groupCount: 7,
      inputTeamIds: ['t1', 't2'],
      groups: [['t1'], ['t2']],
      bracketOrders: [['t1'], ['t2']],
    };
    const hostDrawnUnconfirmed = mountEditor({
      rosterConfirmed: false,
      drawPanel: {
        stages: [s1, s2Cross],
        teams: [{ id: 't1', name: '全齡01', org: null, seed: 1 }, { id: 't2', name: '全齡02', org: null, seed: 2 }],
        rows: [
          { stage: s1, entries: [], matches: [], draw: drawSnap, drawState: 'current' },
          { stage: s2Cross, entries: [], matches: [] },
        ],
      },
    });
    expect(hostDrawnUnconfirmed.textContent).toContain('已抽籤');
    expect(hostDrawnUnconfirmed.textContent).toContain('不用抽籤：依預賽名次固定交叉配對');
    expect(hostDrawnUnconfirmed.textContent).toContain('U13名單尚未確認。之後增減隊伍需重新抽籤。');
    expect(hostDrawnUnconfirmed.textContent).not.toContain('可以先抽籤');
    expect(hostDrawnUnconfirmed.querySelector(`a[href="/t/${T_ID}/d/${D_TARGET}/teams"]`)?.textContent).toContain('去確認名單');

    unmountCurrent();

    const hostUndrawnUnconfirmed = mountEditor({
      rosterConfirmed: false,
      drawPanel: {
        stages: [s1, s2Cross],
        teams: [{ id: 't1', name: '全齡01', org: null, seed: 1 }, { id: 't2', name: '全齡02', org: null, seed: 2 }],
        rows: [
          { stage: s1, entries: [], matches: [], drawState: 'none' },
          { stage: s2Cross, entries: [], matches: [] },
        ],
      },
    });
    expect(hostUndrawnUnconfirmed.textContent).toContain('U13名單尚未確認。可以先抽籤，之後增減隊伍要重新抽。');
    expect(hostUndrawnUnconfirmed.querySelector(`a[href="/t/${T_ID}/d/${D_TARGET}/teams"]`)?.textContent).toContain('去確認名單');

    unmountCurrent();

    const hostConfirmed = mountEditor({
      rosterConfirmed: true,
      drawPanel: {
        stages: [s1, s2Cross],
        teams: [{ id: 't1', name: '全齡01', org: null, seed: 1 }, { id: 't2', name: '全齡02', org: null, seed: 2 }],
        rows: [
          { stage: s1, entries: [], matches: [], draw: drawSnap, drawState: 'current' },
          { stage: s2Cross, entries: [], matches: [] },
        ],
      },
    });
    expect(hostConfirmed.textContent).not.toContain('名單尚未確認');
    expect(hostConfirmed.querySelector(`a[href="/t/${T_ID}/d/${D_TARGET}/teams"]`)).toBeNull();
  });

  it('keeps the back item outside the scrollable division list when more than 8 divisions exist', () => {
    const manyDivs = Array.from({ length: 11 }, (_, idx) => ({
      id: `30000000-0000-4000-8000-0000000001${String(idx + 1).padStart(2, '0')}`,
      name: `組別 ${idx + 1}`,
      stageSummary: '預賽 → 決賽',
      hasStages: idx < 10,
    }));
    const host = mountEditor({
      crossApplyDivisions: manyDivs,
      initialApplyMenuOpen: true,
      initialApplyMenuView: 'divisions',
    });
    const listBox = host.querySelector<HTMLElement>('[data-cross-apply-list="true"]')!;
    expect(listBox).not.toBeNull();
    expect(listBox.querySelectorAll('[role="menuitem"]')).toHaveLength(11);
    const backBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
      b.textContent?.includes('套用其他組別的賽制'),
    )!;
    expect(listBox.contains(backBtn)).toBe(false);
  });

  it('shows 手動調整 on the stages draw card both before and after schedule generation', () => {
    const s1Cfg: StageConfig = { ...defaultStageConfig('group_double_elim'), groupCount: 2, advanceCount: 4, placementScope: 2 };
    const s1: StageRecord = { id: S1_ID, divisionId: D_TARGET, stageOrder: 1, name: '預賽', format: 'group_double_elim', status: 'active', config: s1Cfg };
    const teams = [
      { id: 't1', name: '甲隊', org: null, seed: 1 },
      { id: 't2', name: '乙隊', org: null, seed: 2 },
      { id: 't3', name: '丙隊', org: null, seed: 3 },
      { id: 't4', name: '丁隊', org: null, seed: 4 },
    ];
    const drawSnap: DrawSnapshot = {
      version: 1,
      kind: 'group_double_elim',
      method: 'random',
      sameUnit: 'separate',
      groupCount: 2,
      inputTeamIds: teams.map((t) => t.id),
      groups: [['t1', 't2'], ['t3', 't4']],
      bracketOrders: [['t1', 't2'], ['t3', 't4']],
    };
    const baseAdjust = {
      stageId: S1_ID,
      stageOrder: 1,
      drawVersion: 1,
      format: 'group_double_elim' as const,
      snapshot: drawSnap,
      teams: teams.map(({ id, name, org }) => ({ id, name, org })),
    };

    const hostAfterSchedule = mountEditor({
      hasScheduledMatches: true,
      adjustmentData: baseAdjust,
      drawPanel: {
        stages: [s1],
        teams,
        rows: [{ stage: s1, entries: [], matches: [], draw: drawSnap }],
      },
    });
    const afterBtn = [...hostAfterSchedule.querySelectorAll<HTMLButtonElement>('#stage-plan-detail button')].find(
      (b) => b.textContent === '手動調整',
    );
    expect(afterBtn).toBeDefined();
    expect(hostAfterSchedule.textContent).not.toContain('調整分組與對戰');

    unmountCurrent();

    const hostBeforeSchedule = mountEditor({
      hasScheduledMatches: false,
      adjustmentData: { ...baseAdjust, beforeSchedule: true },
      drawPanel: {
        stages: [s1],
        teams,
        rows: [{ stage: s1, entries: [], matches: [], draw: drawSnap, drawState: 'current' }],
      },
    });
    const beforeBtn = [...hostBeforeSchedule.querySelectorAll<HTMLButtonElement>('#stage-plan-detail button')].find(
      (b) => b.textContent === '手動調整',
    );
    expect(beforeBtn).toBeDefined();
  });
});
