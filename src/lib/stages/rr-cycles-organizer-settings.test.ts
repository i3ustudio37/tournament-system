// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addStage } from '@/app/(app)/t/[id]/stages/actions';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import type { saveStagePlan } from '@/app/(app)/t/[id]/stages/plan-actions';
import { defaultStageConfig } from './config';
import { buildStagePlanPreview, parseStagePlanDraft } from './stage-plan';

const fixtures = vi.hoisted(() => ({
  flag: true,
  tournamentId: '10000000-0000-4000-8000-000000000001',
  divisionId: '20000000-0000-4000-8000-000000000001',
  insertStage: vi.fn<(...args: [string, string, string, unknown]) => Promise<{ ok: true }>>(async () => ({ ok: true })),
}));
vi.mock('@/lib/engine/round-robin-cycles', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/engine/round-robin-cycles')>(),
  get ROUND_ROBIN_CYCLES_ENABLED() { return fixtures.flag; },
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: async () => ({ id: 'owner' }) }));
vi.mock('@/lib/teams/repository', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/teams/repository')>(),
  getTournamentDetail: async () => ({ id: fixtures.tournamentId, publicSlug: null }),
  listDivisionTargets: async () => [{ id: fixtures.divisionId }],
  listTeamsForDivision: async () => Array.from({ length: 8 }, () => ({})),
}));
vi.mock('@/lib/stages/repository', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/stages/repository')>(),
  listStagesForDivision: async () => [],
  insertStage: fixtures.insertStage,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stageId = '30000000-0000-4000-8000-000000000001';
const rangeError = '「循環次數」必須是 1 到 4 之間的整數。';
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  fixtures.flag = true;
  fixtures.insertStage.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  sessionStorage.clear();
  vi.useFakeTimers();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const controls = () => host.querySelector('[aria-label="循環次數"]');
const findButton = (parent: ParentNode | null, name: string) =>
  [...(parent?.querySelectorAll('button') ?? [])].find(button => button.textContent?.trim() === name);
async function click(button: HTMLButtonElement | undefined) {
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

function editor(cycleCount?: number, locked = false) {
  const saved = vi.fn<typeof saveStagePlan>(async ({ draft, baseline }) => ({
    status: 'saved',
    baseline: {
      ...baseline, revision: baseline.revision + 1,
      stages: buildStagePlanPreview(draft, 8).stages.map((stage, index) => ({
        id: stageId, order: index + 1, name: stage.name, format: stage.config.format, config: stage.config,
      })),
    },
    clearedMatchCount: 0, clearedDrawStageIds: [],
  }));
  const config = { ...defaultStageConfig('round_robin'), ...(cycleCount === undefined ? {} : { cycleCount }) };
  return {
    saved,
    render: () => act(async () => root.render(createElement(StagePlanEditor, {
      tournamentId: fixtures.tournamentId, divisionId: fixtures.divisionId,
      expectedRevision: 1, divisionName: '示範組', rosterCount: 8, rosterConfirmed: true,
      autosaveAction: saved, locked: false, eventStarted: locked, initialSelectedStageId: stageId,
      initialStages: [{ existingStageId: stageId, clientKey: stageId, name: '預賽', config }],
    }))),
  };
}

async function changeOrganizerFormat(format: string) {
  const select = host.querySelector<HTMLSelectElement>('[data-f6-field="format"] select')!;
  await act(async () => {
    select.value = format;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function flushAutosave() {
  await act(async () => vi.advanceTimersByTimeAsync(520));
}

const submit = (data: FormData) => addStage({ error: null, savedAt: null }, data);

it('exposes no field with the switch off and leaves the planner payload without the key', async () => {
  fixtures.flag = false;
  const { render, saved } = editor();
  await render();
  expect(controls()).toBeNull();
  await changeOrganizerFormat('single_elim');
  await flushAutosave();
  expect(saved).toHaveBeenCalledTimes(1);
  expect(saved.mock.lastCall?.[0].draft.stages[0].config).not.toHaveProperty('cycleCount');
});

it('saves all four choices through the organizer plan and drops the field on format change', async () => {
  const { render, saved } = editor();
  await render();
  expect([...controls()!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['1', '2', '3', '4']);
  for (const value of [2, 3, 4, 1]) {
    await click(findButton(controls(), String(value)));
    await flushAutosave();
    const draft = saved.mock.lastCall?.[0].draft;
    const parsed = parseStagePlanDraft(JSON.stringify(draft));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.error);
    const result = buildStagePlanPreview(parsed.value, 8);
    expect(result.valid).toBe(true);
    if (value > 1) expect(result.stages[0].config.cycleCount).toBe(value);
    else {
      expect(draft?.stages[0].config).not.toHaveProperty('cycleCount');
      expect(result.stages[0].config).not.toHaveProperty('cycleCount');
    }
  }
  await click(findButton(controls(), '3'));
  await flushAutosave();
  await changeOrganizerFormat('single_elim');
  await flushAutosave();
  expect(controls()).toBeNull();
  expect(saved.mock.lastCall?.[0].draft.stages[0].config.format).toBe('single_elim');
  expect(saved.mock.lastCall?.[0].draft.stages[0].config).not.toHaveProperty('cycleCount');
});

it('follows the existing event-started lock and shows the stage validator error inline', async () => {
  const { render, saved } = editor(4, true);
  await render();
  expect(controls()?.className).toContain('lockedSegmented');
  expect(controls()?.querySelector('[aria-pressed=true]')?.textContent).toBe('4');
  expect([...controls()!.querySelectorAll('button')].every(button => button.disabled)).toBe(true);
  await click(findButton(controls(), '2'));
  await flushAutosave();
  expect(saved).not.toHaveBeenCalled();
  await editor(5).render();
  expect(host.querySelector('[data-f6-field="cycleCount"] [role=alert]')?.textContent).toBe(rangeError);
});

it('rejects malformed or out-of-range FormData through the existing stage action', async () => {
  for (const raw of ['', '0', '5', '1.5', '0x2', 'two', new File(['2'], 'specimen.txt')]) {
    const data = new FormData();
    data.set('tournamentId', fixtures.tournamentId);
    data.set('divisionId', fixtures.divisionId);
    data.set('name', '預賽');
    data.set('format', 'round_robin');
    data.set('cycleCount', raw);
    expect((await submit(data)).error).toBe(rangeError);
  }
  expect(fixtures.insertStage).not.toHaveBeenCalled();
});
