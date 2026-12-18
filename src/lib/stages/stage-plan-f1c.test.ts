// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StagePlanEditor, type StagePlanEditorProps } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import type { SaveStagePlanResult, saveStagePlan } from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { stagePlanSessionKey } from '@/app/(app)/t/[id]/stages/stage-plan-session';
import { clearStagePlan } from '@/app/(app)/t/[id]/stages/template-flow-actions';
import { defaultStageConfig, toStoredConfig } from './config';
import type { StageConfig } from '@/lib/engine';
import type { StagePlanDraft } from './stage-plan';

const { push, refresh, readRevision, readSnapshot, clearStored } = vi.hoisted(() => ({
  push: vi.fn(), refresh: vi.fn(), readRevision: vi.fn(), readSnapshot: vi.fn(), clearStored: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({}));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: async () => ({ id: tournamentId }),
  listDivisionTargets: async () => [{ id: divisionId }],
}));
vi.mock('@/lib/stages/plan-autosave-repository', () => ({
  readPlanRevision: readRevision, readPlanDivisionSnapshot: readSnapshot,
}));
vi.mock('@/lib/stages/template-flow-repository', () => ({
  clearStoredStagePlan: clearStored,
  templateFlowDatabaseFailure: () => ({ ok: false, code: 'unavailable' }),
}));

const tournamentId = '00000000-0000-4000-8000-000000000001';
const divisionId = '00000000-0000-4000-8000-000000000002';
const firstId = '10000000-0000-4000-8000-000000000001';
const finalId = '10000000-0000-4000-8000-000000000002';
const key = stagePlanSessionKey(tournamentId, divisionId);
const leaveTitle = '離開未儲存的階段規劃？';
const discard = '捨棄草稿並離開';
const stay = '留在此頁';
const clearLabel = '清空賽制';

const opening = (overrides: Partial<StageConfig> = {}): StageConfig => ({
  ...defaultStageConfig('round_robin'), ...overrides,
});
const final = (): StageConfig => ({
  ...defaultStageConfig('single_elim'), placementScope: 4, tieMode: 'playoff',
});

function baseline(configs: StageConfig[] = [opening()], matchCount = 0, draw = false): PlanBaseline {
  return {
    revision: 3, rosterCount: 32, matchCount,
    currentDraws: draw ? [{ stageId: firstId, version: 1 }] : [],
    stages: configs.map((config, index) => ({
      id: index === 0 ? firstId : finalId, order: index + 1, name: index === 0 ? '預賽' : '決賽',
      config, format: config.format,
    })),
  };
}

function saved(input: Parameters<typeof saveStagePlan>[0]): SaveStagePlanResult {
  return {
    status: 'saved',
    baseline: {
      ...input.baseline, revision: input.baseline.revision + 1,
      stages: input.draft.stages.map((item, index) => ({
        id: item.existingStageId ?? (index === 0 ? firstId : finalId),
        order: index + 1, name: item.name, config: item.config, format: item.config.format,
      })),
    },
    clearedDrawStageIds: [], clearedMatchCount: 0,
  };
}

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let host: HTMLDivElement;
let root: Root;
let save: ReturnType<typeof vi.fn<typeof saveStagePlan>>;
let clear: ReturnType<typeof vi.fn<typeof clearStagePlan>>;
let sidebar: HTMLAnchorElement;
let current: PlanBaseline;
let metadata: StagePlanEditorProps['quickSetup'];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
  host = document.createElement('div');
  sidebar = document.createElement('a');
  sidebar.href = '/next';
  document.body.append(sidebar, host);
  root = createRoot(host);
  save = vi.fn(async (input) => saved(input));
  clear = vi.fn(clearStagePlan);
  metadata = undefined;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  sidebar.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(state: PlanBaseline = baseline(), props: Partial<StagePlanEditorProps> = {}) {
  act(() => root.render(createElement(StagePlanEditor, {
    tournamentId, divisionId, divisionName: '公開組', rosterCount: state.rosterCount, locked: false,
    baseline: state, expectedRevision: state.revision, quickSetup: metadata,
    initialSelectedStageId: state.stages[0]?.id,
    initialStages: state.stages.map(({ id, name, config }) => ({ clientKey: id, existingStageId: id, name, config })),
    autosaveAction: save, clearStagePlanAction: clear, ...props,
  })));
}

function server(state: PlanBaseline) {
  current = state;
  readRevision.mockImplementation(async () => current.revision);
  readSnapshot.mockImplementation(async () => ({
    ...current, published: false, startedCount: 0,
    stages: current.stages.map((stage) => ({ ...stage, rawConfig: toStoredConfig(stage.config) })),
  }));
  clearStored.mockImplementation(async () => {
    const previous = current;
    current = { ...current, revision: current.revision + 1, stages: [], matchCount: 0, currentDraws: [] };
    if (metadata) metadata = { ...metadata, templateId: null, appliedTeamCount: null };
    return {
      ok: true, revision: current.revision, clearedStageCount: previous.stages.length,
      clearedMatchCount: previous.matchCount, clearedDrawStageIds: previous.currentDraws.map((draw) => draw.stageId),
    };
  });
}

function dialog() {
  const result = host.querySelector<HTMLElement>('[role="dialog"]');
  expect(result).not.toBeNull();
  return result!;
}

function button(label: string, parent: ParentNode = host) {
  const result = [...parent.querySelectorAll('button')]
    .find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label);
  expect(result, label).toBeDefined();
  return result!;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function tick(ms = 500) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function keydown(element: Element, pressed: string) {
  act(() => element.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true })));
}

function input(field: string) {
  const result = host.querySelector<HTMLInputElement>(`input[aria-label="${field}"], input[type="number"][id$="-${field}"]`);
  expect(result, field).not.toBeNull();
  return result!;
}

function rename(name: string) {
  type(input('階段名稱'), name);
}

function openLeave() {
  act(() => sidebar.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
}

function rawDraft() {
  return sessionStorage.getItem(key);
}

function draft(): StagePlanDraft | undefined {
  const raw = rawDraft();
  return raw === null ? undefined : JSON.parse(raw).draft;
}

function background() {
  return dialog().parentElement!.querySelector<HTMLElement>('div[aria-hidden="true"]') ?? dialog().parentElement!;
}

describe('F1c V4 leaving the stage editor', () => {
  it('red: discards a paused pending edit and navigates once', async () => {
    mount();
    rename('草稿');
    openLeave();
    await tick(1000);
    expect(save).toHaveBeenCalledTimes(0);
    await click(button(discard, dialog()));
    expect(save).toHaveBeenCalledTimes(0);
    expect(push).toHaveBeenCalledExactlyOnceWith('/next');
    expect(rawDraft()).toBeNull();
  });

  it.each(['stay', 'X', 'Escape', 'background'])('red: starts a fresh 500 ms debounce after %s', async (dismissal) => {
    mount();
    rename('最新草稿');
    openLeave();
    await tick(1000);
    expect(save).toHaveBeenCalledTimes(0);
    if (dismissal === 'Escape') keydown(dialog(), 'Escape');
    else if (dismissal === 'background') await act(async () => {
      const scrim = background();
      for (const type of ['pointerdown', 'pointerup']) {
        scrim.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
      }
      scrim.click();
    });
    else await click(button(dismissal === 'X' ? '關閉' : stay, dialog()));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await tick(499);
    expect(save).toHaveBeenCalledTimes(0);
    await tick(1);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draft: expect.objectContaining({ stages: [expect.objectContaining({ name: '最新草稿' })] }),
    }));
  });

  const resultCases = [
    ['saved', '已送出的修改已儲存。捨棄後，本機草稿會清除。'],
    ['unchanged', '捨棄後，本機草稿會清除。'],
    ['partial', '已有階段設定儲存。捨棄後，本機草稿會清除。'],
    ['needs_confirmation', '捨棄後，本機草稿會清除。'],
    ['conflict', '內容已於其他分頁更新。捨棄後，本機草稿會清除。'],
    ['invalid', '草稿有待修正的設定。捨棄後，本機草稿會清除。'],
    ['locked', '賽制已鎖定。捨棄後，本機草稿會清除。'],
    ['error', '無法確認這次儲存的結果。捨棄後，本機草稿會清除。'],
    ['reject', '無法確認這次儲存的結果。捨棄後，本機草稿會清除。'],
  ] as const;

  for (const [status, message] of resultCases) {
    for (const queued of ['none', 'timer', 'flag'] as const) {
      it.each(['discard', 'stay'])('red: ' + status + ' / ' + queued + ' / %s', async (decision) => {
        const initial = baseline([opening({ advanceCount: 8 }), final()]);
        const pending = deferred<SaveStagePlanResult>();
        save.mockImplementationOnce(() => pending.promise);
        mount(initial);
        if (status === 'partial') {
          const cards = host.querySelectorAll<HTMLButtonElement>('[data-stage-card] button');
          await click(cards[1]);
          rename('未儲存的決賽');
          await click(cards[0]);
        }
        rename('第一筆');
        await tick();
        if (queued !== 'none') {
          rename('第二筆');
          if (queued === 'flag') await tick();
        }
        openLeave();
        const waiting = dialog();
        expect(waiting.getAttribute('aria-busy')).toBe('true');
        expect(waiting.textContent).toContain('儲存中…');
        expect([...waiting.querySelectorAll('button')].map((item) => item.disabled)).toEqual([true, true, true]);
        expect(push).not.toHaveBeenCalled();
        keydown(waiting, 'Escape');
        await click(background());
        expect(dialog()).toBe(waiting);
        await tick(1000);
        expect(save).toHaveBeenCalledTimes(1);

        const first = save.mock.calls[0][0];
        const serverSaved = saved(first);
        if (serverSaved.status !== 'saved') throw new Error('Fixture save must succeed');
        const partial = { ...initial, revision: 4, stages: [serverSaved.baseline.stages[0], initial.stages[1]] };
        let serverStages = initial.stages;
        if (status === 'partial') serverStages = partial.stages;
        const impact = { revision: 3, clearedMatchCount: 10, clearedDrawStageIds: [] };
        const results = {
          saved: serverSaved, unchanged: { status: 'unchanged', revision: 4 },
          partial: { status: 'partial', baseline: partial, failedStageId: finalId },
          needs_confirmation: { status: 'needs_confirmation', impact },
          conflict: { status: 'conflict', revision: 4 },
          invalid: { status: 'invalid', issueCount: 2 },
          locked: { status: 'locked', reason: 'published' },
          error: { status: 'error', code: 'unavailable' },
        } satisfies Record<Exclude<typeof status, 'reject'>, SaveStagePlanResult>;
        await act(async () => {
          if (status === 'reject') pending.reject(new Error('lost response'));
          else pending.resolve(results[status]);
        });

        const fullySaved = queued === 'none' && (status === 'saved' || status === 'unchanged');
        expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
        expect(dialog().querySelector('h2')?.textContent).toBe(fullySaved ? '階段規劃已儲存' : leaveTitle);
        expect(dialog().querySelector('p')?.textContent).toBe(fullySaved ? undefined : message);
        expect(rawDraft() === null).toBe(fullySaved);
        expect(save).toHaveBeenCalledTimes(1);

        await click(button(decision === 'stay' ? stay : fullySaved ? '離開' : discard, dialog()));
        await tick(499);
        expect(save).toHaveBeenCalledTimes(1);
        await tick(1);
        if (decision === 'discard') {
          expect(push).toHaveBeenCalledExactlyOnceWith('/next');
          expect(rawDraft()).toBeNull();
          expect(save).toHaveBeenCalledTimes(1);
          if (status === 'partial') expect(serverStages.map((stage) => stage.name)).toEqual(['第一筆', '決賽']);
          return;
        }
        expect(push).not.toHaveBeenCalled();
        if (queued !== 'none' && ['saved', 'unchanged', 'invalid'].includes(status)) {
          expect(save).toHaveBeenCalledTimes(2);
          expect(save.mock.calls[1][0]).toMatchObject({
            baseline: status === 'saved' ? serverSaved.baseline : { revision: status === 'unchanged' ? 4 : 3 },
            draft: { stages: [{ name: '第二筆' }, { name: '決賽' }] },
          });
        } else {
          expect(save).toHaveBeenCalledTimes(1);
        }
        if (status === 'needs_confirmation' && queued === 'none') {
          expect(dialog().textContent).not.toContain(leaveTitle);
        }
        if (status === 'needs_confirmation' && queued !== 'none') {
          expect(host.querySelector('[role="dialog"]')).toBeNull();
          await click(button('儲存並確認修改'));
          expect(save).toHaveBeenCalledTimes(2);
          expect(save.mock.calls[1][0]).not.toHaveProperty('confirm');
          expect(save.mock.calls[1][0].draft.stages[0].name).toBe('第二筆');
        }
        if (status === 'partial') {
          expect(draft()?.stages[0].name).toBe(queued === 'none' ? '第一筆' : '第二筆');
          await click(button('重試'));
          expect(save.mock.calls[1][0].baseline).toEqual(partial);
        }
        if (status === 'error' || status === 'reject') expect(button('重試').disabled).toBe(false);
        if (status === 'conflict') expect(button('重新整理').disabled).toBe(false);
      });
    }
  }

  it('green: an invalid draft can be discarded without saving', async () => {
    mount(baseline([defaultStageConfig('group_double_elim')]));
    rename('草稿');
    openLeave();
    await tick(1000);
    await click(button(discard, dialog()));
    expect(save).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledExactlyOnceWith('/next');
    expect(rawDraft()).toBeNull();
  });

  it('green: staying before the original timer expires eventually saves once', async () => {
    mount();
    rename('草稿');
    openLeave();
    await click(button(stay, dialog()));
    await tick(1000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    expect(rawDraft()).toBeNull();
  });
});

async function openDelete() {
  await click(button('刪除階段'));
}

async function confirmDelete() {
  const first = dialog();
  const primary = [...first.querySelectorAll('button')].at(-1)!;
  await click(primary);
}

function stageCards() {
  return [...host.querySelectorAll('[data-stage-card]')].map((card) => card.textContent);
}

describe('F1c V8 removing the final stage', () => {
  function fixture(scenario: 'plain' | 'template' | 'matches' | 'draw' | 'both') {
    if (scenario === 'template') {
      metadata = { divisionId, templateId: 'groups-round-robin-final', estimatedTeamCount: 24, appliedTeamCount: 32 };
    }
    const initial = baseline(
      [opening()], scenario === 'matches' || scenario === 'both' ? 4 : 0,
      scenario === 'draw' || scenario === 'both',
    );
    server(initial);
    return initial;
  }

  function memory() {
    return { current, metadata, cards: stageCards(), draft: rawDraft() };
  }

  function expectEmpty(initial: PlanBaseline, priorSaves = 0) {
    expect(stageCards()).toHaveLength(0);
    expect(rawDraft()).toBeNull();
    expect(button('下一步：產生賽程').disabled).toBe(true);
    expect(host.querySelector('[aria-label="從範本開始"] button:enabled')).not.toBeNull();
    expect(current).toMatchObject({ revision: initial.revision + 1, stages: [], matchCount: 0, currentDraws: [] });
    expect(save).toHaveBeenCalledTimes(priorSaves);
  }

  it.each(['plain', 'template'] as const)('red: awaits the one clear request before removing %s', async (scenario) => {
    const initial = fixture(scenario);
    const pending = deferred<void>();
    clear.mockImplementationOnce(async (input) => {
      await pending.promise;
      return clearStagePlan(input);
    });
    mount(initial);
    rename('目前草稿');
    const cards = stageCards();
    await openDelete();
    await confirmDelete();
    expect(clear).toHaveBeenCalledExactlyOnceWith({
      tournamentId, divisionId, confirm: { revision: 3, clearedMatchCount: 0, clearedDrawStageIds: [] },
    });
    expect(dialog().textContent).toContain('儲存中…');
    expect([...dialog().querySelectorAll('button')].every((item) => item.disabled)).toBe(true);
    expect(stageCards()).toEqual(cards);
    expect(current).toBe(initial);
    await act(async () => pending.resolve());
    expectEmpty(initial);
    if (scenario === 'template') expect(metadata).toMatchObject({
      templateId: null, appliedTeamCount: null, estimatedTeamCount: 24,
    });
  });

  it.each(['plain', 'template', 'matches'] as const)('green: cancelling %s leaves the existing state intact', async (scenario) => {
    const initial = fixture(scenario);
    mount(initial);
    const before = memory();
    await openDelete();
    await click(button('取消', dialog()));
    expect(memory()).toEqual(before);
    expect(clear).not.toHaveBeenCalled();
  });

  for (const scenario of ['matches', 'draw', 'both'] as const) {
    it.each(['cancel', 'confirm'])('red: %s server impact / ' + scenario, async (decision) => {
      const initial = fixture(scenario);
      mount(initial);
      rename('目前草稿');
      const before = memory();
      await openDelete();
      await confirmDelete();
      expect(clear).toHaveBeenCalledTimes(1);
      expect(clearStored).not.toHaveBeenCalled();
      expect(memory()).toEqual(before);
      expect(dialog().textContent).toContain('清空公開組的賽制');
      const response = await clear.mock.results[0].value;
      expect(response?.status).toBe('needs_confirmation');
      if (decision === 'cancel') {
        await click(button('取消', dialog()));
        expect(memory()).toEqual(before);
        expect(clear).toHaveBeenCalledTimes(1);
        expect(clearStored).not.toHaveBeenCalled();
        expect(button('刪除階段').closest('[inert]')).toBeNull();
      } else {
        await click(button(clearLabel, dialog()));
        expect(clear).toHaveBeenCalledTimes(2);
        expect(clear.mock.calls[1][0]).toMatchObject({ confirm: response?.status === 'needs_confirmation' && response.impact });
        expect(clearStored).toHaveBeenCalledTimes(1);
        expectEmpty(initial);
      }
    });
  }

  const failures = [
    { status: 'conflict', revision: 4, message: '賽制已變更，請重新整理後再試。' },
    { status: 'locked', reason: 'locked', message: '賽制已鎖定，無法變更。' },
    { status: 'error', code: 'unavailable', message: '無法清空賽制。' },
    { status: 'invalid', message: '賽制資料無效。' },
    { status: 'reject', message: '無法清空賽制，請稍後再試。' },
  ] as const;

  for (const phase of ['first', 'second']) {
    it.each(failures)('red: preserves the stage on ' + phase + ' layer $status', async (result) => {
      const initial = fixture(phase === 'first' ? 'plain' : 'both');
      if (phase === 'second') clear.mockImplementationOnce(clearStagePlan);
      clear.mockImplementationOnce(async () => {
        if (result.status === 'reject') throw new Error('request failed');
        return result;
      });
      mount(initial);
      rename('目前草稿');
      const before = memory();
      await openDelete();
      await confirmDelete();
      if (phase === 'second') await click(button(clearLabel, dialog()));
      expect(memory()).toEqual(before);
      expect(host.textContent).toContain(result.message);
      expect(refresh).not.toHaveBeenCalled();
      await tick(1000);
      expect(clear).toHaveBeenCalledTimes(phase === 'first' ? 1 : 2);
      expect(clearStored).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it('red: retains the local stage until reload after losing the ' + phase + ' response', async () => {
      const initial = fixture(phase === 'first' ? 'plain' : 'both');
      if (phase === 'second') clear.mockImplementationOnce(clearStagePlan);
      clear.mockImplementationOnce(async (input) => {
        expect(await clearStagePlan(input)).toMatchObject({ status: 'cleared' });
        throw new Error('response lost after write');
      });
      mount(initial);
      const cards = stageCards();
      await openDelete();
      await confirmDelete();
      if (phase === 'second') await click(button(clearLabel, dialog()));
      expect(stageCards()).toEqual(cards);
      expect(current.stages).toHaveLength(0);
      expect(clearStored).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain('無法清空賽制，請稍後再試。');
      mount(current);
      expect(stageCards()).toHaveLength(0);
    });
  }

  function mountLocal(initial: PlanBaseline) {
    mount(initial, {
      initialSelectedStageId: 'local',
      initialStages: [{ clientKey: 'local', existingStageId: null, name: '本機階段', config: opening() }],
    });
    rename('本機草稿');
  }

  it.each(['stored', 'new saved', 'new uncertain'])('red: waits for an ordinary save / %s', async (caseName) => {
    const initial = baseline(caseName === 'stored' ? [opening()] : []);
    server(initial);
    const pending = deferred<SaveStagePlanResult>();
    save.mockImplementationOnce(() => pending.promise);
    if (caseName === 'stored') {
      mount(initial);
      rename('一般儲存');
    } else {
      mountLocal(initial);
    }
    await tick();
    await openDelete();
    expect(save).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain('儲存中…');
    expect([...dialog().querySelectorAll('button')].every((item) => item.disabled)).toBe(true);
    expect(stageCards()).toHaveLength(1);
    if (caseName === 'new uncertain') {
      await act(async () => pending.reject(new Error('new stage response lost')));
      expect(stageCards()).toHaveLength(1);
      expect(host.textContent).toContain('無法確認階段是否已儲存。請重試儲存或重新整理。');
      expect(clear).not.toHaveBeenCalled();
      return;
    }
    const result = saved(save.mock.calls[0][0]);
    if (result.status !== 'saved') throw new Error('Fixture save must succeed');
    current = result.baseline;
    await act(async () => pending.resolve(result));
    expect(clear).not.toHaveBeenCalled();
    expect(button(clearLabel, dialog()).disabled).toBe(false);
    await click(button(clearLabel, dialog()));
    expect(clear.mock.calls[0][0].confirm?.revision).toBe(4);
    expectEmpty(result.baseline, 1);
  });

  it.each(['confirm', 'cancel'])('red: %s deleting a purely local stage before the first save', async (decision) => {
    const initial = baseline([]);
    server(initial);
    mountLocal(initial);
    await openDelete();
    await tick(1000);
    expect(save).not.toHaveBeenCalled();
    if (decision === 'confirm') {
      await confirmDelete();
      await tick(1000);
      expect(stageCards()).toHaveLength(0);
      expect(rawDraft()).toBeNull();
      expect(host.textContent).not.toContain('1 項待修正');
      expect(save).not.toHaveBeenCalled();
    } else {
      await click(button('取消', dialog()));
      await tick(499);
      expect(save).not.toHaveBeenCalled();
      await tick(1);
      expect(save).toHaveBeenCalledTimes(1);
    }
    expect(clear).not.toHaveBeenCalled();
    expect(current.revision).toBe(3);
  });

  it.each(['confirm', 'cancel'])('green: original clear entrance / %s', async (decision) => {
    const initial = fixture('both');
    mount(initial);
    await click(button('清空'));
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clearStored).not.toHaveBeenCalled();
    expect(stageCards()).toHaveLength(1);
    await click(button(decision === 'confirm' ? clearLabel : '取消', dialog()));
    if (decision === 'confirm') {
      expect(clearStored).toHaveBeenCalledTimes(1);
      expectEmpty(initial);
    } else {
      expect(clear).toHaveBeenCalledTimes(1);
      expect(clearStored).not.toHaveBeenCalled();
      expect(current).toBe(initial);
      expect(stageCards()).toHaveLength(1);
    }
  });

  it('green: removes only one of two stages through ordinary autosave', async () => {
    mount(baseline([opening({ advanceCount: 8 }), final()]));
    await openDelete();
    await confirmDelete();
    await tick();
    expect(clear).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages.map((item) => item.name)).toEqual(['決賽']);
  });
});

describe('F1c V12 committing numeric fields', () => {
  const group = opening({ groupCount: 4, advanceCount: 8 });
  const withGroups = opening({ groupCount: 2, groupAdvanceCounts: [3, 5], advanceCount: 8 });
  const ends = opening({ time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 } });
  const timed = opening({ time: { mode: 'timed', minutes: 45, extraEnds: 1, bufferMinutes: 10 } });

  const fields = [
    { name: '分組數', config: group, next: '12', read: (c: StageConfig) => c.groupCount },
    { name: 'roundCount', config: defaultStageConfig('swiss'), next: '12', read: (c: StageConfig) => c.roundCount },
    { name: '晉級總隊數', config: group, next: '12', read: (c: StageConfig) => c.advanceCount, custom: '每組晉級' },
    { name: 'advanceCount', config: opening({ advanceCount: 8 }), next: '12', read: (c: StageConfig) => c.advanceCount },
    { name: 'endsLimit', config: ends, next: '12', read: (c: StageConfig) => c.time.endsLimit },
    { name: 'minutesPerEnd', config: ends, next: '12', read: (c: StageConfig) => c.time.minutesPerEnd },
    { name: '估算時間（分鐘）', config: opening(), next: '12', read: (c: StageConfig) => c.time.minutes },
    { name: '單場時間（分鐘）', config: timed, next: '12', read: (c: StageConfig) => c.time.minutes },
    { name: '自訂目標分數', config: opening({ pointsToWin: 14 }), next: '12', read: (c: StageConfig) => c.pointsToWin },
    { name: 'bufferMinutes', config: opening(), next: '12', read: (c: StageConfig) => c.time.bufferMinutes },
    { name: 'A 組晉級隊數', config: withGroups, next: '12', read: (c: StageConfig) => c.groupAdvanceCounts?.[0] },
  ];

  async function fieldFixture(row: typeof fields[number]) {
    mount(baseline(row.config.advanceCount === null ? [row.config] : [row.config, final()]), {
      initialAdvancedOpen: true,
    });
    if (row.custom) {
      await click(button('自訂', host.querySelector(`[aria-label="${row.custom}"]`)!));
    }
    return input(row.name);
  }

  function commit(field: HTMLInputElement, how: string) {
    if (how === 'Enter') keydown(field, 'Enter');
    act(() => field.blur());
  }

  for (const row of fields) {
    it.each(['blur', 'Enter'])('red: defers ' + row.name + ' until %s', async (how) => {
      const field = await fieldFixture(row);
      const before = stageCards();
      const set = vi.spyOn(Storage.prototype, 'setItem');
      try {
        act(() => field.focus());
        for (const prefix of ['', row.next.slice(0, 1), row.next]) {
          type(field, prefix);
          await tick();
          expect(field.value).toBe(prefix);
          expect(stageCards()).toEqual(before);
          expect(rawDraft()).toBeNull();
          expect(set).not.toHaveBeenCalled();
          expect(save).not.toHaveBeenCalled();
        }
        commit(field, how);
        expect(row.read(draft()!.stages[0].config)).toBe(Number(row.next));
        expect(set).toHaveBeenCalledTimes(1);
        await tick();
        expect(save.mock.calls.length).toBeLessThanOrEqual(1);
      } finally {
        set.mockRestore();
      }
    });

    it.each(['blur', 'Enter'])('red: restores blank ' + row.name + ' on %s', async (how) => {
      const field = await fieldFixture(row);
      const before = stageCards();
      const original = field.value;
      act(() => field.focus());
      type(field, '');
      commit(field, how);
      await tick();
      expect(field.value).toBe(original);
      expect(stageCards()).toEqual(before);
      expect(rawDraft()).toBeNull();
      expect(save).not.toHaveBeenCalled();
    });
  }

  it.each([
    ['自訂目標分數', '2.6'], ['估算時間（分鐘）', '2e1'], ['bufferMinutes', '-1'], ['分組數', '33'], ['A 組晉級隊數', '0'],
  ])('red: restores invalid %s = %s', async (name, value) => {
    const field = await fieldFixture(fields.find((row) => row.name === name)!);
    const original = field.value;
    const before = stageCards();
    act(() => field.focus());
    type(field, value);
    commit(field, 'Enter');
    await tick();
    expect(field.value).toBe(original);
    expect(stageCards()).toEqual(before);
    expect(rawDraft()).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  function advancement(matches = 0) {
    mount(baseline([opening({ advanceCount: 8 }), final()], matches));
    const field = input('advanceCount');
    act(() => field.focus());
    return field;
  }

  it.each([0, 4])('red: keeps final placement while typing 24 with %s matches', async (matches) => {
    const field = advancement(matches);
    const cards = stageCards();
    if (matches > 0) {
      save.mockResolvedValueOnce({
        status: 'needs_confirmation',
        impact: { revision: 3, clearedMatchCount: matches, clearedDrawStageIds: [] },
      });
    }
    for (const prefix of ['', '2', '24']) {
      type(field, prefix);
      await tick();
      expect(save).not.toHaveBeenCalled();
      expect(stageCards()).toEqual(cards);
      expect(rawDraft()).toBeNull();
      expect(host.querySelector('[role="dialog"]')).toBeNull();
    }
    commit(field, 'blur');
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages.map((stage) => stage.config)).toMatchObject([
      { advanceCount: 24 }, { placementScope: 4 },
    ]);
    expect(Boolean(host.querySelector('[role="dialog"]'))).toBe(matches > 0);
  });

  it('red: expands 4 groups to 12 while preserving their original advancement counts', async () => {
    mount(baseline([opening({ groupCount: 4, groupAdvanceCounts: [1, 3, 2, 2], advanceCount: 8 }), final()]));
    const field = input('分組數');
    act(() => field.focus());
    for (const prefix of ['', '1', '12']) {
      type(field, prefix);
      await tick();
      const counts = ['A', 'B', 'C', 'D'].map((label) => Number(input(label + ' 組晉級隊數').value));
      expect(counts).toEqual([1, 3, 2, 2]);
      expect(rawDraft()).toBeNull();
      expect(save).not.toHaveBeenCalled();
    }
    commit(field, 'blur');
    expect(draft()?.stages[0].config.groupAdvanceCounts).toEqual([1, 3, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('green: a committed 2 still narrows the final to the top two', async () => {
    const field = advancement();
    type(field, '2');
    commit(field, 'blur');
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages.map((stage) => stage.config)).toMatchObject([
      { advanceCount: 2 }, { placementScope: 2 },
    ]);
  });

  it('green: immediately overwriting blank with 12 keeps the final top four', async () => {
    const field = advancement();
    type(field, '');
    type(field, '12');
    commit(field, 'blur');
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages.map((stage) => stage.config)).toMatchObject([
      { advanceCount: 12 }, { placementScope: 4 },
    ]);
  });

  it('red: clearing then typing 12 leaves the committed advance count at 8 until blur', async () => {
    const field = advancement();
    for (const prefix of ['', '1', '12']) {
      type(field, prefix);
      expect(rawDraft()).toBeNull();
      expect(stageCards()[0]).toContain('8 隊');
    }
    commit(field, 'blur');
    await tick();
    expect(save.mock.calls[0][0].draft.stages.map((stage) => stage.config)).toMatchObject([
      { advanceCount: 12 }, { placementScope: 4 },
    ]);
  });

  it('green: an explicit zero is saved for bufferMinutes', async () => {
    const row = fields.find((entry) => entry.name === 'bufferMinutes')!;
    const field = await fieldFixture(row);
    act(() => field.focus());
    type(field, '0');
    commit(field, 'blur');
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(row.read(save.mock.calls[0][0].draft.stages[0].config)).toBe(0);
  });

  it('green: preset buttons and sliders commit immediately', async () => {
    mount();
    await click(button('11', host.querySelector('[aria-label="目標分數"]')!));
    expect(draft()?.stages[0].config.pointsToWin).toBe(11);
    const slider = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="估算時間"]')!;
    type(slider, '60');
    expect(draft()?.stages[0].config.time.minutes).toBe(60);
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].draft.stages[0].config).toMatchObject({ pointsToWin: 11, time: { minutes: 60 } });
  });
});
