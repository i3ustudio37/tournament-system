// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canEditTiebreakWhileLocked, StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { matchesStoredStageConfigs } from '@/app/(app)/t/[id]/stages/stage-editor-model';
import type { SetStageTiebreakRuleResult } from '@/app/(app)/t/[id]/stages/tiebreak-order/tiebreak-rule-action';
import type { StageConfig } from '@/lib/engine';
import { NEW_RR_ORDER_RULE } from '@/lib/engine/tiebreak-order';
import type { TiebreakRule } from '@/lib/engine/tiebreak';
import { defaultStageConfig } from './config';
import type { PlanBaseline } from './plan-baseline';

const { saveRule, refresh } = vi.hoisted(() => ({ saveRule: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({}));
vi.mock('@/app/(app)/t/[id]/stages/tiebreak-order/tiebreak-rule-action', () => ({ setStageTiebreakRule: saveRule }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tournamentId = '00000000-0000-4000-8000-000000000001';
const divisionId = '00000000-0000-4000-8000-000000000002';
const stageId = '00000000-0000-4000-8000-000000000003';
const config: StageConfig = { ...defaultStageConfig('round_robin'), groupCount: 1, tiebreakRule: NEW_RR_ORDER_RULE };
const initialStage = { clientKey: stageId, existingStageId: stageId, name: '預賽', config };
const baseline: PlanBaseline = {
  revision: 3, stages: [{ id: stageId, name: initialStage.name, order: 1, format: 'round_robin', config }],
  matchCount: 1, currentDraws: [], rosterCount: 4,
};

function saved(tiebreakRule: TiebreakRule): Extract<SetStageTiebreakRuleResult, { status: 'saved' }> {
  return {
    status: 'saved',
    baseline: {
      ...baseline, revision: 4,
      stages: [{ ...baseline.stages[0], config: { ...config, tiebreakRule } }],
    },
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
function mount(hasScores: boolean | undefined) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const autosaveAction = vi.fn<NonNullable<Parameters<typeof StagePlanEditor>[0]['autosaveAction']>>();
  act(() => root!.render(createElement(StagePlanEditor, {
    tournamentId, divisionId, divisionName: '公開組',
    initialSelectedStageId: stageId, initialAdvancedOpen: true,
    rosterCount: 4, expectedRevision: 3, initialStages: [initialStage], baseline,
    locked: true, isPublished: true, autosaveAction,
    lockedStageDetails: hasScores === undefined ? undefined
      : [{ stageId, hasScores, graphLocked: true, scoredMatchCount: hasScores ? 1 : 0 }],
  })));
  const field = host.querySelector<HTMLElement>('[data-f6-field="tiebreakRule"]')!;
  return {
    host, field, select: field.querySelector('select')!,
    name: host.querySelector<HTMLInputElement>('[aria-label="階段名稱"]')!,
    custom: exactButton(field, '自訂'),
    autosaveAction,
  };
}

function exactButton(scope: HTMLElement, text: string) {
  return [...scope.querySelectorAll('button')].find((button) => button.textContent === text)!;
}

async function choosePreset(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.dynamicImportSettled();
  });
}

beforeEach(() => {
  saveRule.mockReset();
  refresh.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  if (root !== null) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  window.sessionStorage.clear();
});

describe('canEditTiebreakWhileLocked', () => {
  const eligible = {
    effectiveLocked: true, templateFlowBusy: false, replacingPlan: false, saveInFlight: false,
    dirty: false, tiebreakSaving: false, stageId, hasScores: false,
  };
  it('allows a saved scoreless stage when the locked editor is idle', () => {
    expect(canEditTiebreakWhileLocked(eligible)).toBe(true);
  });
  it.each([
    ['unlocked', { effectiveLocked: false }],
    ['template flow', { templateFlowBusy: true }],
    ['replacing the plan', { replacingPlan: true }],
    ['autosave in flight', { saveInFlight: true }],
    ['unsaved edits', { dirty: true }],
    ['rule save in flight', { tiebreakSaving: true }],
    ['unsaved stage', { stageId: null }],
    ['scored stage', { hasScores: true }],
    ['unknown scores', { hasScores: undefined }],
  ])('requires every condition / %s', (_label, change) => {
    expect(canEditTiebreakWhileLocked({ ...eligible, ...change })).toBe(false);
  });
});

describe('locked StageInlineEditor tiebreak field', () => {
  it('saves a preset via the action, disables rule and name while waiting, and uses the returned revision on the next save', async () => {
    let completeSave!: (result: SetStageTiebreakRuleResult) => void;
    saveRule.mockReturnValueOnce(new Promise<SetStageTiebreakRuleResult>((resolve) => { completeSave = resolve; }));
    const { select, custom, name, autosaveAction } = mount(false);
    expect(select.disabled).toBe(false);
    expect(custom.disabled).toBe(false);
    await choosePreset(select, 'ratio');
    expect(saveRule).toHaveBeenCalledExactlyOnceWith({
      tournamentId, divisionId, stageId, expectedRevision: 3, rule: 'rr-v1:pr;end=playoff',
    });
    expect(select.disabled).toBe(true);
    expect(custom.disabled).toBe(true);
    expect(name.disabled).toBe(true);
    expect(select.value).toBe('rel-ratio');

    await act(async () => completeSave(saved('rr-v1:pr;end=playoff')));
    expect(select.value).toBe('ratio');
    expect(select.disabled).toBe(false);
    expect(name.disabled).toBe(false);
    expect(refresh).toHaveBeenCalledOnce();
    saveRule.mockResolvedValueOnce({ status: 'unavailable' });
    await choosePreset(select, 'diff');
    expect(saveRule).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 4 }));
    expect(autosaveAction).not.toHaveBeenCalled();
  });

  it('uses the same action for applying a custom order', async () => {
    saveRule.mockResolvedValueOnce(saved('rr-v1:rpt.rpr.rpd.rpf;end=lot;from=rel-ratio'));
    const { custom, host, autosaveAction } = mount(false);
    act(() => custom.click());
    const dialog = host.querySelector<HTMLElement>('[aria-modal="true"]')!;
    act(() => exactButton(dialog, '抽籤').click());
    await act(async () => {
      exactButton(dialog, '套用').click();
      await vi.dynamicImportSettled();
    });
    expect(saveRule).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rule: expect.stringContaining('end=lot') }));
    expect(autosaveAction).not.toHaveBeenCalled();
  });

  it('autosaves the name immediately after a rule change with the new baseline', async () => {
    const result = saved('rr-v1:pr;end=playoff');
    saveRule.mockResolvedValueOnce(result);
    const { select, name, autosaveAction } = mount(false);
    await choosePreset(select, 'ratio');
    expect(autosaveAction).not.toHaveBeenCalled();

    vi.useFakeTimers();
    autosaveAction.mockResolvedValueOnce({
      ...result, clearedMatchCount: 0, clearedDrawStageIds: [],
      baseline: {
        ...result.baseline, revision: 5,
        stages: [{ ...result.baseline.stages[0], name: '資格賽' }],
      },
    });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '資格賽');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(autosaveAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      baseline: result.baseline,
      draft: expect.objectContaining({
        expectedRevision: 4,
        stages: [expect.objectContaining({
          name: '資格賽',
          config: expect.objectContaining({ tiebreakRule: 'rr-v1:pr;end=playoff' }),
        })],
      }),
    }));
    expect(name.value).toBe('資格賽');
  });

  it('autosaves a locked stage rename after a saved_stale response without a refresh payload', async () => {
    const rule = 'rr-v1:pr;end=playoff';
    const revision = 4;
    saveRule.mockResolvedValueOnce({ status: 'saved_stale', revision });
    const { select, field, name, autosaveAction } = mount(false);
    await choosePreset(select, 'ratio');
    expect(refresh).toHaveBeenCalledOnce();
    expect(field.textContent).not.toContain('無法儲存階段設定');
    expect(select.value).toBe('ratio');
    expect(name.disabled).toBe(false);
    expect(autosaveAction).not.toHaveBeenCalled();

    vi.useFakeTimers();
    autosaveAction.mockReturnValueOnce(new Promise(() => {}));
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '資格賽');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(autosaveAction).toHaveBeenCalledOnce();
    const [{ baseline: renameBaseline, draft }] = autosaveAction.mock.calls[0];
    expect(draft.expectedRevision).toBe(revision);
    expect(draft.stages[0]).toMatchObject({ name: '資格賽', config: { tiebreakRule: rule } });
    expect(renameBaseline.revision).toBe(revision);
    expect(renameBaseline.stages[0].config.tiebreakRule).toBe(rule);
    expect(matchesStoredStageConfigs(draft.stages, renameBaseline)).toBe(true);
  });

  it.each([true, undefined])('disables editing when hasScores is %s', (hasScores) => {
    const { select, field, custom } = mount(hasScores);
    expect(select.disabled).toBe(true);
    expect(custom.disabled).toBe(true);
    expect(field.textContent?.includes('這個階段已有比分，比序無法修改。')).toBe(hasScores === true);
  });

  it.each(['has_scores', 'unavailable', 'invalid', 'conflict'] as const)('keeps the old rule on %s', async (status) => {
    saveRule.mockResolvedValueOnce({ status, ...(status === 'conflict' ? { revision: 4 } : {}) });
    const { select, field, host, autosaveAction } = mount(false);
    await choosePreset(select, 'ratio');
    expect(select.value).toBe('rel-ratio');
    expect(autosaveAction).not.toHaveBeenCalled();
    if (status === 'has_scores') {
      expect(select.disabled).toBe(true);
      expect(field.textContent).toContain('這個階段已有比分，比序無法修改。');
    } else if (status === 'conflict') {
      expect(host.querySelector('[data-f6-save-bar] [role="alert"]')).not.toBeNull();
    } else {
      expect(field.querySelector('[role="alert"]')?.textContent).toBe('無法儲存階段設定，請稍後再試。');
    }
  });
});
