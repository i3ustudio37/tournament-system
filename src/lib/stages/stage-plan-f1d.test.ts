// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StagePlanEditor, type StagePlanEditorProps } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { applyStagePlanFromDivision, saveStagePlan } from '@/app/(app)/t/[id]/stages/plan-actions';
import type { PlanBaseline } from '@/lib/stages/plan-baseline';
import { applyStageConfigSync } from '@/app/(app)/t/[id]/stages/stage-editor-model';
import { stagePlanSessionKey } from '@/app/(app)/t/[id]/stages/stage-plan-session';
import type { ByeRule, PairingRule, StageConfig } from '@/lib/engine';

import { defaultStageConfig, readStageConfig, toStoredConfig } from './config';
import { applyPlanPairingRules } from './plan-pairing-rules';
import { buildStagePlanPreview, type StagePlanDraft, type StagePlanItem } from './stage-plan';
import { createStageTemplateDraft } from './templates';

const repository = vi.hoisted(() => ({
  readPlanRevision: vi.fn(),
  readPlanDivisionSnapshot: vi.fn(),
  readSourceDivisionStages: vi.fn(),
  replaceStagePlan: vi.fn(),
  clearAndReplaceStagePlan: vi.fn(),
  updateStageRaw: vi.fn(),
}));
vi.mock('@/lib/stages/plan-autosave-repository', () => repository);
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/app/(app)/t/[id]/stages/actions', () => ({}));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: async () => ({ id: tournamentId }),
  listDivisionTargets: async () => [{ id: divisionId }, { id: sourceDivisionId }],
}));

const tournamentId = '00000000-0000-4000-8000-000000000001';
const divisionId = '00000000-0000-4000-8000-000000000002';
const sourceDivisionId = '00000000-0000-4000-8000-000000000003';
const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
const sessionKey = stagePlanSessionKey(tournamentId, divisionId);

function normalizeConfig(config: StageConfig): StageConfig {
  return readStageConfig(toStoredConfig(config), config.format);
}

function plan(count: number, pairingRule?: PairingRule, byeRule?: ByeRule, format: 'single_elim' | 'double_elim' = 'single_elim'): StagePlanItem[] {
  const opening = { ...defaultStageConfig('round_robin'), groupCount: 4, advanceCount: count };
  const final = defaultStageConfig(format);
  if (pairingRule === undefined) delete final.pairingRule;
  else final.pairingRule = pairingRule;
  if (byeRule !== undefined) final.byeRule = byeRule;
  return [
    { clientKey: ids[0], existingStageId: ids[0], name: '預賽', config: normalizeConfig(opening) },
    { clientKey: ids[1], existingStageId: ids[1], name: '決賽', config: normalizeConfig(final) },
  ];
}

function baseline(stages: readonly StagePlanItem[], revision = 5): PlanBaseline {
  return {
    revision, rosterCount: 16, matchCount: 0, currentDraws: [],
    stages: stages.map(({ name, config }, index) => ({
      id: ids[index], order: index + 1, name, format: config.format,
      config: normalizeConfig(config),
    })),
  };
}

let current: PlanBaseline;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.resetAllMocks();
  sessionStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  repository.readPlanRevision.mockImplementation(async () => current.revision);
  repository.readPlanDivisionSnapshot.mockImplementation(async () => ({
    ...current, published: false, startedCount: 0,
    stages: current.stages.map((stage) => ({ ...stage, rawConfig: toStoredConfig(stage.config) })),
  }));
  repository.replaceStagePlan.mockImplementation(async (_t, _d, revision: number, draft: StagePlanDraft) => {
    current = { ...baseline(draft.stages, revision + 1), rosterCount: current.rosterCount };
    return { ok: true, revision: current.revision, stageCount: current.stages.length };
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function save(stages: readonly StagePlanItem[], base = current) {
  const draft = { divisionId, expectedRevision: base.revision, stages };
  return saveStagePlan({ tournamentId, divisionId, draft: JSON.parse(JSON.stringify(draft)), baseline: base });
}

function expectWrite(expectedBye?: ByeRule, pairingRule?: PairingRule, index = 0) {
  const written = repository.replaceStagePlan.mock.calls[index]?.[3] as StagePlanDraft | undefined;
  expect(written).toBeDefined();
  const config = toStoredConfig(written!.stages[1].config);
  if (pairingRule === undefined) expect(config).not.toHaveProperty('pairingRule');
  else expect(config).toHaveProperty('pairingRule', pairingRule);
  if (expectedBye === undefined) expect(config).not.toHaveProperty('byeRule');
  else expect(config).toHaveProperty('byeRule', expectedBye);
}

function sync(storedStages: StagePlanItem[], rawNextStages: StagePlanItem[], prevStages = storedStages) {
  return applyStageConfigSync({
    prevStages, rawNextStages, editedIndex: 0,
    divisionId, revision: 5, rosterCount: 16, storedStages,
  }).stages;
}

type Status = 'saved' | 'unchanged' | 'invalid';
type Cell = [status: Status, writtenBye?: ByeRule];
type Row = {
  from: number;
  to: number;
  storedBye?: ByeRule;
  absent: Cell;
  chosen: Cell;
};

const noByeSaved: Cell = ['saved'];
const unchanged: Cell = ['unchanged'];
const invalid: Cell = ['invalid'];
const withByeSaved: Cell = ['saved', 'fill-best-next'];

const oldPairingRows: Row[] = [
  { from: 12, to: 8, absent: noByeSaved, chosen: noByeSaved },
  { from: 8, to: 12, absent: noByeSaved, chosen: noByeSaved },
  { from: 8, to: 8, absent: unchanged, chosen: unchanged },
  { from: 12, to: 12, absent: unchanged, chosen: unchanged },
];
const drawRows: Row[] = [
  { from: 12, to: 8, storedBye: 'draw', absent: noByeSaved, chosen: noByeSaved },
  { from: 8, to: 12, storedBye: 'draw', absent: ['saved', 'draw'], chosen: withByeSaved },
  { from: 12, to: 12, storedBye: 'draw', absent: unchanged, chosen: withByeSaved },
  { from: 8, to: 8, storedBye: 'draw', absent: noByeSaved, chosen: noByeSaved },
  { from: 12, to: 8, absent: noByeSaved, chosen: noByeSaved },
  { from: 8, to: 12, absent: invalid, chosen: withByeSaved },
  { from: 12, to: 12, absent: unchanged, chosen: withByeSaved },
  { from: 8, to: 8, absent: unchanged, chosen: unchanged },
];

describe('F1d action state table', () => {
  const matrix = [
    ...([undefined, 'avoid-v1'] as const).flatMap((pairing) => oldPairingRows.map((row) => ({ row, pairing }))),
    ...drawRows.map((row) => ({ row, pairing: 'draw-v1' as const })),
  ].flatMap(({ row, pairing }) =>
    (['direct', 'unsaved return', 'after save'] as const).flatMap((route) =>
      (['absent', 'chosen'] as const).map((choice) => {
        const { from, to, storedBye } = row;
        const status = row[choice][0];
        const red = pairing === 'draw-v1' && (
          (storedBye !== undefined && to === 8) ||
          (storedBye === undefined && to === 12 && choice === 'chosen')
        );
        return {
          label: `${red ? 'red' : 'green'} ${pairing ?? 'legacy'} / ${storedBye ?? 'no bye'} / ${from}→${to} / ${route} / ${choice} → ${status}`,
          row, pairing, route, choice,
        };
      }),
    ),
  );

  it.each(matrix)('$label', async ({ row, pairing, route, choice }) => {
    const { from, to, storedBye } = row;
    const [status, writtenBye] = row[choice];
    const stored = plan(from, pairing, storedBye);
    current = baseline(stored, route === 'after save' ? 6 : 5);

    // For impossible stored states the previous ACK is represented by a
    // snapshot fixture. A separate test does both actual writes for 12→8→12.
    let stages = plan(to, pairing, choice === 'chosen' ? 'fill-best-next' : undefined);
    if (route === 'unsaved return') {
      const midpoint = sync(stored, plan(from === 8 ? 12 : 8, pairing, storedBye));
      stages = sync(stored, stages, midpoint);
      // A direct JSON payload can still carry a choice that the UI has hidden.
      if (choice === 'chosen') stages[1].config.byeRule = 'fill-best-next';
    }
    const result = await save(stages);
    expect(result.status).toBe(status);
    if (status === 'saved') {
      expect(repository.replaceStagePlan).toHaveBeenCalledTimes(1);
      expectWrite(writtenBye, pairing);
    } else {
      expect(repository.replaceStagePlan).not.toHaveBeenCalled();
    }
  });
});

describe('F1d server action paths', () => {
  it.each(['draw', 'fill-best-next'] as const)('red 12→8 writes without bye, then 8→12 writes %s after reload', async (choice) => {
    current = baseline(plan(12, 'draw-v1', 'draw'));
    expect((await save(plan(8, 'draw-v1'))).status).toBe('saved');
    expectWrite(undefined, 'draw-v1');
    expect(current.stages[1].config).not.toHaveProperty('byeRule');
    expect((await save(plan(12, 'draw-v1', choice))).status).toBe('saved');
    expectWrite(choice, 'draw-v1', 1);
  });

  it('red allows a stored avoid-v1 stage to switch to draw and set a bye in one save', async () => {
    current = baseline(plan(12, 'avoid-v1'));
    expect((await save(plan(12, 'draw-v1', 'draw'))).status).toBe('saved');
    expectWrite('draw', 'draw-v1');
  });

  it.each([undefined, 'draw'] as const)('red direct double-elim JSON at 8 clears bye (%s)', async (choice) => {
    current = baseline(plan(12, 'draw-v1', 'draw', 'double_elim'));
    expect((await save(plan(8, 'draw-v1', choice, 'double_elim'))).status).toBe('saved');
    expectWrite(undefined, 'draw-v1');
  });

  it('red a new inline final drops its previously selected bye at 8', async () => {
    const stored = plan(12, 'draw-v1', 'draw');
    current = baseline(stored.slice(0, 1));
    const stages = plan(8, 'draw-v1', 'draw');
    stages[1] = { ...stages[1], existingStageId: null, clientKey: 'new-final' };
    expect((await save(stages)).status).toBe('saved');
    expectWrite(undefined, 'draw-v1');
  });

  it.each([
    ['green', undefined, 'invalid'],
    ['red', 'fill-best-next', 'saved'],
  ] as const)('%s crossover at 8 changed to draw at 12, bye %s → %s', async (_tag, choice, status) => {
    current = baseline(plan(8, 'crossover-v1'));
    expect((await save(plan(12, 'draw-v1', choice))).status).toBe(status);
    if (status === 'saved') expectWrite(choice, 'draw-v1');
    else expect(repository.replaceStagePlan).not.toHaveBeenCalled();
  });

  it.each(['unequal', 'malformed', 'JSON null'] as const)('green rejects %s without writing', async (problem) => {
    current = baseline(plan(12, 'draw-v1', 'draw'));
    const stages = plan(8, 'draw-v1', 'draw');
    if (problem === 'unequal') stages[0].config.groupAdvanceCounts = [1, 3, 2, 2];
    if (problem === 'malformed') stages[0].config.groupAdvanceCounts = [2, 2, 4];
    if (problem === 'JSON null') Object.assign(stages[1].config, { byeRule: null });
    expect((await save(stages)).status).toBe('invalid');
    expect(repository.replaceStagePlan).not.toHaveBeenCalled();
  });

  it('green keeps a legacy Swiss tiebreak rule absent', async () => {
    const [opening] = plan(8);
    opening.config = defaultStageConfig('swiss');
    delete opening.config.tiebreakRule;
    current = baseline([opening]);
    const stages = [{ ...opening, config: { ...current.stages[0].config, tiebreakRule: 'diff-v1' as const } }];
    expect((await save(stages)).status).toBe('unchanged');
    expect(repository.replaceStagePlan).not.toHaveBeenCalled();
  });

  it.each([[12, 'draw', 'invalid'], [8, undefined, 'saved']] as const)(
    'green cross-division %s→8 stays %s',
    async (from, choice, status) => {
      current = baseline([]);
      repository.readSourceDivisionStages.mockResolvedValue(plan(from, 'draw-v1', choice));
      const result = await applyStagePlanFromDivision({ tournamentId, divisionId, sourceDivisionId, baseline: current });
      expect(result.status).toBe(status);
      if (status === 'saved') expectWrite(undefined, 'draw-v1');
      else expect(repository.replaceStagePlan).not.toHaveBeenCalled();
    },
  );

  it.each(['groups-round-robin-final', 'groups-double-elim-final'] as const)('green initially applies %s', async (template) => {
    current = baseline([]);
    const draft = createStageTemplateDraft(template, divisionId, current.revision, current.rosterCount);
    expect((await save(draft.stages)).status).toBe('saved');
    expectWrite(undefined, 'crossover-v1');
  });
});

describe('F1d inline synchronization', () => {
  it('red normalizes group totals before removing the raw bye key', () => {
    const stored = plan(12, 'draw-v1', 'draw');
    const edits = plan(12, 'draw-v1', 'draw');
    edits[0].config.groupAdvanceCounts = [2, 2, 2, 2];
    const changed = sync(stored, edits);
    expect(changed[0].config.advanceCount).toBe(8);
    expect(changed[1].config).not.toHaveProperty('byeRule');
  });

  it.each([undefined, 'draw', 'fill-best-next'] as const)('green unsaved 12→8→12 with choice %s', async (choice) => {
    const stored = plan(12, 'draw-v1', 'draw');
    current = baseline(stored);
    const full = sync(stored, plan(8, 'draw-v1', 'draw'));
    const stages = sync(stored, plan(12, 'draw-v1', choice), full);
    expect((await save(stages)).status).toBe(choice === 'fill-best-next' ? 'saved' : 'unchanged');
    if (choice === 'fill-best-next') expectWrite(choice, 'draw-v1');
    else expect(repository.replaceStagePlan).not.toHaveBeenCalled();
  });

  it('red unsaved 8→12 with a choice→8 clears the raw key and keeps the plan unchanged', async () => {
    const stored = plan(8, 'draw-v1');
    current = baseline(stored);
    const withChoice = sync(stored, plan(12, 'draw-v1', 'fill-best-next'));
    const edits = [{ ...withChoice[0], config: { ...withChoice[0].config, advanceCount: 8 } }, withChoice[1]];
    const stages = sync(stored, edits, withChoice);
    expect(stages[1].config).not.toHaveProperty('byeRule');
    expect((await save(stages)).status).toBe('unchanged');
    expect(repository.replaceStagePlan).not.toHaveBeenCalled();
  });

  it('red unsaved 12 with a different choice→8→12 restores the stored value', async () => {
    const stored = plan(12, 'draw-v1', 'draw');
    current = baseline(stored);
    const chosen = plan(12, 'draw-v1', 'fill-best-next');
    const resize = (stages: StagePlanItem[], count: number) =>
      sync(stored, [{ ...stages[0], config: { ...stages[0].config, advanceCount: count } }, stages[1]], stages);
    const stages = resize(resize(chosen, 8), 12);
    expect((await save(stages)).status).toBe('unchanged');
    expect(repository.replaceStagePlan).not.toHaveBeenCalled();
  });

  it('green returning to 12 without a stored bye needs an explicit choice', () => {
    const stored = plan(8, 'draw-v1');
    current = baseline(stored);
    const draft = applyPlanPairingRules({ divisionId, expectedRevision: 5, stages: plan(12, 'draw-v1') }, current.stages);
    expect(buildStagePlanPreview(draft, 16).errors).toEqual([
      expect.objectContaining({ field: 'byeRule', clientKey: ids[1] }),
    ]);
  });
});

function mount(overrides: Partial<StagePlanEditorProps> = {}) {
  act(() => root.render(createElement(StagePlanEditor, {
    tournamentId, divisionId, divisionName: '公開組', rosterCount: current.rosterCount, locked: false,
    baseline: current, expectedRevision: current.revision,
    initialSelectedStageId: ids[0], initialAdvancedOpen: true,
    initialStages: current.stages.map(({ id, name, config }) => ({ clientKey: id, existingStageId: id, name, config })),
    autosaveAction: saveStagePlan,
    ...overrides,
  })));
}

function button(label: string, within: ParentNode = host) {
  const match = [...within.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
  expect(match, label).toBeDefined();
  return match!;
}

function click(label: string, within: ParentNode = host) {
  return act(async () => button(label, within).click());
}

function group(label: string) {
  const result = host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  expect(result, label).not.toBeNull();
  return result!;
}

async function advance(perGroup: '2' | '3') {
  await click(perGroup, group('每組晉級'));
}

async function selectFinal() {
  const final = host.querySelector<HTMLButtonElement>('[data-stage-card] button[aria-label^="階段 2 決賽，"]');
  expect(final).not.toBeNull();
  await act(async () => final!.click());
}

async function tick() {
  await act(async () => vi.advanceTimersByTimeAsync(500));
}

describe('F1d editor interaction', () => {
  it('red a stored eight-team final exposes two bye choices with neither preselected', async () => {
    current = baseline(plan(8, 'draw-v1'));
    mount();
    await advance('3');
    await selectFinal();
    const options = group('輪空處理');
    for (const label of ['隨機抽籤', '擇優遞補']) {
      expect(button(label, options).disabled).toBe(false);
      expect(button(label, options).getAttribute('aria-pressed')).toBe('false');
    }
    await click('隨機抽籤', options);
    await tick();
    expectWrite('draw', 'draw-v1');
  });

  it.each([undefined, 'fill-best-next'] as const)('red delayed 8-team ACK sends 12 only with a new choice (%s)', async (choice) => {
    current = baseline(plan(12, 'draw-v1', 'draw'));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const saveAction = vi.fn<typeof saveStagePlan>()
      .mockImplementationOnce(async (input) => {
        const result = await saveStagePlan(input);
        await held;
        return result;
      })
      .mockImplementation(saveStagePlan);
    mount({ autosaveAction: saveAction });
    await advance('2');
    await tick();
    expect(saveAction).toHaveBeenCalledTimes(1);
    expectWrite(undefined, 'draw-v1');
    await advance('3');
    if (choice !== undefined) {
      await selectFinal();
      await click('擇優遞補', group('輪空處理'));
    }
    await tick();
    expect(saveAction).toHaveBeenCalledTimes(1);
    await act(async () => release());

    expect(saveAction).toHaveBeenCalledTimes(choice === undefined ? 1 : 2);
    if (choice !== undefined) {
      expect(saveAction.mock.calls[1][0]).toMatchObject({
        baseline: { revision: 6, stages: [{ config: { advanceCount: 8 } }, { config: { pairingRule: 'draw-v1' } }] },
        draft: { expectedRevision: 6 },
      });
      expect(saveAction.mock.calls[1][0].baseline.stages[1].config).not.toHaveProperty('byeRule');
      expectWrite(choice, 'draw-v1', 1);
      await expect(saveAction.mock.results[1].value).resolves.toMatchObject({ status: 'saved' });
    }
  });

  it('red restores an old session with a stale bye at 8 and saves the normalized draft', async () => {
    current = baseline(plan(12, 'draw-v1', 'draw'));
    sessionStorage.setItem(sessionKey, JSON.stringify({
      baseline: current,
      draft: { divisionId, expectedRevision: current.revision, stages: plan(8, 'draw-v1', 'draw') },
    }));
    mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await click('恢復草稿');
    await tick();
    expectWrite(undefined, 'draw-v1');
    expect(sessionStorage.getItem(sessionKey)).toBeNull();
  });

  it('red recomputes an already applied template from 12 qualifiers to 8', async () => {
    current = baseline(plan(12, 'draw-v1', 'draw'));
    const saveAction = vi.fn(saveStagePlan);
    const mark = vi.fn(async () => ({ status: 'applied' as const }));
    mount({
      autosaveAction: saveAction,
      quickSetup: { divisionId, templateId: 'groups-round-robin-final', estimatedTeamCount: 20, appliedTeamCount: 20 },
      markQuickSetupAppliedAction: mark,
    });
    await click('依目前隊數重新計算');
    expect(host.textContent).not.toContain('無法重新計算賽制');
    await tick();
    expect(saveAction).toHaveBeenCalledTimes(1);
    await expect(saveAction.mock.results[0].value).resolves.toMatchObject({ status: 'saved' });
    expectWrite(undefined, 'draw-v1');
    expect(mark).toHaveBeenCalledTimes(1);
  });
});
