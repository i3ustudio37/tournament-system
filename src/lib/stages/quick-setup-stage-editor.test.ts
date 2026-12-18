// @vitest-environment jsdom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StagePlanEditor, type StagePlanEditorProps } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import type { SaveStagePlanResult, saveStagePlan } from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { createStageTemplateDraft, resolveStageTemplateLayout } from './templates';
import { stagePlanSessionKey } from '@/app/(app)/t/[id]/stages/stage-plan-session';
import { defaultStageConfig } from './config';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({}));

const tournamentId = '00000000-0000-4000-8000-000000000001';
const divisionId = '00000000-0000-4000-8000-000000000002';
const stageIds = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
const templateId = 'groups-round-robin-final';
const pending = { divisionId, templateId, estimatedTeamCount: 24, appliedTeamCount: null } as const;
const stages = createStageTemplateDraft(templateId, divisionId, 3, 12).stages.map((stage, index) => ({
  ...stage,
  clientKey: stageIds[index],
  existingStageId: stageIds[index],
  name: index === 0 ? '資格賽' : '冠軍賽',
  config: index === 0 ? { ...stage.config, time: { ...stage.config.time, minutes: 55 } }
    : { ...stage.config, placementScope: 6 as const },
}));
const applied = { initialStages: stages, quickSetup: { ...pending, appliedTeamCount: 12 } };
const refresh = vi.hoisted(() => vi.fn());
const emptyBaseline: PlanBaseline = { revision: 3, stages: [], matchCount: 0, currentDraws: [], rosterCount: 32 };
const storedBaseline = {
  ...emptyBaseline,
  stages: stages.map((stage, index) => ({
    id: stage.existingStageId, order: index + 1, name: stage.name, format: stage.config.format, config: stage.config,
  })),
};

function saved({ draft, baseline }: Parameters<typeof saveStagePlan>[0]): SaveStagePlanResult {
  return {
    status: 'saved',
    baseline: {
      ...baseline,
      revision: baseline.revision + 1,
      stages: draft.stages.map((stage, index) => ({
        id: stage.existingStageId ?? stageIds[index],
        order: index + 1,
        name: stage.name,
        format: stage.config.format,
        config: stage.config,
      })),
      matchCount: 0,
      currentDraws: [],
    },
    clearedMatchCount: baseline.matchCount,
    clearedDrawStageIds: baseline.currentDraws.map(draw => draw.stageId),
  };
}

let root: Root;
let host: HTMLDivElement;
let save: ReturnType<typeof vi.fn<typeof saveStagePlan>>;
let mark: ReturnType<typeof vi.fn<NonNullable<StagePlanEditorProps['markQuickSetupAppliedAction']>>>;
let clear: ReturnType<typeof vi.fn<NonNullable<StagePlanEditorProps['clearStagePlanAction']>>>;
let setPending: ReturnType<typeof vi.fn<NonNullable<StagePlanEditorProps['setPendingTemplateAction']>>>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  window.sessionStorage.clear();
  refresh.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  save = vi.fn(async (input) => saved(input));
  mark = vi.fn(async () => ({ status: 'applied' as const }));
  clear = vi.fn(async () => ({ status: 'cleared' as const, revision: 4, clearedMatchCount: 0, clearedDrawStageIds: [], clearedStageCount: 2 }));
  setPending = vi.fn(async ({ templateId }) => ({ status: 'saved' as const, templateId }));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function editor(props: Partial<StagePlanEditorProps> = {}) {
  return createElement(StagePlanEditor, {
    tournamentId,
    divisionId,
    divisionName: '公開組',
    rosterCount: 32,
    expectedRevision: 3,
    initialStages: [],
    autosaveAction: save,
    clearStagePlanAction: clear,
    setPendingTemplateAction: setPending,
    markQuickSetupAppliedAction: mark,
    locked: false,
    ...props,
  });
}

function mount(props: Partial<StagePlanEditorProps> = {}, strict = false) {
  const element = editor(props);
  act(() => root.render(strict ? createElement(StrictMode, null, element) : element));
}

function getButton(label: string, within: ParentNode = host) {
  const match = [...within.querySelectorAll('button')].find(node => node.textContent?.trim() === label);
  expect(match, label).toBeDefined();
  return match!;
}

async function click(label: string, within?: ParentNode) {
  await act(async () => getButton(label, within).click());
}

async function flushSave() {
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
}

async function clickTile(prefix: string) {
  const tile = [...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(node => node.textContent?.startsWith(prefix));
  expect(tile, prefix).toBeDefined();
  await act(async () => tile!.click());
}

async function openTemplatePanel() {
  await click('套用賽制');
  await click('更換範本');
}

describe('S05 C stage editor', () => {
  it('hides the autosave bar in the read-only preview and shows it after clearing the preview', async () => {
    mount({ rosterCount: 0, quickSetup: pending });
    expect(host.textContent).toContain('尚未儲存。加入隊伍後依隊數分組。');
    expect(host.textContent).not.toContain('已自動儲存');
    expect(host.querySelector('footer[aria-label="儲存狀態與下一步"]')).toBeNull();

    await click('清空');
    expect(host.querySelector('footer[aria-label="儲存狀態與下一步"]')?.textContent).toContain('已自動儲存');
  });

  it('loads the pending 0-team template as a read-only preview without saving stages', async () => {
    mount({ rosterCount: 0, quickSetup: pending });
    expect(host.textContent).toContain('尚未儲存。加入隊伍後依隊數分組。');
    expect(host.textContent).toContain('階段 1 · 估計 24 隊');
    expect(host.textContent).toContain('分組循環 · 依隊數分組');
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(2);
    expect(host.querySelector('[data-stage-card] button, [data-stage-main-grid]')).toBeNull();
    expect(host.textContent).not.toContain('加下一階段');
    expect(host.textContent).not.toContain('已選範本，待套用');
    await click('套用賽制');
    expect([...host.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['更換範本']);
    await flushSave();
    expect(save).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
  });

  it('automatically applies the pending template once from the rendered baseline and records the count after saving', async () => {
    mount({ baseline: emptyBaseline, quickSetup: pending }, true);
    await flushSave();
    expect(save.mock.calls[0][0].baseline).toBe(emptyBaseline);
    expect(save.mock.calls[0][0]).not.toHaveProperty('confirm');
    const layout = resolveStageTemplateLayout(32);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages[0].config).toMatchObject({
      format: 'round_robin', groupCount: layout.groupCount, advanceCount: layout.knockoutSize,
    });
    expect(mark).toHaveBeenCalledExactlyOnceWith({ tournamentId, divisionId });
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(mark.mock.invocationCallOrder[0]);
    expect(host.textContent).not.toContain('已選範本，待套用');
    expect(host.querySelectorAll('[data-stage-card] button')).toHaveLength(2);
    await openTemplatePanel();
    expect(host.querySelector('[aria-label="更換範本"] button[aria-pressed="true"]')?.textContent)
      .toContain('預賽分組循環＋決賽單敗');
    await flushSave();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps another template tile on the regular path without recording a quick-setup count', async () => {
    mount();
    const other = [...host.querySelectorAll('button')].find(node => node.textContent?.startsWith('預賽分組雙敗＋決賽單敗'))!;
    await act(async () => other.click());
    await flushSave();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages[0].config.format).toBe('group_double_elim');
    expect(mark).not.toHaveBeenCalled();
  });

  it('keeps an edit before the regular template autosave from recording a quick-setup count', async () => {
    mount();
    await clickTile('預賽分組循環＋決賽單敗');
    const points = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="目標分數"] button')]
      .find(node => node.textContent === '11')!;
    await act(async () => points.click());
    await flushSave();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages[0].config.pointsToWin).toBe(11);
    expect(mark).not.toHaveBeenCalled();
  });

  it('keeps the regular UI without a quick-setup row or selected template', () => {
    mount({ quickSetup: { ...pending, templateId: null } });
    expect(host.textContent).not.toContain('已選範本，待套用');
    mount({ initialStages: stages, quickSetup: undefined });
    expect(host.textContent).not.toContain('依目前隊數重新計算');
    expect(mark).not.toHaveBeenCalled();
  });

  it('uses the structural confirmation flow and records the count after confirmed recalculation', async () => {
    const baseline: PlanBaseline = {
      revision: 3,
      stages: stages.map((stage, index) => ({
        id: stage.existingStageId, order: index + 1, name: stage.name, format: stage.config.format, config: stage.config,
      })),
      matchCount: 10,
      currentDraws: [{ stageId: stageIds[0], version: 1 }],
      rosterCount: 32,
    };
    const impact = { revision: 3, clearedMatchCount: 10, clearedDrawStageIds: [stageIds[0]] };
    save.mockResolvedValueOnce({ status: 'needs_confirmation', impact });
    mount({ ...applied, baseline });
    expect(host.textContent).toContain('目前 32 隊（套用時 12 隊），可改為分 8 組、16 強。');
    await click('依目前隊數重新計算');
    await flushSave();
    expect(mark).not.toHaveBeenCalled();
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('會清除目前的抽籤（資格賽）');
    expect(dialog.textContent).toContain('會清除 公開組 目前的 10 場賽程');
    await act(async () => { dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await click('清除並修改', dialog);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].confirm).toEqual(impact);
    const layout = resolveStageTemplateLayout(32);
    expect(save.mock.calls[1][0].draft.stages).toEqual([
      {
        ...stages[0],
        config: {
          ...stages[0].config,
          groupCount: layout.groupCount,
          advanceCount: layout.knockoutSize,
          groupAdvanceCounts: Array(layout.groupCount).fill(layout.advancePerGroup),
        },
      },
      stages[1],
    ]);
    expect(mark).toHaveBeenCalledExactlyOnceWith({ tournamentId, divisionId });
    expect(save.mock.invocationCallOrder[1]).toBeLessThan(mark.mock.invocationCallOrder[0]);
    expect(host.textContent).not.toContain('依目前隊數重新計算');
  });

  it('restores the original stages and leaves the notice when confirmation is cancelled', async () => {
    save.mockResolvedValueOnce({
      status: 'needs_confirmation',
      impact: { revision: 3, clearedMatchCount: 0, clearedDrawStageIds: [stageIds[0]] },
    });
    mount(applied);
    await click('依目前隊數重新計算');
    await flushSave();
    await click('取消', host.querySelector('[role="dialog"]')!);
    expect(save).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
    expect(getButton('依目前隊數重新計算').disabled).toBe(false);
    expect(host.querySelector('[data-stage-card] button')?.getAttribute('aria-label')).toContain('4 組');
  });

  it('leaves a custom final placement scope intact when it does not fit the recalculated field', async () => {
    mount({ ...applied, rosterCount: 6, initialSelectedStageId: stageIds[1] });
    await click('依目前隊數重新計算');
    await flushSave();
    expect(host.textContent).toContain('無法重新計算賽制。');
    expect(host.querySelector<HTMLSelectElement>('select[id$="-placementScope"]')?.value).toBe('6');
    expect(save).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    expect(getButton('不用調整').disabled).toBe(false);
  });

  it('does not record a count when recalculation cannot be saved', async () => {
    save.mockResolvedValueOnce({ status: 'error', code: 'unavailable' });
    mount(applied);
    await click('依目前隊數重新計算');
    await flushSave();
    expect(save).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
    expect(host.textContent).toContain('無法儲存');
    await click('重試');
    expect(mark).toHaveBeenCalledTimes(1);
  });

  it('only records the count when dismissing and leaves the notice available for retry if recording fails', async () => {
    mark.mockResolvedValueOnce({ status: 'error' });
    mount(applied);
    await click('不用調整');
    expect(save).not.toHaveBeenCalled();
    expect(mark).toHaveBeenCalledExactlyOnceWith({ tournamentId, divisionId });
    expect(host.textContent).toContain('無法記錄目前隊數');
    expect(host.textContent).toContain('依目前隊數重新計算');
    await click('不用調整');
    expect(mark).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('依目前隊數重新計算');
    expect(host.querySelector('[data-stage-card] button')?.getAttribute('aria-label')).toContain('4 組');
  });

  it('does not try auto-apply when the rendered roster cannot play the pending template', async () => {
    mount({ rosterCount: 3, quickSetup: pending, baseline: { ...emptyBaseline, rosterCount: 3 } });
    await flushSave();
    expect(host.textContent).toContain('無法套用範本，目前隊數不足。');
    expect(host.querySelector('[data-stage-card] button')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
  });

  it.each(['自己排階段', '單一循環'])('P3a neon-07: replaces a failed pending template with %s', async (choice) => {
    const props = { rosterCount: 3, quickSetup: pending, baseline: { ...emptyBaseline, rosterCount: 3 } };
    mount(props);
    await flushSave();
    await openTemplatePanel();
    await click('收起');
    expect(setPending).not.toHaveBeenCalled();
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(2);

    await openTemplatePanel();
    await clickTile(choice);
    expect(setPending).toHaveBeenCalledExactlyOnceWith({ tournamentId, divisionId, templateId: null });
    await flushSave();
    if (choice === '自己排階段') {
      expect(save).not.toHaveBeenCalled();
      expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(0);
    } else {
      expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        draft: expect.objectContaining({ stages: [expect.objectContaining({ config: expect.objectContaining({ format: 'round_robin', groupCount: 1 }) })] }),
      }));
      expect(host.querySelector('[data-stage-card] button')?.textContent).toContain('循環賽');
    }
    // A refresh with the persisted quick-setup setting cannot re-apply the previous template.
    mount({ ...props, quickSetup: undefined });
    await flushSave();
    expect(save).toHaveBeenCalledTimes(choice === '自己排階段' ? 0 : 1);
  });

  it('P3a neon-07: a failed replacement leaves the pending template and allows retry', async () => {
    setPending.mockResolvedValueOnce({ status: 'error', code: 'unavailable', message: '無法儲存範本，請稍後再試。' });
    mount({ rosterCount: 3, quickSetup: pending, baseline: { ...emptyBaseline, rosterCount: 3 } });
    await flushSave();
    await openTemplatePanel();
    await clickTile('單一循環');
    await flushSave();
    expect(host.textContent).toContain('無法儲存範本，請稍後再試。');
    expect(save).not.toHaveBeenCalled();
    await click('收起');
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(2);

    await openTemplatePanel();
    await clickTile('自己排階段');
    expect(setPending).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(0);
  });

  it('P3a neon-07: gives a saved local draft precedence over an unsuitable pending template', async () => {
    const baseline = { ...emptyBaseline, rosterCount: 3 };
    window.sessionStorage.setItem(stagePlanSessionKey(tournamentId, divisionId), JSON.stringify({
      baseline,
      draft: {
        divisionId, expectedRevision: baseline.revision,
        stages: [{ ...stages[1], existingStageId: null, config: defaultStageConfig('round_robin') }],
      },
    }));
    mount({ rosterCount: 3, quickSetup: pending, baseline });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(save).not.toHaveBeenCalled();
    await click('恢復草稿');
    await flushSave();
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draft: expect.objectContaining({ stages: [expect.objectContaining({ name: '冠軍賽' })] }),
    }));
    expect(setPending).not.toHaveBeenCalled();
  });

  it('does not invoke any action during server rendering', () => {
    const html = renderToString(editor({ baseline: emptyBaseline, quickSetup: pending }));
    expect(html).toContain('依隊數分組');
    expect(save).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    expect(setPending).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'conflict', revision: 4 }, '賽制已有其他修改'],
    [{ status: 'locked', reason: 'published' }, '賽制已鎖定'],
    [{ status: 'invalid', issueCount: 1 }, '目前隊數不足'],
    [{ status: 'needs_confirmation', impact: { revision: 4, clearedMatchCount: 1, clearedDrawStageIds: [] } }, '組別已有抽籤或賽程'],
    [{ status: 'error', code: 'unavailable' }, '請重新整理'],
  ] satisfies [SaveStagePlanResult, string][])('falls back to a preview on auto-apply %j without confirmation or retry', async (result, reason) => {
    save.mockResolvedValueOnce(result);
    mount({ baseline: emptyBaseline, quickSetup: pending });
    await flushSave();
    expect(host.textContent).toContain(reason);
    expect(host.querySelector('[role="dialog"], [data-stage-card] button')).toBeNull();
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(2);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).not.toHaveProperty('confirm');
    expect(mark).not.toHaveBeenCalled();
  });

  it.each([
    { baseline: { ...emptyBaseline, matchCount: 1 }, quickSetup: pending },
    { baseline: { ...emptyBaseline, currentDraws: [{ stageId: stageIds[0], version: 1 }] }, quickSetup: pending },
    { baseline: emptyBaseline, quickSetup: { ...pending, appliedTeamCount: 12 } },
    { baseline: emptyBaseline, quickSetup: pending, isPublished: true },
    { baseline: emptyBaseline, quickSetup: pending, locked: true },
  ])('honors the rendered baseline guards %j', async (props) => {
    mount(props);
    await flushSave();
    expect(save).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    if (props.quickSetup.appliedTeamCount !== null) expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(0);
  });

  it('persists choosing, changing and clearing a pending template with zero teams', async () => {
    mount({ rosterCount: 0, baseline: { ...emptyBaseline, rosterCount: 0 } });
    await clickTile('單一循環');
    expect(host.textContent).toContain('尚無隊伍');
    expect(setPending).not.toHaveBeenCalled();
    await clickTile('自己排階段');
    expect(setPending).not.toHaveBeenCalled();
    await clickTile('預賽分組循環＋決賽單敗');
    expect(host.textContent).toContain('分組循環 · 依隊數分組');
    expect(host.textContent).not.toContain('估計 ');
    expect(host.querySelector('[data-stage-card] button')).toBeNull();
    await openTemplatePanel();
    expect(host.textContent).not.toContain('自己排階段');
    expect(host.textContent).not.toContain('單一循環');
    await clickTile('預賽分組雙敗＋決賽單敗');
    expect(host.textContent).toContain('分組雙敗 · 依隊數分組');
    await click('清空');
    expect(setPending.mock.calls.map(([input]) => input)).toEqual([
      { tournamentId, divisionId, templateId },
      { tournamentId, divisionId, templateId: 'groups-double-elim-final' },
      { tournamentId, divisionId, templateId: null },
    ]);
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(0);
    expect(getButton('單一循環每隊互打一次，依積分排名')).toBeDefined();
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it('marks the current template when reopened, clicking it only closes, and clear saves without confirmation', async () => {
    mount({ baseline: emptyBaseline });
    await clickTile('預賽分組雙敗＋決賽單敗');
    await flushSave();
    expect(host.querySelector('[aria-label="從範本開始"]')).toBeNull();
    await openTemplatePanel();
    expect(host.querySelector('[aria-label="更換範本"] button[aria-pressed="true"]')?.textContent)
      .toContain('預賽分組雙敗＋決賽單敗');
    await clickTile('預賽分組雙敗＋決賽單敗');
    expect(host.querySelector('[aria-label="更換範本"]')).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
    await click('清空');
    expect(clear).toHaveBeenCalledExactlyOnceWith({ tournamentId, divisionId });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(0);
    expect(host.textContent).toContain('自己排階段');
  });

  it.each([false, true])('asks once for replacement and clearing of a regular saved plan (locally edited: %s)', async (edited) => {
    if (edited) {
      mount({ baseline: emptyBaseline });
      await clickTile('預賽分組循環＋決賽單敗');
      await flushSave();
      const points = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="目標分數"] button')].find(node => node.textContent === '11')!;
      await act(async () => points.click());
      await flushSave();
      save.mockClear();
    } else {
      mount({ initialStages: stages, baseline: storedBaseline });
    }
    const initialFlow = host.querySelector('[aria-label="賽制階段流程"]')?.textContent;
    await openTemplatePanel();
    expect(host.querySelector('[aria-label="更換範本"] button[aria-pressed="true"]')).toBeNull();
    await clickTile('預賽分組雙敗＋決賽單敗');
    let dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('會取代目前的賽制設定。');
    await click('取消', dialog);
    await click('清空');
    dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('會清除目前的賽制設定。');
    await click('取消', dialog);
    await flushSave();
    expect(host.querySelector('[aria-label="賽制階段流程"]')?.textContent).toBe(initialFlow);
    expect(save).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    await click('清空');
    await click('清空賽制', host.querySelector('[role="dialog"]')!);
    expect(clear).toHaveBeenCalledExactlyOnceWith({
      tournamentId, divisionId, confirm: { revision: edited ? 5 : 3, clearedMatchCount: 0, clearedDrawStageIds: [] },
    });
  });

  it.each([false, true])('uses only the server impact confirmation for a saved draw (conflict: %s)', async (conflict) => {
    const impact = { revision: 3, clearedMatchCount: 8, clearedDrawStageIds: [stageIds[0]] };
    clear.mockResolvedValueOnce({ status: 'needs_confirmation', impact });
    if (conflict) clear.mockResolvedValueOnce({ status: 'conflict', revision: 4, message: '賽制已變更，請重新整理後再試。' });
    mount({ initialStages: stages, baseline: { ...storedBaseline, matchCount: 8, currentDraws: [{ stageId: stageIds[0], version: 1 }] }, divisionName: 'U13' });
    await click('清空');
    expect(clear).toHaveBeenCalledExactlyOnceWith({ tournamentId, divisionId });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('清空 U13 的賽制');
    expect(dialog.textContent).toContain('會清除目前的抽籤（資格賽）');
    expect(dialog.textContent).toContain('會清除目前的賽程');
    expect(dialog.textContent).toContain('清空後需要重新選擇賽制並抽籤。');
    await click('清空賽制', dialog);
    await flushSave();
    expect(clear.mock.calls[1][0]).toEqual({ tournamentId, divisionId, confirm: impact });
    expect(clear).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(conflict ? 2 : 0);
    if (conflict) {
      expect(host.textContent).toContain('賽制已變更');
      expect(refresh).toHaveBeenCalledTimes(1);
    }
  });

  it('requests fresh impact after a client confirmation when the server reports new draws', async () => {
    const impact = { revision: 4, clearedMatchCount: 0, clearedDrawStageIds: [stageIds[0]] };
    clear.mockResolvedValueOnce({ status: 'needs_confirmation', impact });
    mount({ initialStages: stages, baseline: storedBaseline });
    await click('清空');
    const simpleDialog = host.querySelector('[role="dialog"]')!;
    expect(simpleDialog.textContent).toContain('會清除目前的賽制設定。');
    await click('清空賽制', simpleDialog);
    const impactDialog = host.querySelector('[role="dialog"]')!;
    expect(impactDialog.textContent).toContain('會清除目前的抽籤（資格賽）');
    expect(impactDialog.textContent).not.toContain('會清除目前的賽制設定。');
    expect(clear).toHaveBeenCalledTimes(1);
    await click('清空賽制', impactDialog);
    expect(clear.mock.calls[1][0]).toEqual({ tournamentId, divisionId, confirm: impact });
  });

  it('uses the existing server confirmation for replacing a plan with a draw', async () => {
    const impact = { revision: 3, clearedMatchCount: 0, clearedDrawStageIds: [stageIds[0]] };
    save.mockResolvedValueOnce({ status: 'needs_confirmation', impact });
    mount({ initialStages: stages, baseline: { ...storedBaseline, currentDraws: [{ stageId: stageIds[0], version: 1 }] } });
    await openTemplatePanel();
    await clickTile('預賽分組雙敗＋決賽單敗');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await flushSave();
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('會清除目前的抽籤（資格賽）');
    await act(async () => { dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await click('清除並修改', dialog);
    expect(save.mock.calls[1][0].confirm).toEqual(impact);
    expect(clear).not.toHaveBeenCalled();
  });

  it('disables clearing and changing the template when published', async () => {
    mount({ initialStages: stages, baseline: storedBaseline, isPublished: true });
    expect(getButton('清空').disabled).toBe(true);
    await click('套用賽制');
    expect(getButton('更換範本').disabled).toBe(true);
    expect(clear).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'has_stages', message: '此組別已有階段，無法儲存待套用範本。' },
    { status: 'conflict', revision: 4, message: '賽制已變更，請重新整理後再試。' },
    { status: 'locked', reason: 'locked', message: '賽制已鎖定，無法變更。' },
    { status: 'invalid', message: '賽制資料無效。' },
    { status: 'error', code: 'unavailable', message: '無法儲存待套用範本。' },
  ] satisfies Awaited<ReturnType<NonNullable<StagePlanEditorProps['setPendingTemplateAction']>>>[])('shows the pending write failure %j without inventing a preview', async (result) => {
    setPending.mockResolvedValueOnce(result);
    mount({ rosterCount: 0 });
    await clickTile('預賽分組循環＋決賽單敗');
    expect(host.textContent).toContain(result.message);
    expect(host.querySelectorAll('[data-stage-card]')).toHaveLength(0);
    expect(setPending).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });
});
