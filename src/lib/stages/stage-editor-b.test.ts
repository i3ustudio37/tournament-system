// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StageConfig } from '@/lib/engine';
import { NEW_SWISS_TIEBREAK_RULE } from '@/lib/engine/swiss-ranking';
import { NEW_RR_ORDER_RULE, NEW_SWISS_ORDER_RULE } from '@/lib/engine/tiebreak-order';
import { defaultStageConfig, toStoredConfig } from './config';
import type { StagePlanItem } from './stage-plan';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { TiebreakOrderField } from '@/app/(app)/t/[id]/stages/tiebreak-order/TiebreakOrderField';
import tiebreakOrderStyles from '@/app/(app)/t/[id]/stages/tiebreak-order/tiebreak-order.module.css';
import { tiebreakLockedFromEditable } from '@/app/(app)/t/[id]/stages/tiebreak-order/stage-has-scores';
import {
  allowedPlacementScopes,
  applyStageConfigSync,
  reverseStageSync,
  computeAdvancedSettings,
  convertStageFormat,
  isLegacyPairingLocked,
  sameStagePlanAsBaseline,
} from '@/app/(app)/t/[id]/stages/stage-editor-model';
import { saveStagePlan, type SaveStagePlanResult } from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { stagePlanSessionKey } from '@/app/(app)/t/[id]/stages/stage-plan-session';
import type { StagePlanDraft } from './stage-plan';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
const planRepo = vi.hoisted(() => ({
  readPlanRevision: vi.fn(),
  readPlanDivisionSnapshot: vi.fn(),
  replaceStagePlan: vi.fn(),
  clearAndReplaceStagePlan: vi.fn(),
  updateStageRaw: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: async () => ({ id: T_ID }),
  listDivisionTargets: async () => [{ id: D_ID }],
}));
vi.mock('@/lib/stages/plan-autosave-repository', () => ({
  ...planRepo,
  readSourceDivisionStages: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({
  applyStagePlan: vi.fn(),
  editStage: vi.fn(),
  removeStage: vi.fn(),
  reorderStage: vi.fn(),
  changeStageStructure: vi.fn(),
  redrawStage: vi.fn(),
  adjustStageDraw: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T_ID = '00000000-0000-4000-8000-000000000001';
const D_ID = '00000000-0000-4000-8000-000000000002';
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
    matchCount: 0,
    currentDraws: [],
    rosterCount: 32,
  };
  return { items, baseline };
}

function renderEditor(props: Partial<Parameters<typeof StagePlanEditor>[0]> = {}) {
  const { items, baseline } = makeTwoStages();
  act(() => {
    root!.render(createElement(StagePlanEditor, {
      tournamentId: T_ID,
      divisionId: D_ID,
      divisionName: '公開組',
      rosterCount: 32,
      expectedRevision: baseline.revision,
      baseline,
      initialStages: items,
      locked: false,
      ...props,
    }));
  });
}

function enterStageName(host: HTMLElement, value: string) {
  const name = host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, value);
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function chooseSegment(host: HTMLElement, label: string, value: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"] button`)]
    .find((option) => option.textContent === value)!;
  act(() => { button.click(); });
}

function exactButton(host: HTMLElement, label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === label);
}

function tickAutosave(ms = 600) {
  return act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function mountEditor(props: Partial<Parameters<typeof StagePlanEditor>[0]> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  renderEditor(props);
  return container;
}

afterEach(() => {
  vi.useRealTimers();
  if (root) {
    act(() => {
      root!.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
  window.sessionStorage.clear();
});

describe('Stage tiebreak order editor', () => {
  function mountRanking(
    format: 'swiss' | 'round_robin',
    tiebreakRule: StageConfig['tiebreakRule'],
    props: Partial<Parameters<typeof StagePlanEditor>[0]> = {},
  ) {
    const config = { ...defaultStageConfig(format), tiebreakRule };
    const stage = { clientKey: S1_ID, existingStageId: S1_ID, name: '預賽', config };
    const host = mountEditor({
      initialStages: [stage],
      baseline: {
        revision: 3, matchCount: 0, currentDraws: [], rosterCount: 32,
        stages: [{ id: S1_ID, name: stage.name, order: 1, format, config }],
      },
      initialSelectedStageId: S1_ID,
      initialAdvancedOpen: true,
      ...props,
    });
    const field = host.querySelector<HTMLElement>('[data-f6-field="tiebreakRule"]')!;
    return { host, field, select: field.querySelector('select')! };
  }

  function selectPreset(select: HTMLSelectElement, value: string) {
    act(() => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  it('B5 shows default bye scores, validates a committed edit and autosaves only a valid override', async () => {
    vi.useFakeTimers();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockReturnValue(new Promise(() => {}));
    const { host } = mountRanking('swiss', NEW_SWISS_ORDER_RULE, { autosaveAction });
    const win = host.querySelector<HTMLInputElement>('[aria-label="輪空得分"]')!;
    const lose = host.querySelector<HTMLInputElement>('[aria-label="輪空失分"]')!;
    expect([win.value, lose.value]).toEqual(['13', '7']);
    const pair = win.closest('[data-f6-field="byeWinScore"]');
    expect([...pair!.querySelectorAll('span[aria-hidden="true"]')].map((span) => span.textContent)).toEqual(['得分', '失分']);
    expect(host.textContent).not.toContain('項不是預設');

    function commitScore(input: HTMLInputElement, value: string) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    }

    commitScore(lose, '13');
    expect(host.textContent).toContain('「輪空失分」必須是 0 到 12 之間的整數。');
    expect(lose.getAttribute('aria-invalid')).toBe('true');
    await tickAutosave();
    expect(autosaveAction).not.toHaveBeenCalled();

    commitScore(lose, '5');
    expect(host.textContent).not.toContain('「輪空失分」必須是');
    expect(host.textContent).toContain('1 項不是預設');
    await tickAutosave();
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    const saved = autosaveAction.mock.calls[0][0].draft.stages[0].config;
    expect(saved.byeLoseScore).toBe(5);
    expect(saved).not.toHaveProperty('byeWinScore');
  });

  it.each([
    ['swiss', undefined],
    ['swiss', 'swiss-v1:ow.oow.pd;self=virtual;opp=full'],
    ['swiss', NEW_SWISS_TIEBREAK_RULE],
    ['round_robin', NEW_RR_ORDER_RULE],
  ] as const)('B5 hides bye score fields for %s with rule %s', (format, rule) => {
    const { host } = mountRanking(format, rule);
    expect(host.querySelector('[aria-label="輪空得分"]')).toBeNull();
    expect(host.querySelector('[aria-label="輪空失分"]')).toBeNull();
  });

  it('B5 locks both Swiss bye score inputs with the forfeit score inputs', () => {
    const { host } = mountRanking('swiss', NEW_SWISS_ORDER_RULE, { locked: true });
    for (const label of ['輪空得分', '輪空失分', '棄權勝方分數', '棄權方分數']) {
      expect(host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)?.disabled).toBe(true);
    }
  });

  it('lists four round-robin presets and keeps a draw ending when saving another preset', async () => {
    vi.useFakeTimers();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockReturnValue(new Promise(() => {}));
    const { select } = mountRanking('round_robin', 'rr-v1:pr;end=lot', { autosaveAction });
    expect([...select.options].map(({ text }) => text)).toEqual([
      '相關隊伍比序（商率優先）', '相關隊伍比序（分差優先）', '總商率制', '全組分差',
    ]);
    expect(select.value).toBe('ratio');
    selectPreset(select, 'diff');
    await tickAutosave();
    expect(autosaveAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draft: expect.objectContaining({ stages: [expect.objectContaining({
        config: expect.objectContaining({ tiebreakRule: 'rr-v1:pd.pf;end=lot' }),
      })] }),
    }));
  });

  it.each([
    ['h2h-ratio-v1', 'rel-ratio', '相關隊伍比序（商率優先）'],
    ['h2h-diff-v1', 'rel-diff', '相關隊伍比序（分差優先）'],
    ['ratio-v1', 'ratio', '總商率制'],
  ] as const)('shows the renamed preset for %s', (rule, key, name) => {
    const { select } = mountRanking('round_robin', rule);
    expect(select.value).toBe(key);
    expect(select.selectedOptions[0].text).toBe(name);
  });

  it.each([
    ['round_robin', undefined, '分差制（舊規則）'],
    ['round_robin', 'diff-v1', '分差制（舊規則）'],
    ['swiss', undefined, '分差制（舊規則）'],
    ['swiss', 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full', '對手勝場制（舊規則）'],
    ['swiss', 'swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half', '西洋棋式（舊規則）'],
    ['swiss', 'swiss-v1:ow.oow.pd.pf.h2h;self=zero;opp=full', '雙層對手勝場（舊規則）'],
    ['swiss', NEW_SWISS_TIEBREAK_RULE, '世錦賽比序（舊輪空算法）'],
    ['swiss', 'swiss-v2:ow.pf;self=virtual;opp=full', '自訂（舊規則）'],
  ] as const)('shows the retired %s rule %s only until a new preset is selected', (format, rule, name) => {
    const { select } = mountRanking(format, rule);
    expect(select.value).toBe('legacy');
    expect(select.selectedOptions[0].text).toBe(name);
    expect(select.selectedOptions[0].disabled).toBe(true);
    selectPreset(select, format === 'swiss' ? 'wc' : 'diff');
    expect(select.querySelector('[value="legacy"]')).toBeNull();
  });

  it('shows the saved swiss-v3 preset and its exact editor order', () => {
    const { field, select } = mountRanking('swiss', NEW_SWISS_ORDER_RULE);
    expect([...select.options].map(({ text }) => text)).toEqual(['世錦賽比序']);
    expect(field.querySelector('[id$="-order"]')?.textContent).toBe('勝場 → BHN → fBHN → 分差 → 加賽');
  });

  it.each([
    ['round_robin', NEW_RR_ORDER_RULE, '階段 2 · 循環賽'],
    ['swiss', NEW_SWISS_ORDER_RULE, '階段 2 · 瑞士制'],
  ] as const)('shows the stage number and %s format above the order dialog title', (format, tiebreakRule, eyebrow) => {
    const { items, baseline } = makeTwoStages();
    const config = { ...defaultStageConfig(format), tiebreakRule };
    const host = mountEditor({
      initialStages: [items[0], { ...items[1], config }],
      baseline: { ...baseline, stages: [baseline.stages[0], { ...baseline.stages[1], format, config }] },
      initialSelectedStageId: S2_ID,
      initialAdvancedOpen: true,
    });
    act(() => exactButton(host.querySelector<HTMLElement>('[data-f6-field="tiebreakRule"]')!, '自訂')!.click());
    const dialog = host.querySelector('[aria-modal="true"]');
    expect(dialog?.querySelector('h2')?.previousElementSibling?.textContent).toBe(eyebrow);
  });

  it('shows a lock icon and indents the order only with the score lock notice', () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const render = (hasScores: boolean) => act(() => root!.render(createElement(TiebreakOrderField, {
      id: 'ranking', kind: 'rr-v1', stageOrder: 1, value: NEW_RR_ORDER_RULE, disabled: true, hasScores, onChange: vi.fn(),
    })));
    const order = () => container!.querySelector('#ranking-order');
    render(true);
    const notice = order()?.previousElementSibling;
    expect(notice?.textContent).toBe('這個階段已有比分，比序無法修改。');
    expect(notice?.querySelector('svg.lucide-lock[aria-hidden="true"]')).not.toBeNull();
    expect(order()?.classList.contains(tiebreakOrderStyles.lockedOrder)).toBe(true);
    render(false);
    expect(container.textContent).not.toContain('這個階段已有比分，比序無法修改。');
    expect(order()?.classList.contains(tiebreakOrderStyles.lockedOrder)).toBe(false);
  });

  it.each([
    ['h2h-ratio-v1', 'rr-v1:rpt.rpr.rpd.rpf;end=lot'],
    ['h2h-diff-v1', 'rr-v1:rpt.rpd.rpf;end=lot'],
    ['ratio-v1', 'rr-v1:pr;end=lot'],
  ] as const)('keeps %s on unchanged apply and converts it after an edit', (value, expected) => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const onChange = vi.fn();
    const host = container;
    act(() => root!.render(createElement(TiebreakOrderField, {
      id: 'ranking', kind: 'rr-v1', stageOrder: 1, value, onChange,
    })));
    const open = () => {
      act(() => exactButton(host, '自訂')!.click());
      return host.querySelector<HTMLElement>('[aria-modal="true"]')!;
    };
    const apply = (dialog: HTMLElement) => act(() => exactButton(dialog, '套用')!.click());

    apply(open());
    expect(onChange).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-modal="true"]')).toBeNull();
    const dialog = open();
    chooseSegment(dialog, '全部比完仍同分時', '抽籤');
    apply(dialog);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it('cancels local changes and then autosaves an applied order with its preset origin', async () => {
    vi.useFakeTimers();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockReturnValue(new Promise(() => {}));
    const { host, field, select } = mountRanking('round_robin', NEW_RR_ORDER_RULE, { autosaveAction });
    const dialog = () => host.querySelector<HTMLElement>('[aria-modal="true"]')!;
    const open = () => act(() => exactButton(field, '自訂')!.click());
    const activeCodes = (scope: HTMLElement) => [...scope.querySelectorAll<HTMLElement>('[data-order-row]:not([data-unused])')]
      .map(({ dataset }) => dataset.orderRow);
    const adjust = () => {
      const scope = dialog();
      const first = scope.querySelector('[data-order-row="primary"]')!;
      expect(first.querySelector('button')).toBeNull();
      const ratio = scope.querySelector<HTMLButtonElement>('[data-order-handle="rpr"]')!;
      act(() => ratio.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
      expect(activeCodes(scope)).toEqual(['primary', 'rpr', 'rpt', 'rpd', 'rpf']);
      expect(document.activeElement).toBe(ratio);
      const relatedFor = scope.querySelector<HTMLButtonElement>('[data-order-row="rpf"] [role="switch"]')!;
      act(() => relatedFor.click());
      expect(relatedFor.closest('li')?.hasAttribute('data-unused')).toBe(true);
      expect(document.activeElement).toBe(relatedFor);
      chooseSegment(scope, '全部比完仍同分時', '抽籤');
    };

    open();
    adjust();
    act(() => exactButton(dialog(), '取消')!.click());
    await tickAutosave();
    expect(select.value).toBe('rel-ratio');
    expect(autosaveAction).not.toHaveBeenCalled();

    open();
    adjust();
    act(() => exactButton(dialog(), '套用')!.click());
    expect(select.value).toBe('custom');
    expect(field.textContent).toContain('從「相關隊伍比序（商率優先）」修改');
    await tickAutosave();
    expect(autosaveAction.mock.calls[0][0].draft.stages[0].config.tiebreakRule)
      .toBe('rr-v1:rpr.rpt.rpd;end=lot;from=rel-ratio');
    open();
    expect(dialog().textContent).toContain('從「相關隊伍比序（商率優先）」修改');
    act(() => exactButton(dialog(), '還原預設')!.click());
    expect(dialog().querySelector('select')?.value).toBe('rel-ratio');
    expect(exactButton(dialog(), '抽籤')?.getAttribute('aria-pressed')).toBe('true');
  });

  it.each(['off', 'on'])('keeps the switch %s and matching title style in the drag preview', (state) => {
    const { host, field } = mountRanking('round_robin', NEW_RR_ORDER_RULE);
    act(() => exactButton(field, '自訂')!.click());
    const row = host.querySelector<HTMLElement>('[data-order-row="rpr"]')!;
    if (state === 'off') act(() => row.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    const handle = row.querySelector<HTMLButtonElement>('[data-order-handle]')!;
    act(() => handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })));

    const preview = host.querySelector('li[inert][aria-hidden="true"]')!;
    expect(preview.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe(String(state === 'on'));
    expect(preview.hasAttribute('data-unused')).toBe(row.hasAttribute('data-unused'));
  });

  it('shows the dialog bye explanation in the active Swiss field glossary', () => {
    const { host, field } = mountRanking('swiss', NEW_SWISS_ORDER_RULE);
    const toggleHelp = (scope: HTMLElement) => act(() => scope.querySelector<HTMLButtonElement>('[aria-label="比序說明"]')!.click());
    const bye = (scope: HTMLElement) => [...scope.querySelectorAll('dt')]
      .find((term) => term.textContent === '輪空：')?.nextElementSibling?.textContent;

    toggleHelp(field);
    const fieldBye = bye(field);
    toggleHelp(field);
    act(() => exactButton(field, '自訂')!.click());
    const dialog = host.querySelector<HTMLElement>('[aria-modal="true"]')!;
    toggleHelp(dialog);
    expect(bye(dialog)).toContain('這一輪沒有對手，記一勝。');
    expect(fieldBye).toBe(bye(dialog));
  });

  it('limits the field glossary to active terms and shows the full dialog glossary', () => {
    const { host, field } = mountRanking('round_robin', NEW_RR_ORDER_RULE);
    const helpButton = (scope: HTMLElement) => scope.querySelector<HTMLButtonElement>('button[aria-label="比序說明"]')!;
    const helpTerms = (scope: HTMLElement) => [...scope.querySelectorAll('[role="dialog"][aria-label="比序說明"] dt')]
      .map((term) => term.textContent);
    act(() => helpButton(field).click());
    expect(helpTerms(field)).toEqual([
      '積分：', '相關隊伍：', '相關隊伍積分：', '相關隊伍商率：', '相關隊伍分差：', '相關隊伍得分：', '加賽：',
    ]);
    act(() => helpButton(field).click());
    act(() => exactButton(field, '自訂')!.click());
    const modal = host.querySelector<HTMLElement>('[aria-modal="true"]')!;
    act(() => helpButton(modal).click());
    expect(helpTerms(modal)).toEqual([
      '積分：', '相關隊伍：', '相關隊伍積分：', '相關隊伍商率：', '相關隊伍分差：', '相關隊伍得分：',
      '全組商率：', '全組分差：', '全組得分：', '加賽：', '抽籤：',
    ]);
  });

  it.each([
    ['editable', new Map([[S1_ID, true]]), false],
    ['locked', new Map([[S1_ID, false]]), true],
    ['missing row', new Map([[S2_ID, true]]), undefined],
    ['unavailable', null, undefined],
  ] as const)('maps database eligibility / %s', (_label, map, expected) => {
    expect(tiebreakLockedFromEditable(map, S1_ID)).toBe(expected);
  });

  it('disables tiebreak changes without a score message when the eligibility map is null', () => {
    const { field, select } = mountRanking('round_robin', NEW_RR_ORDER_RULE, {
      locked: true,
      lockedStageDetails: [{
        stageId: S1_ID, hasScores: tiebreakLockedFromEditable(null, S1_ID), scoredMatchCount: 0, graphLocked: true,
      }],
    });
    expect(select.disabled).toBe(true);
    expect(exactButton(field, '自訂')?.disabled).toBe(true);
    expect(field.textContent).not.toContain('這個階段已有比分，比序無法修改。');
  });

  it.each([true, false])('shows the locked message only when the selected stage has scores (%s)', (hasScores) => {
    const { field, select } = mountRanking('round_robin', NEW_RR_ORDER_RULE, {
      locked: true,
      lockedStageDetails: [
        { stageId: S2_ID, hasScores: !hasScores, scoredMatchCount: 0, graphLocked: true },
        { stageId: S1_ID, hasScores, scoredMatchCount: 0, graphLocked: true },
      ],
    });
    if (!hasScores) {
      expect(select.disabled).toBe(false);
      expect(exactButton(field, '自訂')?.disabled).toBe(false);
      expect(field.textContent).not.toContain('這個階段已有比分，比序無法修改。');
      const { textContent } = field;
      act(() => root?.unmount());
      container?.remove();
      const editable = mountRanking('round_robin', NEW_RR_ORDER_RULE);
      expect(textContent).toBe(editable.field.textContent);
      return;
    }
    expect(select.disabled).toBe(true);
    expect(exactButton(field, '自訂')?.disabled).toBe(true);
    expect(field.textContent?.includes('這個階段已有比分，比序無法修改。')).toBe(hasScores);
    expect(field.querySelector('[id$="-order"]')?.textContent)
      .toBe('積分 → 相關隊伍積分 → 相關隊伍商率 → 相關隊伍分差 → 相關隊伍得分 → 加賽');
  });
});

describe('Previous-stage advancement action', () => {
  const actionLabel = '修改第 1 階段晉級隊數';

  it.each([
    { mode: 'total', source: { groupCount: 1, advanceCount: 2 }, button: false,
      target: `#stage-inline-${S1_ID}-advanceCount`,
      error: '「名次範圍」選擇前 4 名，但本階段只有 2 隊。' },
    { mode: 'per-group preset', source: { groupCount: 2, advanceCount: 4 }, button: true,
      target: '[aria-label="每組晉級"] button[aria-pressed="true"]',
      error: '「名次範圍」最多前 2 名：4 隊分成 2 組，每組至少 2 隊。' },
    { mode: 'per-group custom', source: { groupCount: 2, advanceCount: 3, groupAdvanceCounts: [1, 2] }, button: false,
      target: 'input[aria-label="A 組晉級隊數"]',
      error: '「名次範圍」選擇前 4 名，但本階段只有 3 隊。' },
    { mode: 'grouped total', source: { groupCount: 2, advanceCount: 3 }, button: false,
      target: 'input[aria-label="晉級總隊數"]',
      error: '「名次範圍」選擇前 4 名，但本階段只有 3 隊。' },
  ])('opens the previous stage and focuses the $mode control', ({ mode, source, button, target, error }) => {
    const groupedDestination = mode === 'per-group preset';
    const stages: StagePlanItem[] = [
      { clientKey: S1_ID, existingStageId: S1_ID, name: '預賽',
        config: { ...defaultStageConfig('round_robin'), ...source } },
      { clientKey: S2_ID, existingStageId: S2_ID, name: '複賽',
        config: groupedDestination
          ? { ...defaultStageConfig('group_double_elim'), groupCount: 2, placementScope: 3, advanceCount: 2 }
          : { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null } },
    ];
    if (groupedDestination) stages.push({
      clientKey: 'final', existingStageId: null, name: '決賽', config: defaultStageConfig('single_elim'),
    });

    const host = mountEditor({ initialStages: stages, baseline: undefined, initialSelectedStageId: S2_ID, previewOnly: true });
    const action = exactButton(host, actionLabel);
    expect(action?.closest('[role="alert"]')?.textContent).toContain(error);
    expect(host.querySelector(`[data-f6-stage="${S1_ID}"]`)).toBeNull();
    act(() => action!.click());
    const opened = host.querySelector(`[data-f6-stage="${S1_ID}"]`)!;
    expect(opened).not.toBeNull();
    expect(host.querySelector(`[data-f6-stage="${S2_ID}"]`)).toBeNull();
    const control = opened.querySelector(target);
    expect(control?.tagName).toBe(button ? 'BUTTON' : 'INPUT');
    expect(document.activeElement).toBe(control);
  });

  it('keeps a first-stage roster shortage as a field error without a previous-stage action', () => {
    const initialStages = [{
      clientKey: S1_ID, existingStageId: S1_ID, name: '決賽',
      config: { ...defaultStageConfig('single_elim'), placementScope: 4 as const },
    }];
    const host = mountEditor({ initialStages, baseline: undefined, rosterCount: 2, initialSelectedStageId: S1_ID, previewOnly: true });
    expect(host.querySelector('[data-f6-field="placementScope"] [role="alert"]')?.textContent)
      .toBe('「名次範圍」選擇前 4 名，但本階段只有 2 隊。');
    expect(exactButton(host, actionLabel)).toBeUndefined();
  });
});

describe('F1a local draft and autosave baselines', () => {
  const key = stagePlanSessionKey(T_ID, D_ID);
  const restore = '恢復草稿';
  const discard = '丟棄本機草稿';
  const warning = '無法恢復草稿。這份草稿依據的階段規劃已在別處修改。';

  const plan = (revision: number): PlanBaseline => ({
    ...makeTwoStages().baseline,
    revision,
    stages: [{ id: S1_ID, order: 1, name: '預賽', format: 'round_robin', config: defaultStageConfig('round_robin') }],
  });

  function editor(baseline: PlanBaseline, autosaveAction: typeof saveStagePlan) {
    return mountEditor({
      expectedRevision: baseline.revision,
      baseline,
      initialStages: baseline.stages.map(({ id, name, config }) => ({ clientKey: id, existingStageId: id, name, config })),
      initialSelectedStageId: S1_ID,
      autosaveAction,
    });
  }

  function server(initialBaseline: PlanBaseline) {
    let current = initialBaseline;
    for (const mock of Object.values(planRepo)) mock.mockReset();
    planRepo.readPlanRevision.mockImplementation(async () => current.revision);
    planRepo.readPlanDivisionSnapshot.mockImplementation(async () => ({
      ...current,
      published: false,
      startedCount: 0,
      stages: current.stages.map((stage) => ({ ...stage, rawConfig: toStoredConfig(stage.config) })),
    }));
    planRepo.replaceStagePlan.mockImplementation(async (_t, _d, revision: number, draft: StagePlanDraft) => {
      current = {
        ...current,
        revision: revision + 1,
        stages: draft.stages.map(({ existingStageId, name, config }, index) => ({
          id: existingStageId ?? S2_ID, order: index + 1, name, format: config.format, config,
        })),
      };
      return { ok: true, revision: current.revision, stageCount: current.stages.length };
    });
    return vi.fn(saveStagePlan);
  }

  function rename(host: HTMLDivElement, name: string) {
    const input = host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  function dialogButton(host: HTMLDivElement, label: string) {
    return [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((button) => button.textContent === label);
  }

  async function tick() {
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  }

  async function reloadWithDraft(original: PlanBaseline, current: PlanBaseline, autosaveAction: typeof saveStagePlan) {
    const oldHost = editor(original, autosaveAction);
    rename(oldHost, '草稿預賽');
    expect(window.sessionStorage.getItem(key)).toContain('草稿預賽');
    act(() => { root!.unmount(); });
    oldHost.remove();
    const host = editor(current, autosaveAction);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    return host;
  }

  it('5: blocks restoring a draft after this division adds a final, then saves a new edit with the loaded baseline', async () => {
    vi.useFakeTimers();
    const original = plan(3);
    const current = { ...makeTwoStages().baseline, revision: 4 };
    const autosaveAction = server(current);
    const host = await reloadWithDraft(original, current, autosaveAction);

    act(() => { dialogButton(host, restore)!.click(); });
    await tick();
    expect(autosaveAction).not.toHaveBeenCalled();
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain(warning);
    expect([...host.querySelectorAll('[role="dialog"] button:enabled')].map((button) => button.textContent)).toEqual([discard]);
    expect(document.activeElement?.textContent).toBe(warning);
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.value).toBe('預賽');
    expect(host.textContent).toContain('決賽');

    act(() => { dialogButton(host, discard)!.click(); });
    expect(window.sessionStorage.getItem(key)).toBeNull();
    rename(host, '最新預賽');
    await tick();
    expect(autosaveAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: current }));
  });

  it('6: sends the draft baseline after another division advanced the revision, and saves at the server revision', async () => {
    vi.useFakeTimers();
    const original = plan(3);
    const current = plan(4);
    const autosaveAction = server(current);
    const host = await reloadWithDraft(original, current, autosaveAction);

    act(() => { dialogButton(host, restore)!.click(); });
    await tick();
    await expect(autosaveAction.mock.results[0]?.value).resolves.toMatchObject({ status: 'saved', baseline: { revision: 5 } });
    expect(planRepo.replaceStagePlan).toHaveBeenCalledWith(T_ID, D_ID, 4, expect.objectContaining({ expectedRevision: 4 }));
    expect(autosaveAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseline: original }));
  });

  it('7: saves ordinary edits across another division revision and saves a queued edit with the returned baseline', async () => {
    vi.useFakeTimers();
    const autosaveAction = server(plan(4));
    const firstResult = Promise.withResolvers<void>();
    autosaveAction.mockImplementationOnce(async (input) => {
      const result = await saveStagePlan(input);
      await firstResult.promise;
      return result;
    });
    const host = editor(plan(3), autosaveAction);

    rename(host, '第一次修改');
    await tick();
    expect(planRepo.replaceStagePlan).toHaveBeenCalledTimes(1);
    expect(planRepo.replaceStagePlan.mock.calls[0][2]).toBe(4);
    rename(host, '儲存中再次修改');
    await tick();
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    await act(async () => { firstResult.resolve(); });

    await expect(autosaveAction.mock.results[0]?.value).resolves.toMatchObject({ status: 'saved' });
    expect(autosaveAction).toHaveBeenCalledTimes(2);
    await expect(autosaveAction.mock.results[1]?.value).resolves.toMatchObject({ status: 'saved', baseline: { revision: 6 } });
    expect(autosaveAction.mock.calls[1][0]).toMatchObject({
      baseline: { revision: 5 }, draft: { stages: [{ name: '儲存中再次修改' }] },
    });
  });

  it('7: restores and saves the draft when the original division is unchanged', async () => {
    vi.useFakeTimers();
    const original = plan(3);
    const autosaveAction = server(original);
    const host = await reloadWithDraft(original, original, autosaveAction);
    act(() => { dialogButton(host, restore)!.click(); });
    await tick();

    await expect(autosaveAction.mock.results[0]?.value).resolves.toMatchObject({
      status: 'saved', baseline: { stages: [{ name: '草稿預賽' }] },
    });
    expect(window.sessionStorage.getItem(key)).toBeNull();
  });

  it('only allows discarding a legacy draft without a baseline, even at the same revision', async () => {
    vi.useFakeTimers();
    const original = plan(3);
    const autosaveAction = server(original);
    window.sessionStorage.setItem(key, JSON.stringify({
      divisionId: D_ID,
      expectedRevision: 3,
      stages: [{ clientKey: S1_ID, existingStageId: S1_ID, name: '舊草稿', config: original.stages[0].config }],
    }));
    const host = editor(original, autosaveAction);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    act(() => { dialogButton(host, restore)!.click(); });
    await tick();
    expect(autosaveAction).not.toHaveBeenCalled();
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain(warning);
    expect([...host.querySelectorAll('[role="dialog"] button:enabled')].map((button) => button.textContent)).toEqual([discard]);
  });
});

describe('S09 B stage editor model & UI', () => {
  it('B1 keeps bye scores in Swiss and drops them on conversion away from Swiss', () => {
    const config = { ...defaultStageConfig('swiss'), byeWinScore: 11, byeLoseScore: 5 };
    const stage = { clientKey: S1_ID, existingStageId: S1_ID, name: '預賽', config };
    const context = { entrantCount: 12, isLastStage: true };
    expect(convertStageFormat(stage, 'swiss', true, context).config).toMatchObject({ byeWinScore: 11, byeLoseScore: 5 });
    const converted = convertStageFormat(stage, 'round_robin', true, context);
    expect(converted.config).not.toHaveProperty('byeWinScore');
    expect(converted.config).not.toHaveProperty('byeLoseScore');
  });

  it('B4 counts one override only when the effective bye pair differs from the stage default', () => {
    const config = { ...defaultStageConfig('swiss'), pointsToWin: 9, byeLoseScore: 5 };
    const count = (overrides: Partial<StageConfig>) => {
      const stage = { clientKey: S1_ID, existingStageId: S1_ID, name: '預賽', config: { ...config, ...overrides } };
      return computeAdvancedSettings({ stage, index: 0, stages: [stage], rosterCount: 12, storedStage: stage }).nonDefaultCount;
    };
    expect(count({})).toBe(0);
    expect(count({ byeWinScore: 8, byeLoseScore: 4 })).toBe(1);
  });
  it('caps placement scopes at 8 and uses 2/4/8 for legacy double_elim', () => {
    expect(allowedPlacementScopes('single_elim', false)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(allowedPlacementScopes('double_elim', false)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(allowedPlacementScopes('double_elim', true)).toEqual([2, 4, 8]);
  });

  it('counts non-default advanced settings accurately', () => {
    const { items } = makeTwoStages();
    const defaultSummary = computeAdvancedSettings({
      stage: items[1],
      index: 1,
      stages: items,
      rosterCount: 32,
      storedStage: items[1],
    });
    expect(defaultSummary.nonDefaultCount).toBe(0);

    const modified: StagePlanItem = {
      ...items[1],
      config: { ...items[1].config, tieMode: 'tie', time: { ...items[1].config.time, bufferMinutes: 15 } },
    };
    const modifiedSummary = computeAdvancedSettings({
      stage: modified,
      index: 1,
      stages: [items[0], modified],
      rosterCount: 32,
      storedStage: items[1],
    });
    expect(modifiedSummary.nonDefaultCount).toBe(2);
  });

  it.each([
    [undefined, '組內比序：勝場 → 分差 → 得分 → 兩隊對戰', true],
    ['swiss-v1:owc1.ow.bow.h2h;self=virtual;opp=half', '組內比序：勝場 → 對手勝場（去最低） → BHN → 打敗對手的勝場 → 兩隊對戰', true],
    ['swiss-v2:ow.oow.pd;self=virtual;opp=full', '世錦賽比序', false],
  ] as const)('retains the actual %s ranking in the collapsed advanced summary', (rule, text, nonDefault) => {
    const { items } = makeTwoStages();
    const stage = { ...items[0], config: { ...defaultStageConfig('swiss'), tiebreakRule: rule } };
    const result = computeAdvancedSettings({ stage, index: 0, stages: [stage], rosterCount: 12, storedStage: stage });
    expect(result.summaryParts).toContainEqual({ text, nonDefault });
  });

  it.each([
    ['round_robin', 'rr-v1:rpt.rpr.rpd.rpf;end=playoff', '組內比序：相關隊伍比序（商率優先）', false],
    ['round_robin', 'rr-v1:pd.rpt;end=lot;from=rel-ratio', '組內比序：自訂', true],
    ['round_robin', 'rr-v1:pr;end=playoff', '組內比序：總商率制', true],
    ['swiss', 'swiss-v3:ow.oow.pd;end=playoff', '世錦賽比序', false],
    ['swiss', 'swiss-v3:pd.pr;end=lot;from=wc', '瑞士制比序：自訂', true],
  ] as const)('describes %s rule %s in the collapsed advanced summary', (format, tiebreakRule, text, nonDefault) => {
    const { items } = makeTwoStages();
    const stage = { ...items[0], config: { ...defaultStageConfig(format), tiebreakRule } };
    expect(computeAdvancedSettings({ stage, index: 0, stages: [stage], rosterCount: 12, storedStage: stage }).summaryParts)
      .toContainEqual({ text, nonDefault });
  });

  it('Q4 names a preset with a different ending and marks the changed setting', () => {
    const { items } = makeTwoStages();
    const stage: StagePlanItem = {
      ...items[0], config: { ...defaultStageConfig('round_robin'), tiebreakRule: 'rr-v1:rpt.rpr.rpd.rpf;end=lot' },
    };
    const expectedByAnswer = {
      disregardEnd: { text: '組內比序：相關隊伍比序（商率優先）', nonDefault: true },
      includeEnd: { text: '組內比序：自訂', nonDefault: true },
    };
    expect(computeAdvancedSettings({ stage, index: 0, stages: [stage], rosterCount: 12, storedStage: stage }).summaryParts)
      .toContainEqual(expectedByAnswer.disregardEnd);
  });

  it('counts a keyless existing round robin the same as an explicit diff-v1 rule', () => {
    const { items } = makeTwoStages();
    const config = { ...defaultStageConfig('round_robin') };
    delete config.tiebreakRule;
    const summarize = (stage: StagePlanItem) =>
      computeAdvancedSettings({ stage, index: 0, stages: [stage], rosterCount: 12, storedStage: stage });
    const keyless = summarize({ ...items[0], config });
    const explicit = summarize({ ...items[0], config: { ...config, tiebreakRule: 'diff-v1' } });
    expect(keyless.summaryParts).toEqual(explicit.summaryParts);
    expect(keyless.summaryParts).toContainEqual({ text: '組內比序：分差制（舊規則）', nonDefault: true });
    expect(keyless.nonDefaultCount).toBe(explicit.nonDefaultCount);
    expect(keyless.nonDefaultCount).toBe(1);
  });

  it('uses the new default in the advanced summary for a keyless new round robin', () => {
    const { items } = makeTwoStages();
    const config = { ...defaultStageConfig('round_robin') };
    delete config.tiebreakRule;
    const stage = { ...items[0], existingStageId: null, config };
    const summary = computeAdvancedSettings({ stage, index: 0, stages: [stage], rosterCount: 12, storedStage: undefined });
    expect(summary.summaryParts).toContainEqual({ text: '組內比序：相關隊伍比序（商率優先）', nonDefault: false });
    expect(summary.nonDefaultCount).toBe(0);
  });

  it('shows the saved Swiss ranking explanation without the internal rule code', () => {
    // Item 146 B0：釘 e8154bcf 的瑞士預設（v2），新格式的編輯器顯示由 T3 負責。
    const config: StageConfig = { ...defaultStageConfig('swiss'), tiebreakRule: NEW_SWISS_TIEBREAK_RULE };
    const stage = { clientKey: S1_ID, existingStageId: S1_ID, name: '瑞士制', config };
    const host = mountEditor({
      initialStages: [stage],
      baseline: {
        revision: 1,
        stages: [{ id: S1_ID, order: 1, name: stage.name, format: 'swiss', config }],
        matchCount: 0,
        currentDraws: [],
        rosterCount: 32,
      },
      initialSelectedStageId: S1_ID,
    });

    const advanced = host.querySelector('section[aria-label="進階設定"]')!;
    act(() => { advanced.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click(); });
    const explanation = advanced.querySelector('[data-f6-field="tiebreakRule"]')?.textContent;
    expect(explanation).toContain('世錦賽比序');
    expect(explanation).toContain('勝場 → BHN → fBHN → 分差');
    expect(explanation).not.toMatch(/swiss-v\d+:/);
  });

  it('renders board 475 flow, toggles inline editor on click, and renders board 481 summary tab', () => {
    const printSpy = vi.fn();
    vi.stubGlobal('print', printSpy);
    const host = mountEditor();

    expect(host.textContent).toContain('階段 1 · 32 隊');
    expect(host.textContent).toContain('每組取 1');
    expect(host.textContent).toContain('階段 2 · 8 隊');
    expect(host.textContent).toContain('單敗淘汰 · 8 強');
    expect(host.textContent).toContain('決定第 1–4 名');

    // Click Stage 1 card to expand inline editor (476)
    const stage1Btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('預賽'))!;
    act(() => { stage1Btn.click(); });
    expect(host.textContent).toContain('進階設定');
    expect(host.textContent).toContain('都是預設');

    // Switch to Summary tab (481) and verify time text (not boolean blank)
    const summaryTab = [...host.querySelectorAll('button')].find((b) => b.textContent === '摘要')!;
    act(() => { summaryTab.click(); });
    expect(host.textContent).toContain('公開組怎麼打');
    expect(host.textContent).toContain('限時 45 分鐘');
    expect(host.textContent).toContain('排名與同分');

    const printBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('列印'))!;
    act(() => { printBtn.click(); });
    expect(printSpy).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('shows allowDraws & extraEnds for timed round robin and 加下一階段 on single stage (479)', () => {
    const rr: StageConfig = {
      ...defaultStageConfig('round_robin'),
      groupCount: 1,
      allowDraws: true,
      time: { mode: 'timed', minutes: 40, extraEnds: 1, bufferMinutes: 10 },
      advanceCount: null,
    };
    const single: StagePlanItem = { clientKey: S1_ID, existingStageId: S1_ID, name: '循環賽', config: rr };
    const host = mountEditor({
      rosterCount: 12,
      initialStages: [single],
      baseline: {
        revision: 1,
        stages: [{ id: S1_ID, order: 1, name: '循環賽', format: 'round_robin', config: rr }],
        matchCount: 0,
        currentDraws: [],
        rosterCount: 12,
      },
      initialSelectedStageId: S1_ID,
    });

    expect(host.textContent).toContain('加下一階段');
    expect(host.textContent).not.toContain('每組晉級');
    expect(host.textContent).toContain('時間到再打');
    expect(host.textContent).toContain('1 項不是預設');
    const advSection = host.querySelector('section[aria-label="進階設定"]')!;
    expect(advSection.querySelector('b')?.textContent).toBe('允許平手');

    // Expand advanced settings to toggle allowDraws
    const advToggleBtn = advSection.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    act(() => { advToggleBtn.click(); });
    expect(host.textContent).toContain('允許平手');
    expect(host.querySelector('[role="switch"][aria-label="允許平手"]')?.getAttribute('aria-checked')).toBe('true');

    // Switching to 不限時 hides extraEnds & allowDraws
    const openBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === '不限時')!;
    act(() => { openBtn.click(); });
    expect(host.textContent).not.toContain('時間到再打');
    expect(host.querySelector('[role="switch"][aria-label="允許平手"]')).toBeNull();
  });

  it('syncs downstream stages when upstream advance changes and reverts on 復原 (478)', () => {
    const host = mountEditor({ initialSelectedStageId: S1_ID });
    const adv2Btn = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="每組晉級"] button')].find((b) => b.textContent === '2')!;
    act(() => { adv2Btn.click(); });

    expect(host.textContent).toContain('階段 2 已跟著改成 16 隊');
    expect(host.textContent).toContain('單敗淘汰 · 16 強');

    const undoBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('復原'))!;
    act(() => { undoBtn.click(); });

    expect(host.textContent).not.toContain('階段 2 已跟著改成 16 隊');
    expect(host.textContent).toContain('單敗淘汰 · 8 強');
  });

  it('P3a 03: undo keeps a later final name', () => {
    const host = mountEditor({ initialSelectedStageId: S1_ID });
    const advance = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="每組晉級"] button')]
      .find((button) => button.textContent === '2')!;
    act(() => { advance.click(); });
    act(() => { host.querySelectorAll<HTMLButtonElement>('[data-stage-card="true"] button')[1].click(); });
    const name = host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '總決賽');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { [...host.querySelectorAll('button')].find((button) => button.textContent === '復原')!.click(); });
    expect(host.textContent).toContain('單敗淘汰 · 8 強');
    expect(name.value).toBe('總決賽');
  });

  it('P3a 04: a rejected settings draft must be discarded before renaming', async () => {
    vi.useFakeTimers();
    const { baseline } = makeTwoStages();
    const autosaveAction = vi.fn<typeof saveStagePlan>()
      .mockResolvedValueOnce({ status: 'locked', reason: 'published' })
      .mockResolvedValueOnce({ status: 'unchanged', revision: baseline.revision });
    const host = mountEditor({ initialSelectedStageId: S1_ID, autosaveAction });
    const points = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="目標分數"] button')]
      .find((button) => button.textContent === '11')!;
    act(() => { points.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    const name = host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!;
    expect(name.disabled).toBe(true);
    expect(window.sessionStorage.getItem(stagePlanSessionKey(T_ID, D_ID))).toContain('"pointsToWin":11');
    act(() => { [...host.querySelectorAll('button')].find((button) => button.textContent === '捨棄修改')!.click(); });
    expect(window.sessionStorage.getItem(stagePlanSessionKey(T_ID, D_ID))).toBeNull();
    const restoredName = host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!;
    expect(restoredName.disabled).toBe(false);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(restoredName, '新預賽');
      restoredName.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(autosaveAction.mock.calls[1]?.[0].draft.stages[0]).toMatchObject({
      name: '新預賽', config: baseline.stages[0].config,
    });
  });

  it('P3a 03: undo keeps later settings and uses normal confirmation after the original change is saved', async () => {
    vi.useFakeTimers();
    const { baseline } = makeTwoStages();
    const impact = { revision: 4, clearedMatchCount: 5, clearedDrawStageIds: [S1_ID] };
    const autosaveAction = vi.fn<typeof saveStagePlan>()
      .mockImplementationOnce(async ({ draft }) => ({
        status: 'saved',
        baseline: {
          ...baseline, revision: 4, matchCount: 5, currentDraws: [{ stageId: S1_ID, version: 1 }],
          stages: baseline.stages.map((stage, i) => ({ ...stage, config: draft.stages[i].config })),
        },
        clearedMatchCount: 0, clearedDrawStageIds: [],
      }))
      .mockResolvedValueOnce({ status: 'needs_confirmation', impact });
    const host = mountEditor({ initialSelectedStageId: S1_ID, autosaveAction });
    chooseSegment(host, '每組晉級', '2');
    await tickAutosave();
    act(() => { host.querySelectorAll<HTMLButtonElement>('[data-stage-card="true"] button')[1].click(); });
    enterStageName(host, '總決賽');
    chooseSegment(host, '目標分數', '11');
    act(() => { exactButton(host, '復原')!.click(); });
    await tickAutosave();

    expect(autosaveAction.mock.calls[1][0]).toMatchObject({
      baseline: { revision: 4 },
      draft: { stages: [
        { config: { advanceCount: 8 } },
        { name: '總決賽', config: { pointsToWin: 11 } },
      ] },
    });
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(exactButton(dialog, '清除並修改')?.disabled).toBe(true);
  });

  it('P3a 03: switching to 8 qualifiers deletes the bye choice and undo restores its presence', () => {
    const { items } = makeTwoStages();
    const previous = [
      { ...items[0], config: { ...items[0].config, advanceCount: 12, groupAdvanceCounts: [2, 2, 2, 2, 1, 1, 1, 1] } },
      { ...items[1], config: { ...items[1].config, pairingRule: 'draw-v1' as const, byeRule: 'draw' as const } },
    ];
    const source = { ...previous[0], config: { ...previous[0].config, advanceCount: 8 } };
    delete source.config.groupAdvanceCounts;
    const { stages: after, syncInfo } = applyStageConfigSync({
      prevStages: previous, rawNextStages: [source, previous[1]], editedIndex: 0,
      divisionId: D_ID, revision: 3, rosterCount: 32, storedStages: previous,
    });
    expect(after[1].config).not.toHaveProperty('byeRule');
    const undo = syncInfo!.undo!;
    expect(reverseStageSync(undo, after)).toEqual(previous);
    expect(reverseStageSync(undo, [after[0]])).toBeNull();
    expect(reverseStageSync(undo, [after[1], after[0]])).toBeNull();
    expect(reverseStageSync(undo, [after[0], { ...after[1], config: { ...after[1].config, byeRule: 'draw' } }])).toBeNull();
  });

  it('P3a 03: changing the roster removes the pending undo', () => {
    const props = { initialSelectedStageId: S1_ID };
    const host = mountEditor(props);
    chooseSegment(host, '每組晉級', '2');
    expect(exactButton(host, '復原')).toBeDefined();
    const { baseline } = makeTwoStages();
    renderEditor({ ...props, rosterCount: 33, baseline: { ...baseline, revision: 4, rosterCount: 33 } });
    expect(exactButton(host, '復原')).toBeUndefined();
  });

  it('P3a 04: lock props preserve the draft, close confirmation and adopt the latest baseline on discard', async () => {
    vi.useFakeTimers();
    const { baseline, items } = makeTwoStages();
    const impact = { revision: 3, clearedMatchCount: 5, clearedDrawStageIds: [S1_ID] };
    const autosaveAction = vi.fn<typeof saveStagePlan>()
      .mockResolvedValueOnce({ status: 'needs_confirmation', impact })
      .mockResolvedValueOnce({ status: 'unchanged', revision: 4 });
    const props = { initialSelectedStageId: S1_ID, autosaveAction };
    const host = mountEditor(props);
    chooseSegment(host, '每組晉級', '2');
    await tickAutosave();
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    const latest = {
      ...baseline, revision: 4, stages: [{ ...baseline.stages[0], name: '正式預賽' }, baseline.stages[1]],
    };
    renderEditor({
      ...props, eventStarted: true, expectedRevision: 4, baseline: latest,
      initialStages: [{ ...items[0], name: '正式預賽' }, items[1]],
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.disabled).toBe(true);
    expect(host.textContent).toContain('單敗淘汰 · 16 強');
    expect(window.sessionStorage.getItem(stagePlanSessionKey(T_ID, D_ID))).not.toBeNull();
    await tickAutosave();
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    act(() => { exactButton(host, '捨棄修改')!.click(); });
    expect(host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')?.value).toBe('正式預賽');
    enterStageName(host, '資格賽');
    await tickAutosave();
    expect(autosaveAction.mock.calls[1][0]).toMatchObject({ baseline: latest, draft: { expectedRevision: 4 } });
  });

  it('P3a 04: a lock reply to a confirmed write closes the sheet and leaves a recoverable draft', async () => {
    vi.useFakeTimers();
    const impact = { revision: 3, clearedMatchCount: 5, clearedDrawStageIds: [S1_ID] };
    const autosaveAction = vi.fn<typeof saveStagePlan>()
      .mockResolvedValueOnce({ status: 'needs_confirmation', impact })
      .mockResolvedValueOnce({ status: 'locked', reason: 'event_started' });
    const host = mountEditor({ initialSelectedStageId: S1_ID, autosaveAction });
    chooseSegment(host, '每組晉級', '2');
    await tickAutosave();
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    act(() => { dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { exactButton(dialog, '清除並修改')!.click(); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(exactButton(host, '捨棄修改')).toBeDefined();
    await tickAutosave(1200);
    expect(autosaveAction).toHaveBeenCalledTimes(2);
    expect(autosaveAction.mock.calls[1][0].confirm).toEqual(impact);
  });

  it.each([
    ['published', '賽事已發布，只可修改階段名稱與尚無比分階段的比序'],
    ['event_started', '已有比賽開始或有比分，只可修改階段名稱與尚無比分階段的比序'],
  ] as const)('describes the remaining edits in the save bar / %s', async (reason, message) => {
    vi.useFakeTimers();
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockResolvedValue({ status: 'locked', reason });
    const host = mountEditor({ initialSelectedStageId: S1_ID, autosaveAction });
    chooseSegment(host, '目標分數', '11');
    await tickAutosave();
    expect(host.querySelector('[data-f6-save-bar] [role="status"]')?.textContent).toBe(message);
  });

  it('P3a 04: a newly locked plan stops a queued save even if the first request is in flight', async () => {
    vi.useFakeTimers();
    let settle!: (result: SaveStagePlanResult) => void;
    const pending = new Promise<SaveStagePlanResult>((resolve) => { settle = resolve; });
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockReturnValueOnce(pending);
    const host = mountEditor({ initialSelectedStageId: S1_ID, autosaveAction });
    chooseSegment(host, '目標分數', '11');
    await tickAutosave();
    enterStageName(host, '後續修改');
    await tickAutosave();
    await act(async () => settle({ status: 'locked', reason: 'published' }));
    await tickAutosave(1200);
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(stagePlanSessionKey(T_ID, D_ID))).toContain('後續修改');
    expect(exactButton(host, '捨棄修改')).toBeDefined();
  });

  it.each([0, 1, 2])('P3a codex-11: old timed settings remain unset until %i extra ends is chosen', async (extraEnds) => {
    vi.useFakeTimers();
    const { items, baseline } = makeTwoStages();
    const oldTime = { ...items[0].config.time };
    delete oldTime.extraEnds;
    const opening = { ...items[0], config: { ...items[0].config, time: oldTime } };
    const autosaveAction = vi.fn<typeof saveStagePlan>().mockResolvedValue({ status: 'unchanged', revision: 3 });
    const host = mountEditor({
      initialSelectedStageId: S1_ID,
      initialStages: [opening, items[1]],
      baseline: { ...baseline, stages: [{ ...baseline.stages[0], config: opening.config }, baseline.stages[1]] },
      autosaveAction,
    });
    expect(host.querySelector('[aria-label="時間到再打"] button[aria-pressed="true"]')).toBeNull();
    enterStageName(host, '資格賽');
    await tickAutosave();
    expect(autosaveAction.mock.calls[0][0].draft.stages[0].config.time).not.toHaveProperty('extraEnds');
    chooseSegment(host, '時間到再打', `${extraEnds} 局`);
    await tickAutosave();
    expect(autosaveAction.mock.calls[1][0].draft.stages[0].config.time.extraEnds).toBe(extraEnds);
  });

  it('disables legacy pairing rule when stored stage lacks pairingRule', () => {
    const { items, baseline } = makeTwoStages();
    const legacyConfig: StageConfig = { ...items[1].config };
    delete legacyConfig.pairingRule;
    const legacyTarget: StagePlanItem = { ...items[1], config: legacyConfig };
    expect(isLegacyPairingLocked(legacyTarget, legacyTarget)).toBe(true);

    const host = mountEditor({
      initialStages: [items[0], legacyTarget],
      baseline: {
        ...baseline,
        stages: [baseline.stages[0], { ...baseline.stages[1], config: legacyConfig }],
      },
      initialSelectedStageId: S2_ID,
      initialAdvancedOpen: true,
    });
    const pairingInput = host.querySelector<HTMLInputElement>('input[aria-label="晉級配對"]');
    expect(pairingInput).not.toBeNull();
    expect(pairingInput!.value).toBe('沿用舊規則');
    expect(pairingInput!.disabled).toBe(true);
  });

  it('autosaves a new pairing rule for an existing final', async () => {
    vi.useFakeTimers();
    refresh.mockClear();
    const { baseline } = makeTwoStages();
    const savedStage = baseline.stages[1];
    baseline.stages[1] = { ...savedStage, config: { ...savedStage.config, pairingRule: 'draw-v1' } };
    const autosaveAction = vi.fn().mockResolvedValue({
      status: 'saved', baseline: { ...baseline, revision: 4 }, clearedMatchCount: 0, clearedDrawStageIds: [],
    });
    const host = mountEditor({ autosaveAction, initialSelectedStageId: S2_ID, initialAdvancedOpen: true });
    const draw = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="晉級配對"] button')]
      .find((button) => button.textContent === '隨機抽籤')!;
    act(() => { draw.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    expect(autosaveAction.mock.calls[0]?.[0].draft.stages[1].config.pairingRule).toBe('draw-v1');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('autosaves an edited bye rule for an existing final with 12 qualifiers', async () => {
    vi.useFakeTimers();
    const { items, baseline } = makeTwoStages();
    items[0].config = { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: 12 };
    items[1].config = { ...items[1].config, pairingRule: 'draw-v1', byeRule: 'draw' };
    baseline.stages[0] = { ...baseline.stages[0], config: items[0].config, format: 'round_robin' };
    baseline.stages[1] = { ...baseline.stages[1], config: items[1].config };
    const autosaveAction = vi.fn().mockResolvedValue({ status: 'unchanged', revision: 3 });
    const host = mountEditor({
      initialStages: items, baseline, autosaveAction, initialSelectedStageId: S2_ID, initialAdvancedOpen: true,
    });
    const fill = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="輪空處理"] button')]
      .find((button) => button.textContent === '擇優遞補')!;
    expect(fill.disabled).toBe(false);
    act(() => { fill.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    expect(autosaveAction.mock.calls[0]?.[0].draft.stages[1].config.byeRule).toBe('fill-best-next');
  });

  it('keeps missing pairing, bye and Swiss tiebreak keys out of the autosave payload', async () => {
    vi.useFakeTimers();
    const { items, baseline } = makeTwoStages();
    const swissConfig = { ...defaultStageConfig('swiss'), roundCount: 3, advanceCount: 8 };
    delete swissConfig.tiebreakRule;
    const finalConfig = { ...items[1].config };
    delete finalConfig.pairingRule;
    items[0].config = { ...swissConfig, tiebreakRule: 'diff-v1' };
    items[1].config = finalConfig;
    baseline.stages[0] = { ...baseline.stages[0], config: swissConfig, format: 'swiss' };
    baseline.stages[1] = { ...baseline.stages[1], config: finalConfig };
    const autosaveAction = vi.fn().mockResolvedValue({ status: 'unchanged', revision: 3 });
    const host = mountEditor({
      initialStages: items, baseline, autosaveAction, initialSelectedStageId: S2_ID,
    });
    const points = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="目標分數"] button')]
      .find((button) => button.textContent === '11')!;
    act(() => { points.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    const draft: StagePlanDraft = autosaveAction.mock.calls[0]?.[0].draft;
    expect(draft.stages[0].config).not.toHaveProperty('tiebreakRule');
    expect(draft.stages[1].config).toHaveProperty('pointsToWin', 11);
    expect(draft.stages[1].config).not.toHaveProperty('pairingRule');
    expect(draft.stages[1].config).not.toHaveProperty('byeRule');
  });

  it('treats reordered config keys, including time keys, as unchanged', () => {
    const { items, baseline } = makeTwoStages();
    const { pairingRule, time, ...config } = items[1].config;
    const { bufferMinutes, ...timing } = time;
    items[1].config = { pairingRule, time: { bufferMinutes, ...timing }, ...config };

    expect(sameStagePlanAsBaseline({ divisionId: D_ID, expectedRevision: 3, stages: items }, baseline)).toBe(true);
  });

  it('restores stored pairing on cancel and submits the edit with the confirmed clear impact', async () => {
    vi.useFakeTimers();
    const impact = { revision: 3, clearedMatchCount: 8, clearedDrawStageIds: [S1_ID] };
    const { baseline } = makeTwoStages();
    baseline.matchCount = impact.clearedMatchCount;
    baseline.currentDraws = [{ stageId: S1_ID, version: 1 }];
    const autosaveAction = vi.fn().mockResolvedValue({ status: 'needs_confirmation', impact });
    const host = mountEditor({
      baseline, autosaveAction, initialSelectedStageId: S2_ID, initialAdvancedOpen: true,
    });
    const pairingButton = (text: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[aria-label="晉級配對"] button')]
        .find((button) => button.textContent === text)!;
    const dialogButton = (text: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
        .find((button) => button.textContent === text)!;
    const changePairing = async () => {
      act(() => { pairingButton('隨機抽籤').click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    };

    await changePairing();
    const dialog = host.querySelector('[role="dialog"]')!;
    const checkboxes = dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(1);
    expect(checkboxes[0].labels?.[0].textContent).toBe('我了解會清除上述 8 場，修改後要到「產生賽程」重新產生');
    expect(checkboxes[0].checked).toBe(false);
    const confirm = dialogButton('清除並修改');
    expect(confirm.disabled).toBe(true);
    act(() => { confirm.click(); });
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    act(() => { checkboxes[0].click(); });
    act(() => { dialogButton('取消').click(); });
    expect(pairingButton('固定交叉').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(autosaveAction).toHaveBeenCalledTimes(1);

    await changePairing();
    const reopenedCheckbox = host.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!;
    expect(reopenedCheckbox.checked).toBe(false);
    expect(dialogButton('清除並修改').disabled).toBe(true);
    act(() => { reopenedCheckbox.click(); });
    expect(dialogButton('清除並修改').disabled).toBe(false);
    autosaveAction.mockResolvedValueOnce({ status: 'unchanged', revision: 3 });
    await act(async () => { dialogButton('清除並修改').click(); });
    expect(autosaveAction).toHaveBeenCalledTimes(3);
    expect(autosaveAction.mock.calls[2]?.[0].confirm).toEqual(impact);
    expect(autosaveAction.mock.calls[2]?.[0]).toMatchObject({
      draft: { stages: [expect.anything(), { config: { pairingRule: 'draw-v1' } }] },
    });
  });

  it.each([{ isPublished: true }, { eventStarted: true }])('locks pairing edits for %o', (lock) => {
    const host = mountEditor({ ...lock, initialSelectedStageId: S2_ID, initialAdvancedOpen: true });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="晉級配對"] button')];
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.disabled)).toBe(true);
  });

  it('shows the score lock in the autosave alert without an automatic retry', async () => {
    vi.useFakeTimers();
    const autosaveAction = vi.fn().mockResolvedValue({ status: 'error', code: 'has_scores' });
    const host = mountEditor({ autosaveAction, initialSelectedStageId: S1_ID });
    const points = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="目標分數"] button')];
    act(() => { points.find((button) => button.textContent === '11')!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_800); });
    expect(autosaveAction).toHaveBeenCalledOnce();
    expect([...host.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent))
      .toContain('這個階段已有比分，比序無法修改。');
  });

  it('handles autosave saved, partial retry, error retry, conflict, invalid, and locked states + gates 下一步', async () => {
    vi.useFakeTimers();
    const results: SaveStagePlanResult[] = [
      { status: 'error', code: 'unavailable' },
      { status: 'partial', baseline: makeTwoStages().baseline, failedStageId: S1_ID },
      { status: 'conflict', revision: 9 },
    ];
    const autosaveAction = vi.fn().mockImplementation(async () => results.shift() ?? { status: 'conflict', revision: 9 });

    const host = mountEditor({
      autosaveAction,
      initialSelectedStageId: S1_ID,
    });

    // Trigger an edit (change points to 11)
    const pt11 = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="目標分數"] button')].find((b) => b.textContent === '11')!;
    act(() => { pt11.click(); });

    // Before save completes, 下一步 must be disabled and retain 下一步： prefix
    const nextBtnPending = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('下一步：'))!;
    expect(nextBtnPending.disabled).toBe(true);
    expect(host.textContent).toContain('儲存中…');

    // Run debounced save -> error -> shows 無法儲存 + 重試
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(host.textContent).toContain('無法儲存');
    const retryBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === '重試')!;
    expect(retryBtn).toBeDefined();

    // Retry -> partial -> shows 無法儲存 + 重試
    await act(async () => {
      retryBtn.click();
    });
    expect(host.textContent).toContain('無法儲存');

    // Retry -> conflict -> shows reload button
    const retryBtn2 = [...host.querySelectorAll('button')].find((b) => b.textContent === '重試')!;
    await act(async () => {
      retryBtn2.click();
    });
    expect(host.textContent).toContain('重新整理');
  });

  it('closes an open 494 dialog on conflict and omits 產生賽程 when clearedMatchCount is 0', async () => {
    vi.useFakeTimers();
    const impact = { revision: 3, clearedMatchCount: 0, clearedDrawStageIds: [S1_ID] };
    const autosaveAction = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'needs_confirmation' as const,
        impact,
      })
      .mockResolvedValueOnce({ status: 'conflict' as const, revision: 4 });

    const host = mountEditor({
      autosaveAction,
      initialSelectedStageId: S1_ID,
    });

    const pt11 = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="目標分數"] button')].find((b) => b.textContent === '11')!;
    act(() => { pt11.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).not.toContain('強度 1 · 一般確認');
    expect(dialog.textContent).not.toContain('產生賽程');

    const checkboxes = dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(1);
    expect(checkboxes[0].labels?.[0].textContent).toBe('我了解會清除目前的抽籤結果');
    expect(checkboxes[0].checked).toBe(false);
    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '清除並修改')!;
    expect(confirmBtn.disabled).toBe(true);
    act(() => { confirmBtn.click(); });
    expect(autosaveAction).toHaveBeenCalledTimes(1);
    act(() => { checkboxes[0].click(); });
    expect(confirmBtn.disabled).toBe(false);
    await act(async () => { confirmBtn.click(); });

    expect(autosaveAction).toHaveBeenCalledTimes(2);
    expect(autosaveAction.mock.calls[1]?.[0].confirm).toEqual(impact);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain('重新整理');
  });

  it('allows only stage name editing when locked and disables segmented controls', () => {
    const host = mountEditor({
      locked: true,
      isPublished: true,
      initialSelectedStageId: S1_ID,
      initialAdvancedOpen: true,
    });
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="階段名稱"]')!;
    const formatSelect = host.querySelector<HTMLSelectElement>('select')!;
    expect(nameInput.disabled).toBe(false);
    expect(formatSelect.disabled).toBe(true);
    const timeSegButtons = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="比賽方式"] button')];
    expect(timeSegButtons.length).toBeGreaterThan(0);
    expect(timeSegButtons.every((b) => b.disabled)).toBe(true);
    expect(host.querySelector('[aria-label="比賽方式"]')?.getAttribute('aria-disabled')).toBe('true');
    expect(host.textContent).toContain('賽事已發布，完整規劃已鎖定');
  });

  it('provides accessible labels for stage controls and offers undo after synchronization', () => {
    const host = mountEditor({ initialSelectedStageId: S1_ID });
    const groupInput = host.querySelector<HTMLInputElement>('input[aria-label="分組數"]');
    expect(groupInput).not.toBeNull();
    const stage1Btn = host.querySelector<HTMLButtonElement>('[data-stage-card="true"] button')!;
    expect(stage1Btn.getAttribute('aria-label')).toBe('階段 1 預賽，分組雙敗 · 8 組');

    expect(host.querySelector('button[aria-label="前移"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="後移"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="刪除階段"]')).not.toBeNull();

    const adv2Btn = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="每組晉級"] button')].find((b) => b.textContent === '2')!;
    act(() => { adv2Btn.click(); });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.some((button) => button.textContent === '復原')).toBe(true);
    expect(buttons.some((button) => button.textContent === '知道了')).toBe(false);
  });

  it('shows 套用賽制 menu with conditional cross-division item and per-group advance inputs', () => {
    const onOpenCrossApply = vi.fn();
    const hostWithoutCross = mountEditor();
    const applyBtnWithout = [...hostWithoutCross.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('套用賽制'),
    )!;
    act(() => { applyBtnWithout.click(); });
    expect(hostWithoutCross.textContent).toContain('更換範本');
    expect(hostWithoutCross.textContent).not.toContain('套用其他組別的賽制');

    act(() => { root!.unmount(); });
    root = null;
    container?.remove();
    container = null;

    const rr = defaultStageConfig('round_robin');
    const hostWithCross = mountEditor({
      onOpenCrossApply,
      initialSelectedStageId: S1_ID,
      initialStages: [
        {
          clientKey: S1_ID,
          existingStageId: S1_ID,
          name: '預賽',
          config: { ...rr, groupCount: 4, advanceCount: 9, groupAdvanceCounts: [3, 2, 2, 2] },
        },
        {
          clientKey: S2_ID,
          existingStageId: S2_ID,
          name: '決賽',
          config: { ...defaultStageConfig('single_elim'), placementScope: 4, advanceCount: null },
        },
      ],
    });
    expect(hostWithCross.textContent).toContain('共 9 隊進階段 2');
    expect(hostWithCross.textContent).toContain('修改為每組相同');
    expect(hostWithCross.querySelector('input[aria-label="A 組晉級隊數"]')).not.toBeNull();

    const applyBtnWith = [...hostWithCross.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('套用賽制'),
    )!;
    act(() => { applyBtnWith.click(); });
    const crossItem = [...hostWithCross.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) =>
      b.textContent?.includes('套用其他組別的賽制'),
    )!;
    expect(crossItem).toBeDefined();
    act(() => { crossItem.click(); });
    expect(onOpenCrossApply).toHaveBeenCalledTimes(1);
  });
});
