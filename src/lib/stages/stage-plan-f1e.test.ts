// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StagePlanEditor, type StagePlanEditorProps } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { saveStagePlan } from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { stagePlanSessionKey } from '@/app/(app)/t/[id]/stages/stage-plan-session';
import type { ByeRule, PairingRule } from '@/lib/engine';
import { defaultStageConfig, readStageConfig, toStoredConfig } from './config';
import { applyPlanPairingRules } from './plan-pairing-rules';
import { buildStagePlanPreview, type StagePlanDraft, type StagePlanItem } from './stage-plan';

const { push, repository } = vi.hoisted(() => ({
  push: vi.fn(),
  repository: {
    readPlanRevision: vi.fn(),
    readPlanDivisionSnapshot: vi.fn(),
    replaceStagePlan: vi.fn(),
  },
}));
// This initializer identifies only StageInlineEditor's expansion state in the timing test.
const delayedAdvanced = vi.hoisted(() => ({
  initial: () => false,
  open: undefined as (() => void) | undefined,
}));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState(initial: unknown) {
      const [value, dispatch] = react.useState(initial);
      if (initial !== delayedAdvanced.initial) return [value, dispatch];
      return [value, (next: unknown) => {
        if (next === true) delayedAdvanced.open = () => dispatch(next);
        else dispatch(next);
      }];
    },
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({}));
vi.mock('@/lib/stages/plan-autosave-repository', () => repository);
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: async () => ({ id: tournamentId }),
  listDivisionTargets: async () => [{ id: divisionId }],
}));

const tournamentId = '00000000-0000-4000-8000-000000000001';
const divisionId = '00000000-0000-4000-8000-000000000002';
const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000003'];
const sessionKey = stagePlanSessionKey(tournamentId, divisionId);
const finalNotice = '決賽有待修正的設定';

function plan(perGroup = 3, byeRule: ByeRule | undefined = 'draw', pairingRule: PairingRule = 'draw-v1'): StagePlanItem[] {
  const opening = { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: perGroup * 4 };
  const final = { ...defaultStageConfig('single_elim'), pairingRule };
  if (byeRule !== undefined) final.byeRule = byeRule;
  return [
    { clientKey: ids[0], existingStageId: ids[0], name: '預賽', config: opening },
    { clientKey: ids[1], existingStageId: ids[1], name: '決賽', config: final },
  ];
}

function eightTeamPlan() {
  const stages = plan(2);
  delete stages[1].config.byeRule;
  return stages;
}

function baseline(stages: readonly StagePlanItem[], revision = 5, rosterCount = 16): PlanBaseline {
  return {
    revision, rosterCount, matchCount: 0, currentDraws: [],
    stages: stages.map(({ existingStageId, name, config }, index) => ({
      id: existingStageId ?? ids[index], order: index + 1, name, format: config.format,
      config: readStageConfig(toStoredConfig(config), config.format),
    })),
  };
}

let host: HTMLDivElement;
let root: Root;
let sidebar: HTMLAnchorElement;
let stored: PlanBaseline;
let save: ReturnType<typeof vi.fn<typeof saveStagePlan>>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.resetAllMocks();
  sessionStorage.clear();
  host = document.createElement('div');
  sidebar = document.createElement('a');
  sidebar.href = '/other-division';
  document.body.append(sidebar, host);
  root = createRoot(host);
  stored = baseline(plan());
  save = vi.fn(saveStagePlan);
  repository.readPlanRevision.mockImplementation(async () => stored.revision);
  repository.readPlanDivisionSnapshot.mockImplementation(async () => ({
    ...stored, published: false, startedCount: 0,
    stages: stored.stages.map((stage) => ({ ...stage, rawConfig: toStoredConfig(stage.config) })),
  }));
  repository.replaceStagePlan.mockImplementation(async (_t, _d, revision: number, draft: StagePlanDraft) => {
    stored = baseline(draft.stages, revision + 1, stored.rosterCount);
    return { ok: true, revision: stored.revision, stageCount: stored.stages.length };
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  sidebar.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(props: Partial<StagePlanEditorProps> = {}, key?: string) {
  act(() => root.render(createElement(StagePlanEditor, {
    key, tournamentId, divisionId, divisionName: '公開組', locked: false,
    baseline: stored, expectedRevision: stored.revision, rosterCount: stored.rosterCount,
    initialStages: stored.stages.map(({ id, name, config }) => ({ clientKey: id, existingStageId: id, name, config })),
    autosaveAction: save,
    ...props,
  })));
}

function button(label: string, within: ParentNode = host) {
  const item = [...within.querySelectorAll('button')].find((candidate) =>
    (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === label);
  expect(item, label).toBeDefined();
  return item!;
}

function click(element: HTMLElement) {
  return act(async () => element.click());
}

function press(label: string, within?: ParentNode) {
  return click(button(label, within));
}

function tick(ms = 500) {
  return act(async () => vi.advanceTimersByTimeAsync(ms));
}

function group(label: string) {
  const item = host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  expect(item, label).not.toBeNull();
  return item!;
}

function card(index: number) {
  const item = host.querySelectorAll<HTMLButtonElement>('[data-stage-card] button[aria-label^="階段 "]')[index];
  expect(item, `stage ${index + 1}`).toBeDefined();
  return item;
}

function selection() {
  return host.querySelector<HTMLInputElement>('input[aria-label="階段名稱"]')?.value;
}

function assertAdvanced(open: boolean) {
  expect(group('進階設定').querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe(String(open));
}

function toggleAdvanced() {
  return click(group('進階設定').querySelector<HTMLButtonElement>('button[aria-expanded]')!);
}

function alerts(within: ParentNode = host) {
  return [...within.querySelectorAll('[role="alert"]')].map((item) => item.textContent?.trim());
}

function notices() {
  return alerts().filter((message) => message?.endsWith('有待修正的設定'));
}

function fieldsetAlerts() {
  const main = host.querySelectorAll('fieldset');
  const fieldset = [...main].find((item) => item.nextElementSibling?.getAttribute('aria-label') === '進階設定');
  expect(fieldset).toBeDefined();
  return [...fieldset!.querySelectorAll(':scope > p[role="alert"]')].map((item) => item.textContent?.trim());
}

function configError(stages: StagePlanItem[], index: number, field: string, rosterCount = stored.rosterCount) {
  const item = buildStagePlanPreview(applyPlanPairingRules({
    divisionId, expectedRevision: stored.revision, stages,
  }, stored.stages, rosterCount), rosterCount).errors.find(
    (error) => error.clientKey === stages[index].clientKey && error.field === field,
  );
  expect(item, field).toBeDefined();
  return item!.message;
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function enter(input: HTMLInputElement) {
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
}

function numberField(suffix: string) {
  const item = host.querySelector<HTMLInputElement>(`input[type="number"][id$="-${suffix}"]`);
  expect(item, suffix).not.toBeNull();
  return item!;
}

function advance(perGroup: '2' | '3') {
  return press(perGroup, group('每組晉級'));
}

async function changeSource(change: 'one' | 'unequal' | 'swiss') {
  if (change === 'one') {
    const field = numberField('groupCount');
    type(field, '1');
    enter(field);
  } else if (change === 'unequal') {
    await press('自訂', group('每組晉級'));
    await press('各組分別設定');
    const field = host.querySelector<HTMLInputElement>('input[aria-label="A 組晉級隊數"]');
    expect(field).not.toBeNull();
    type(field!, '2');
    enter(field!);
  } else {
    const field = host.querySelector<HTMLSelectElement>('select[id$="-format"]')!;
    act(() => {
      field.value = 'swiss';
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
}

function session(stages: StagePlanItem[], base: PlanBaseline | null = stored) {
  sessionStorage.setItem(sessionKey, JSON.stringify({
    draft: { divisionId, expectedRevision: stored.revision, stages },
    ...(base === null ? {} : { baseline: base }),
  }));
}

function dialog() {
  const item = host.querySelector<HTMLElement>('[role="dialog"]');
  expect(item).not.toBeNull();
  return item!;
}

async function confirmDelete() {
  await press('刪除階段');
  await click([...dialog().querySelectorAll('button')].at(-1)!);
}

function delayedEightTeamSave() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  save.mockImplementationOnce(async (input) => {
    const result = await saveStagePlan(input);
    await held;
    return result;
  });
  return () => act(async () => release());
}

async function queueReturnToTwelve() {
  await advance('2');
  await tick();
  expect(save).toHaveBeenCalledTimes(1);
  expect(stored.stages[1].config).not.toHaveProperty('byeRule');
  await advance('3');
  await tick();
  expect(save).toHaveBeenCalledTimes(1);
  expect(notices()).toEqual([]);
  await press('收起');
  expect(selection()).toBeUndefined();
}

describe('F1e red', () => {
  it.each(['one', 'unequal', 'swiss', 'malformed'] as const)('shows the hidden pairing error for %s exactly once', async (source) => {
    const stages = plan();
    if (source === 'malformed') {
      stages[0].config.groupAdvanceCounts = [3, 3, 3];
      stored = baseline(stages);
    }
    mount({ initialSelectedStageId: ids[0] });
    if (source !== 'malformed') {
      await changeSource(source);
      if (source === 'one') stages[0].config.groupCount = 1;
      if (source === 'unequal') stages[0].config = { ...stages[0].config, advanceCount: 11, groupAdvanceCounts: [2, 3, 3, 3] };
      if (source === 'swiss') stages[0].config = { ...defaultStageConfig('swiss'), advanceCount: 12 };
    }
    const message = configError(stages, 1, 'pairingRule');
    await click(card(1));
    expect(selection()).toBe('決賽');
    assertAdvanced(false);
    const expected = source === 'malformed' ? [message, '預賽有待修正的設定'] : [message];
    if (source === 'malformed') expect(configError(stages, 0, 'groupAdvanceCounts')).toBeTruthy();
    expect(fieldsetAlerts()).toEqual(expected);
    await toggleAdvanced();
    expect(alerts().filter((text) => text === message)).toEqual([message]);
  });

  it('opens the Swiss ranking field at its dedicated error location', () => {
    const [stage] = plan();
    // Live fixtures can exercise errors normalized away by the stored reader.
    stage.config = { ...defaultStageConfig('swiss'), tiebreakRule: 'h2h-ratio-v1' };
    mount({ initialStages: [stage], initialSelectedStageId: ids[0] });
    const message = configError([stage], 0, 'tiebreakRule');
    assertAdvanced(true);
    expect(alerts()).toEqual([message]);
    expect(alerts(group('進階設定'))).toEqual([message]);
  });

  it('shows the group advance error when neither existing control is applicable', () => {
    const stages = plan();
    // The reader accepts a legacy count list that the current writer would omit.
    stages[0].config = readStageConfig({ ...stages[0].config, groupCount: 1, groupAdvanceCounts: [12] }, 'round_robin');
    stored = baseline(stages);
    mount({ initialSelectedStageId: ids[0], initialStages: stages });
    expect(fieldsetAlerts()).toEqual([configError(stages, 0, 'groupAdvanceCounts'), finalNotice]);
    assertAdvanced(false);
  });

  it('opens the bye error once until a committed valid frame, then saves an explicit choice', async () => {
    stored = baseline(eightTeamPlan());
    mount({ initialSelectedStageId: ids[0] });
    await advance('3');
    await click(card(1));
    const message = configError(plan(3).map((stage, index) =>
      index === 0 ? stage : eightTeamPlan()[1]), 1, 'byeRule');
    assertAdvanced(true);
    const options = group('輪空處理');
    for (const label of ['隨機抽籤', '擇優遞補']) {
      expect(button(label, options).disabled).toBe(false);
      expect(button(label, options).getAttribute('aria-pressed')).toBe('false');
    }
    expect(alerts().filter((text) => text === message)).toEqual([message]);
    expect(alerts(group('進階設定'))).toContain(message);
    await toggleAdvanced();
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([message]);
    expect(alerts(group('進階設定'))).toEqual([]);
    mount({ initialSelectedStageId: ids[0], baseline: structuredClone(stored) });
    assertAdvanced(false);
    expect(alerts()).toEqual([message]);
    await click(card(0));
    await click(card(1));
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([message]);
    await click(card(0));
    await advance('2');
    expect(notices()).toEqual([]);
    await advance('3');
    await click(card(1));
    assertAdvanced(true);
    await toggleAdvanced();
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([message]);
    await toggleAdvanced();
    assertAdvanced(true);
    expect(fieldsetAlerts()).toEqual([]);
    expect(alerts(group('進階設定'))).toEqual([message]);
    await press('隨機抽籤', group('輪空處理'));
    expect(fieldsetAlerts()).toEqual([]);
    expect(alerts(group('進階設定'))).toEqual([]);
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored.stages[1].config.byeRule).toBe('draw');
    expect(alerts()).not.toContain(message);
    assertAdvanced(true);
  });

  it('keeps the fallback error before a collapsed advanced error without duplicates', async () => {
    const stages = plan(5);
    stages[1].clientKey = ' ';
    stored = baseline(stages, 5, 24);
    mount({ initialStages: stages, initialSelectedStageId: ids[1] });
    const fallback = configError(stages, 1, 'clientKey');
    const advanced = configError(stages, 1, 'byeRule');

    assertAdvanced(true);
    expect(fieldsetAlerts()).toEqual([fallback]);
    expect(alerts()).toEqual([fallback, advanced]);
    await toggleAdvanced();
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([fallback, advanced]);
    expect(alerts()).toEqual([fallback, advanced]);
    await toggleAdvanced();
    assertAdvanced(true);
    expect(fieldsetAlerts()).toEqual([fallback]);
    expect(alerts(group('進階設定'))).toEqual([advanced]);
    expect(alerts()).toEqual([fallback, advanced]);

    await toggleAdvanced();
    const corrected = [{ ...stages[0], config: { ...stages[0].config, advanceCount: 12 } }, stages[1]];
    mount({ initialStages: corrected });
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([fallback]);
    expect(alerts()).toEqual([fallback]);
  });

  it.each(['one', 'unequal', 'bye'] as const)('keeps the opening selected and shows one notice for %s', async (source) => {
    if (source === 'bye') stored = baseline(eightTeamPlan());
    mount({ initialSelectedStageId: ids[0] });
    const finalCardClass = card(1).className;
    if (source === 'bye') await advance('3');
    else await changeSource(source);
    expect(selection()).toBe('預賽');
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([finalNotice]);
    expect(card(1).className).toBe(finalCardClass);
  });

  it.each(['', '   '])('uses the unnamed-stage fallback for %j', (name) => {
    const stages = plan();
    stages[1].name = name;
    stored = baseline(stages);
    mount({ initialSelectedStageId: ids[0] });
    expect(notices()).toEqual(['未命名階段有待修正的設定']);
  });

  it('orders other-stage notices and removes one only after its final issue disappears', () => {
    const stages = invalidOtherStages();
    mount({ initialStages: stages, initialSelectedStageId: ids[0] });
    expect(notices()).toEqual(['複賽有待修正的設定', finalNotice]);
    const noKeyError = stages.map((stage, i) => i === 1 ? { ...stage, clientKey: ids[2] } : stage);
    expect(configError(stages, 1, 'clientKey')).toBeTruthy();
    expect(configError(noKeyError, 1, 'bufferMinutes')).toBeTruthy();
    mount({ initialStages: noKeyError });
    expect(notices()).toEqual(['複賽有待修正的設定', finalNotice]);
    noKeyError[1] = { ...noKeyError[1], config: middle().config };
    mount({ initialStages: noKeyError });
    expect(notices()).toEqual([finalNotice]);
  });

  it('initially selects the first of two errors even with a saved footer', () => {
    const stages = plan();
    stages[0].config.groupCount = 1;
    stages[0].name = ' ';
    stored = baseline(stages);
    mount();
    expect(selection()).toBe(' ');
    expect(alerts()).toContain(configError(stages, 0, 'name'));
    expect(notices()).toEqual([finalNotice]);
    expect(host.textContent).not.toContain('項待修正');
  });

  it.each(['button', 'card'] as const)('selects once per error period after using the %s to collapse', async (collapse) => {
    stored = baseline(plan(3, 'fill-best-next'));
    mount();
    expect(selection()).toBeUndefined();
    mount({ rosterCount: 15 });
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
    await (collapse === 'button' ? press('收起') : click(card(1)));
    const extra = plan(3, 'fill-best-next');
    extra[0].name = '';
    mount({ rosterCount: 15, initialStages: extra });
    expect(selection()).toBeUndefined();
    mount({ rosterCount: 16 });
    expect(selection()).toBeUndefined();
    mount({ rosterCount: 15 });
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
  });

  it('selects the new error after an eight-team save arrives with the editor closed', async () => {
    const release = delayedEightTeamSave();
    mount({ initialSelectedStageId: ids[0] });
    await queueReturnToTwelve();
    await release();
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('preserves a collapsed advanced field when only the error message changes', async () => {
    const stages = plan(5);
    stored = baseline(stages, 5, 24);
    mount({ initialSelectedStageId: ids[1] });
    assertAdvanced(true);
    const original = configError(stages, 1, 'byeRule');
    expect(alerts()).toContain(original);
    await toggleAdvanced();
    const changed = plan(5, 'fill-best-next');
    const current = configError(changed, 1, 'byeRule');
    expect(current).not.toBe(original);
    mount({ initialStages: changed });
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([current]);
    expect(alerts()).toEqual([current]);
    await toggleAdvanced();
    expect(fieldsetAlerts()).toEqual([]);
    expect(alerts(group('進階設定'))).toEqual([current]);
  });

  it('opens a formerly hidden error when eligible, and opens once for a different field', async () => {
    const hidden = plan(3, 'draw', 'crossover-v1');
    hidden[0].config.groupCount = 1;
    stored = baseline(hidden);
    mount({ initialSelectedStageId: ids[1] });
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([configError(hidden, 1, 'pairingRule')]);
    const visible = plan(3, 'draw', 'crossover-v1');
    mount({ initialStages: visible });
    assertAdvanced(true);
    expect(fieldsetAlerts()).toEqual([]);
    expect(alerts(group('進階設定'))).toContain(configError(visible, 1, 'pairingRule'));
    mount({ initialStages: hidden });
    assertAdvanced(true);
    expect(fieldsetAlerts()).toEqual([configError(hidden, 1, 'pairingRule')]);
    await toggleAdvanced();
    mount({ initialStages: visible });
    assertAdvanced(false);
    const different = plan(3, 'fill-best-next');
    mount({ initialStages: different, rosterCount: 15 });
    assertAdvanced(true);
    expect(alerts(group('進階設定'))).toContain(configError(different, 1, 'byeRule', 15));
  });

  it('handles child remounts and resets memory on a parent remount', async () => {
    stored = baseline(plan(3, 'fill-best-next'), 5, 15);
    mount({ initialSelectedStageId: ids[0] });
    expect(notices()).toEqual([finalNotice]);
    assertAdvanced(false);
    await click(card(1));
    assertAdvanced(true);
    await toggleAdvanced();
    await press('摘要');
    await press('設定');
    expect(selection()).toBe('決賽');
    assertAdvanced(false);
    mount({ initialSelectedStageId: ids[1] }, 'new-editor');
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
  });

  it('defers both selection and advanced opening in the summary', async () => {
    stored = baseline(plan(3, 'fill-best-next'));
    mount();
    await press('摘要');
    mount({ rosterCount: 15 });
    expect(selection()).toBeUndefined();
    await press('設定');
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
  });

  it('uses the restored baseline errors after cancelling structural confirmation', async () => {
    stored = baseline(plan(3, 'fill-best-next'), 5, 15);
    save.mockResolvedValueOnce({
      status: 'needs_confirmation',
      impact: { revision: 5, clearedMatchCount: 8, clearedDrawStageIds: [] },
    });
    mount({ initialSelectedStageId: ids[1] });
    assertAdvanced(true);
    const message = configError(plan(3, 'fill-best-next'), 1, 'byeRule');
    await press('隨機抽籤', group('輪空處理'));
    expect(alerts()).not.toContain(message);
    await toggleAdvanced();
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    assertAdvanced(false);
    expect(dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
    await press('取消', dialog());
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
    expect(alerts(group('進階設定'))).toContain(message);
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('remembers a newly eligible error first presented in an already open panel', async () => {
    stored = baseline(plan(3, 'fill-best-next'));
    mount({ initialSelectedStageId: ids[1] });
    await toggleAdvanced();
    mount({ rosterCount: 15 });
    const message = configError(plan(3, 'fill-best-next'), 1, 'byeRule', 15);
    expect(alerts(group('進階設定'))).toContain(message);
    await toggleAdvanced();
    await click(card(0));
    expect(notices()).toEqual([finalNotice]);
    await click(card(1));
    assertAdvanced(false);
    expect(fieldsetAlerts()).toEqual([message]);
    expect(alerts()).toEqual([message]);
  });

  it.each([undefined, ids[0], ids[1]])('uses the restored errors with initial selection %s', async (initialSelectedStageId) => {
    const draft = plan();
    draft[0].config.groupCount = 1;
    draft[1].clientKey = ids[2];
    session(draft);
    mount({ initialSelectedStageId });
    await tick(0);
    expect(notices()).toEqual([]);
    await press('恢復草稿');
    expect(selection()).toBe(initialSelectedStageId === ids[0] ? '預賽' : '決賽');
    if (initialSelectedStageId === ids[0]) expect(notices()).toEqual([finalNotice]);
    else expect(fieldsetAlerts()).toEqual([configError(draft, 1, 'pairingRule')]);
    await tick();
    expect(save).not.toHaveBeenCalled();
  });

  it('defers the late error in the leave dialog until staying', async () => {
    const release = delayedEightTeamSave();
    mount({ initialSelectedStageId: ids[0] });
    await queueReturnToTwelve();
    await click(sidebar);
    const focus = document.activeElement;
    await release();
    expect(selection()).toBeUndefined();
    expect(dialog().contains(focus)).toBe(true);
    expect(document.activeElement).toBe(focus);
    await press('留在此頁', dialog());
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps other-stage notices through cancellation and removes only the deleted notice', async () => {
    const stages = invalidOtherStages();
    stages[1].clientKey = ids[2];
    // This error is independent of its upstream stage, so it survives deleting 複賽.
    stages[2].config = {
      ...defaultStageConfig('single_elim'), time: { ...stages[2].config.time, bufferMinutes: -1 },
    };
    expect(configError(stages, 2, 'bufferMinutes')).toBeTruthy();
    expect(configError([stages[0], stages[2]], 1, 'bufferMinutes')).toBeTruthy();
    mount({ initialStages: stages, initialSelectedStageId: ids[0] });
    expect(notices()).toEqual(['複賽有待修正的設定', finalNotice]);
    await click(card(1));
    assertAdvanced(true);
    await toggleAdvanced();
    await press('刪除階段');
    await press('取消', dialog());
    assertAdvanced(false);
    expect(notices()).toEqual([finalNotice]);
    await confirmDelete();
    expect(selection()).toBe('預賽');
    expect(notices()).toEqual([finalNotice]);
    await click(card(1));
    await confirmDelete();
    expect(selection()).toBe('預賽');
    expect(notices()).toEqual([]);
    await press('收起');
    // New parent props may replace a clean draft after the delete has saved.
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    const next = plan(3, 'fill-best-next');
    mount({ rosterCount: 15, initialStages: next });
    expect(selection()).toBe('決賽');
    assertAdvanced(true);
  });
});

function middle(): StagePlanItem {
  return {
    clientKey: ids[2], existingStageId: ids[2], name: '複賽',
    config: { ...defaultStageConfig('round_robin'), advanceCount: 8 },
  };
}

function invalidOtherStages(): StagePlanItem[] {
  const [opening, final] = plan();
  return [opening, {
    ...middle(), clientKey: ' ', config: { ...middle().config, time: { ...middle().config.time, bufferMinutes: -1 } },
  }, final];
}

describe('F1e regression', () => {
  it('keeps F1c discarding an in-flight draft at one request and one navigation', async () => {
    const release = delayedEightTeamSave();
    mount({ initialSelectedStageId: ids[0] });
    await queueReturnToTwelve();
    await click(sidebar);
    await release();
    expect(selection()).toBeUndefined();
    await press('捨棄草稿並離開', dialog());
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(selection()).toBeUndefined();
    expect(push).toHaveBeenCalledExactlyOnceWith('/other-division');
  });

  it.each([ids[1], 'unknown'])('keeps the initial deep-link selection for %s', (initialSelectedStageId) => {
    mount({ initialSelectedStageId });
    expect(selection()).toBe(initialSelectedStageId === ids[1] ? '決賽' : '預賽');
    assertAdvanced(false);
    expect(notices()).toEqual([]);
  });

  it.each(['mismatch', 'legacy', 'discard'] as const)('preserves the current plan when the stored draft is %s', async (kind) => {
    const bad = plan();
    bad[0].config.groupCount = 1;
    const old = plan();
    old[0].name = '舊預賽';
    session(bad, kind === 'legacy' ? null : kind === 'mismatch' ? baseline(old) : stored);
    mount({ initialSelectedStageId: ids[1] });
    await tick(0);
    if (kind !== 'discard') {
      await press('恢復草稿');
      expect(dialog().textContent).toContain('無法恢復草稿');
      expect([...dialog().querySelectorAll('button')].map((item) => item.textContent)).not.toContain('恢復草稿');
    }
    await press('丟棄本機草稿');
    await tick(1000);
    expect(selection()).toBe('決賽');
    assertAdvanced(false);
    expect(alerts()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(sessionKey)).toBeNull();
  });

  it('keeps the one visible name error in its original location', () => {
    const [stage] = plan();
    stage.name = '';
    stored = baseline([stage]);
    mount({ initialSelectedStageId: ids[0] });
    const message = configError([stage], 0, 'name');
    expect(alerts()).toEqual([message]);
    expect(fieldsetAlerts()).toEqual([]);
    assertAdvanced(false);
  });

  it.each([[3, 3, 3], [2, 3, 3]])('keeps visible group advance errors at the existing control or per-group row (%j)', (...counts) => {
    const stages = plan();
    stages[0].config.groupAdvanceCounts = counts;
    stored = baseline(stages);
    mount({ initialSelectedStageId: ids[0] });
    const message = configError(stages, 0, 'groupAdvanceCounts');
    expect(alerts().filter((alert) => alert === message)).toEqual([message]);
    expect(fieldsetAlerts()).not.toContain(message);
  });

  it('keeps the existing defaults with valid data and only whole-plan errors', () => {
    mount();
    expect(selection()).toBeUndefined();
    mount({ rosterCountUnknown: true });
    expect(selection()).toBeUndefined();
    expect(notices()).toEqual([]);
    expect(host.querySelector('[aria-label="進階設定"]')).toBeNull();
  });

  it('keeps an invalid action count in the footer after the stage is collapsed', async () => {
    save.mockResolvedValueOnce({ status: 'invalid', issueCount: 3 });
    mount({ initialSelectedStageId: ids[0] });
    type(host.querySelector<HTMLInputElement>('input[aria-label="階段名稱"]')!, '新預賽');
    await press('收起');
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(host.querySelector('footer')?.textContent).toContain('3 項待修正');
    expect(selection()).toBeUndefined();
    expect(notices()).toEqual([]);
  });

  it('keeps uncommitted and rejected numeric input from changing the draft or scheduling save', async () => {
    mount({ initialSelectedStageId: ids[0] });
    const field = numberField('groupCount');
    type(field, '1');
    await tick();
    expect(notices()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    type(field, '0');
    enter(field);
    await tick();
    expect(field.value).toBe('4');
    assertAdvanced(false);
    expect(notices()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['saved', 'unsaved'] as const)('keeps F1d twelve-to-eight rules when %s', async (route) => {
    mount({ initialSelectedStageId: ids[0] });
    await advance('2');
    if (route === 'saved') {
      await tick();
      expect(save).toHaveBeenCalledTimes(1);
      expect(stored.stages[1].config).not.toHaveProperty('byeRule');
    } else {
      await advance('3');
      await tick();
      expect(save).not.toHaveBeenCalled();
      expect(stored.stages[1].config.byeRule).toBe('draw');
    }
    expect(notices()).toEqual([]);
    await click(card(1));
    assertAdvanced(false);
    await toggleAdvanced();
    if (route === 'saved') expect(host.querySelector('[aria-label="輪空處理"]')).toBeNull();
    else expect(button('隨機抽籤', group('輪空處理')).getAttribute('aria-pressed')).toBe('true');
  });

  it.each(['stay', 'discard'])('keeps F1c request timing without an in-flight save when choosing %s', async (decision) => {
    mount({ initialSelectedStageId: ids[0] });
    type(host.querySelector<HTMLInputElement>('input[aria-label="階段名稱"]')!, '新預賽');
    await click(sidebar);
    await tick(1000);
    expect(save).not.toHaveBeenCalled();
    await press(decision === 'stay' ? '留在此頁' : '捨棄草稿並離開', dialog());
    await tick(499);
    expect(save).not.toHaveBeenCalled();
    await tick(1);
    expect(save).toHaveBeenCalledTimes(decision === 'stay' ? 1 : 0);
    expect(push).toHaveBeenCalledTimes(decision === 'stay' ? 0 : 1);
    expect(notices()).toEqual([]);
  });

  it.each(['cancel', 'failure', 'success'])('keeps the existing single-stage deletion outcome after %s', async (outcome) => {
    const [first] = plan();
    first.name = '';
    stored = baseline([first]);
    const clear = vi.fn<NonNullable<StagePlanEditorProps['clearStagePlanAction']>>().mockResolvedValue(
      outcome === 'failure' ? { status: 'error', code: 'unavailable', message: '無法清空賽制。' } : {
        status: 'cleared', revision: 6, clearedStageCount: 1, clearedMatchCount: 0, clearedDrawStageIds: [],
      },
    );
    mount({ initialSelectedStageId: ids[0], clearStagePlanAction: clear });
    const message = configError([first], 0, 'name');
    expect(alerts()).toContain(message);
    if (outcome === 'cancel') {
      await press('刪除階段');
      await press('取消', dialog());
    } else await confirmDelete();
    expect(clear).toHaveBeenCalledTimes(outcome === 'cancel' ? 0 : 1);
    expect(save).not.toHaveBeenCalled();
    if (outcome === 'success') {
      expect(selection()).toBeUndefined();
      expect(alerts()).not.toContain(message);
    } else {
      expect(selection()).toBe('');
      expect(alerts()).toContain(message);
    }
  });
});

describe('F6 stage errors', () => {
  let scroll: ReturnType<typeof vi.spyOn>;
  let measure: ReturnType<typeof vi.spyOn>;
  let visible: boolean;

  function rect(top = 0, width = 0, height = 0): DOMRect {
    return { x: 0, y: top, top, left: 0, width, height, bottom: top + height, right: width, toJSON: () => ({}) };
  }

  beforeEach(() => {
    visible = false;
    scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1500);
    measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('footer')) return rect(700, 500, 68);
      if (this.matches('[role="alert"]')) {
        return rect(visible ? 650 : this.closest('[aria-label="進階設定"]') ? 720 : 710, 300, 20);
      }
      return rect();
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it.each(['Enter', 'blur', 'option'] as const)('reveals a new current error after %s', async (method) => {
    stored = baseline(plan(), 5, 15);
    mount({ initialSelectedStageId: ids[0] });
    const field = numberField('groupCount');
    if (method === 'option') {
      await press('4', group('每組晉級'));
    } else {
      act(() => field.focus());
      type(field, '6');
      if (method === 'Enter') enter(field);
      act(() => field.blur());
    }
    await tick(50);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 30, behavior: 'instant' });
    expect(save).not.toHaveBeenCalled();
  });

  it('reveals the downstream fallback only on the first selection', async () => {
    mount({ initialSelectedStageId: ids[0] });
    await changeSource('one');
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
    await click(card(1));
    await tick(50);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 30, behavior: 'instant' });
    await click(card(1));
    await click(card(1));
    await tick(50);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('measures the advanced error after expansion and never the temporary fallback', async () => {
    stored = baseline(eightTeamPlan());
    mount({ initialSelectedStageId: ids[0] });
    await advance('3');
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
    await click(card(1));
    assertAdvanced(true);
    await tick(50);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: 'instant' });
    expect(measure.mock.contexts.filter((node: unknown) => node instanceof HTMLElement && node.matches('[role="alert"]')))
      .toEqual([...group('進階設定').querySelectorAll('[role="alert"]')]);
    await toggleAdvanced();
    await toggleAdvanced();
    await tick(50);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('waits beyond two frames when React delays the advanced commit', async () => {
    stored = baseline(eightTeamPlan());
    const initialAdvancedOpen = delayedAdvanced.initial as unknown as boolean;
    mount({ initialSelectedStageId: ids[0], initialAdvancedOpen });
    await advance('3');
    await click(card(1));
    assertAdvanced(false);
    expect(fieldsetAlerts()).toHaveLength(1);
    expect(delayedAdvanced.open).toBeTypeOf('function');
    mount({ initialSelectedStageId: ids[0], initialAdvancedOpen, divisionName: '更新組名' });
    await tick(70);
    expect(measure.mock.contexts.filter((node: unknown) => node instanceof HTMLElement && node.matches('[role="alert"]')))
      .toEqual([]);
    expect(scroll).not.toHaveBeenCalled();
    act(() => delayedAdvanced.open?.());
    delayedAdvanced.open = undefined;
    assertAdvanced(true);
    await tick(50);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: 'instant' });
  });

  it('does not reveal initial errors, refresh, or the same field with new text', async () => {
    const stages = plan(5);
    stored = baseline(stages, 5, 24);
    mount({ initialSelectedStageId: ids[0] });
    await click(card(1));
    await toggleAdvanced();
    mount({ initialStages: plan(5, 'fill-best-next') });
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('does not reveal an uncommitted or rejected numeric edit', async () => {
    mount({ initialSelectedStageId: ids[0] });
    const input = numberField('groupCount');
    type(input, '1');
    await tick(50);
    type(input, '0');
    enter(input);
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('drops a downstream error cleared before selecting its stage', async () => {
    stored = baseline(eightTeamPlan());
    mount({ initialSelectedStageId: ids[0] });
    await advance('3');
    await advance('2');
    await click(card(1));
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('abandons an edit batched with a changed server snapshot', async () => {
    mount({ initialSelectedStageId: ids[0] });
    const input = numberField('groupCount');
    type(input, '1');
    act(() => {
      enter(input);
      mount({ expectedRevision: 6 });
    });
    await click(card(1));
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('abandons a stage reveal on hand scroll and never retries it', async () => {
    mount({ initialSelectedStageId: ids[0] });
    await changeSource('one');
    await click(card(1));
    window.dispatchEvent(new WheelEvent('wheel'));
    await tick(50);
    await click(card(1));
    await click(card(1));
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('consumes a visible error and cancels a later pending reveal on step unmount', async () => {
    visible = true;
    mount({ initialSelectedStageId: ids[0] });
    await changeSource('one');
    await click(card(1));
    await tick(50);
    visible = false;
    await click(card(1));
    await click(card(1));
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
    const name = host.querySelector<HTMLInputElement>('input[aria-label="階段名稱"]')!;
    type(name, '');
    act(() => root.render(null));
    await tick(50);
    expect(scroll).not.toHaveBeenCalled();
  });
});
