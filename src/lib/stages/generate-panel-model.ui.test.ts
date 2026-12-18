// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeneratePanel } from '@/app/(app)/t/[id]/GeneratePanel';
import { planLockedDivisionBatch } from './locked-placement';
import { buildGenerateReadiness } from './generate-readiness';
import { eventTimestamp } from './mapping';
import type { ScoredMatchRecord } from './results';
import { buildScheduleEditModel, scheduleEditCounts, type ScheduleEditFields } from './schedule-edit-model';
import { buildScheduleOverview } from './schedule-overview';
import { seededRng } from './trial';
import { threeDivisionEvent } from './trial-fixtures';

const actions = vi.hoisted(() => ({ one: vi.fn(), ready: vi.fn(), all: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/generate-v2-actions', () => ({
  generateOneDivisionV2: actions.one, generateAllDivisionsV2: actions.ready, regenerateAllDivisionsV2: actions.all,
}));
vi.mock('@/app/(app)/t/[id]/generate-actions', () => ({ analyzeScheduleFit: vi.fn() }));
vi.mock('@/app/(app)/t/[id]/resource-actions', () => ({ moveDivision: vi.fn() }));
vi.mock('next/navigation', async importOriginal => ({ ...(await importOriginal<typeof import('next/navigation')>()), useRouter: () => ({ refresh: vi.fn() }) }));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tournamentId = 't1';
const revision = 7;
const { schedule, divisions, stages } = threeDivisionEvent();
const teams = divisions.flatMap(({ division, roster }) => roster.map(team => ({ ...team, divisionId: division.id })));
const generated = planLockedDivisionBatch({
  mode: 'all', tournamentId, schedule, teams, stages, matches: [], drawSnapshots: {}, rng: () => seededRng(tournamentId),
});
if (!generated.ok) throw new Error(generated.error);

const stored = generated.generated.flatMap(({ stage, rows }) => rows.flatMap((row): ScoredMatchRecord[] =>
  row.scheduled_at == null || row.court_no == null ? [] : [{
    id: `${stage.id}:${row.match_key}`, stageId: stage.id, matchKey: row.match_key,
    roundNo: row.round_no, groupNo: row.group_no ?? null, matchNo: row.match_no ?? null,
    teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null, scoreA: null, scoreB: null, endScores: null,
    courtNo: row.court_no, scheduledAt: row.scheduled_at, exactTime: row.exact_time ?? false,
    conditional: row.conditional ?? false, status: 'pending',
  }]));
const partialRows = stored.filter(row => row.stageId === 'A1').slice(0, 2);
const completeRows = [stored.find(row => row.stageId === 'B1')!, stored.find(row => row.stageId === 'B2')!];

function origin(row: ScoredMatchRecord, locked = false): ScheduleEditFields {
  return { id: row.id, schedule_locked: locked, generated_court_no: row.courtNo, generated_scheduled_at: row.scheduledAt };
}

function move(row: ScoredMatchRecord) {
  return { ...row, scheduledAt: new Date(Date.parse(row.scheduledAt!) + 30 * 60_000).toISOString() };
}

function panel(matches: ScoredMatchRecord[], fields: ScheduleEditFields[] | null, selectedId: string | null,
  roster = teams): ComponentProps<typeof GeneratePanel> {
  const snapshot = { tournamentId, schedule, teams: roster, stages, matches, drawSnapshots: {} };
  const readiness = buildGenerateReadiness(snapshot);
  const overview = buildScheduleOverview({ ...snapshot, readiness });
  const editModel = fields === null ? undefined : buildScheduleEditModel(schedule, stages, matches, fields);
  const editMatches = Object.values(editModel?.byId ?? {});
  return {
    tournamentId, overview, selectedId, revision, isPublished: false, totalMatchCount: matches.length,
    blockedReason: null, readiness, editModel,
    editCounts: {
      all: scheduleEditCounts(editMatches),
      byDivision: Object.fromEntries(schedule.divisions.map(division => [division.id, scheduleEditCounts(editMatches, division.id)])),
    },
  };
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.resetAllMocks();
  for (const action of Object.values(actions)) {
    action.mockResolvedValue({
      error: null, savedAt: null, warnings: [], matchCount: 0, generatedDivisionIds: [],
      renumbered: false, unplaced: [], blockedLockedMatches: [],
    });
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(props: ComponentProps<typeof GeneratePanel>) {
  act(() => root.render(createElement(GeneratePanel, props)));
}

function button(label: string, scope: ParentNode = host) {
  const result = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(entry => entry.textContent === label);
  expect(result, label).toBeDefined();
  return result!;
}

function dialog() {
  const result = host.querySelector<HTMLElement>('[role="dialog"]');
  expect(result).not.toBeNull();
  return result!;
}

function noGeneration() {
  for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
}

function submission(mode: keyof typeof actions) {
  expect(actions[mode]).toHaveBeenCalledTimes(1);
  for (const [name, action] of Object.entries(actions)) if (name !== mode) expect(action).not.toHaveBeenCalled();
  return Object.fromEntries((actions[mode].mock.calls[0][1] as FormData).entries());
}

const combinations = [
  { adjusted: false, locked: false },
  { adjusted: false, locked: true },
  { adjusted: true, locked: false },
  { adjusted: true, locked: true },
];

describe.each([
  { name: 'single', selectedId: 'A', label: '產生公開組', confirm: '產生', action: 'one' },
  { name: 'ready batch', selectedId: null, label: '產生全部', confirm: '產生全部', action: 'ready' },
] as const)('$name partial generation confirmation', ({ selectedId, label, confirm, action }) => {
  it.each(combinations)('gates submission and keeps the open snapshot ($adjusted adjusted, $locked locked)', async ({ adjusted, locked }) => {
    const [first, second] = partialRows;
    // A moved but locked match contributes only to the lock count.
    const matches = [adjusted ? move(first) : first, locked ? move(second) : second];
    const fields = [origin(first), origin(second, locked)];
    const props = panel(matches, fields, selectedId);
    expect(props.overview.divisions[0].generation).toMatchObject({ state: 'ready', partial: true });
    render(props);
    act(() => button(label).click());
    noGeneration();

    const sheet = dialog();
    expect(sheet.textContent).toContain(selectedId ? '產生公開組賽程' : '產生全部');
    const fullyGenerated = panel([...matches, stored.find(row => row.stageId === 'A2')!],
      [...fields, origin(stored.find(row => row.stageId === 'A2')!)], 'A');
    // The approved impact lines and checkbox are shared with full regeneration.
    const adjustedLine = '1 場已調整、沒鎖定，會被蓋掉';
    const lockLine = '1 場已鎖定，不動';
    const checkLabel = '我了解 1 場已調整的會被蓋掉';
    if (adjusted) expect(sheet.textContent).toContain(adjustedLine);
    else expect(sheet.textContent).not.toContain('場已調整');
    if (locked) expect(sheet.textContent).toContain(lockLine);
    else expect(sheet.textContent).not.toContain('場已鎖定');
    expect(button(confirm, sheet).disabled).toBe(adjusted);

    act(() => button('取消', sheet).click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    noGeneration();
    render(fullyGenerated);
    act(() => button('重新產生公開組').click());
    const fullSheet = dialog();
    for (const line of [adjustedLine, lockLine, checkLabel]) {
      expect(fullSheet.textContent?.includes(line)).toBe(sheet.textContent?.includes(line));
    }
    act(() => button('取消', fullSheet).click());

    render(props);
    act(() => button(label).click());
    render({ ...panel(matches, [origin(first), origin(second, !locked)], 'C'), revision: revision + 1 });
    const stillOpen = dialog();
    expect(stillOpen.textContent?.includes(lockLine)).toBe(locked);
    const checkbox = stillOpen.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox !== null).toBe(adjusted);
    if (adjusted) {
      expect(stillOpen.textContent).toContain(checkLabel);
      act(() => button(confirm, stillOpen).click());
      noGeneration();
      act(() => checkbox!.click());
    }
    await act(async () => button(confirm, stillOpen).click());
    expect(submission(action)).toEqual({
      tournamentId, expectedRevision: String(revision), ...(selectedId ? { divisionId: selectedId } : {}),
    });
  });
});

describe('generation confirmation scope', () => {
  it('keeps the baseline copy in order when 全部重新產生 targets only full divisions', () => {
    const [first, second] = partialRows;
    const [locked, adjusted] = completeRows;
    const publicFinal = stored.find(row => row.stageId === 'A2')!;
    const women = stored.find(row => row.stageId === 'C1')!;
    const scored = { ...stored.filter(row => row.stageId === 'A1')[2], scoreA: 11, scoreB: 9 };
    const unplaced = { ...stored.filter(row => row.stageId === 'A1')[3], scheduledAt: null, courtNo: null };
    const rows = [first, second, publicFinal, locked, adjusted, women, scored, unplaced];
    const props = panel(rows.map(row => row === adjusted ? move(row) : row),
      rows.map(row => origin(row, row === locked)), null);
    expect(props.overview.divisions.map(division => division.generation.state)).toEqual(['generated', 'generated', 'generated']);
    render(props);
    act(() => button('全部重新產生').click());
    noGeneration();

    const sheet = dialog();
    expect([...sheet.querySelectorAll('li')].map(line => line.textContent)).toEqual([
      '5 場會重新排',
      '1 場已調整、沒鎖定，會被蓋掉',
      '1 場已鎖定，不動',
      '場次號會依新的時間重新編，已列印的賽程表要重印。',
    ]);
    expect(sheet.querySelector('label')?.textContent).toBe('我了解 1 場已調整的會被蓋掉');
    expect(button('全部重新產生', sheet).disabled).toBe(true);
  });

  it('keeps the baseline reprint line when a full division has zero rescheduled matches', () => {
    render(panel(completeRows, completeRows.map(row => origin(row, true)), 'B'));
    act(() => button('重新產生樂活組').click());
    expect([...dialog().querySelectorAll('li')].map(line => line.textContent)).toEqual([
      '0 場會重新排',
      '2 場已鎖定，不動',
      '樂活組的場次號會重新編，已列印的賽程表要重印。',
    ]);
  });

  it.each(['產生全部', '全部重新產生'] as const)('uses scope copy and stored rows when %s includes a partial division', (label) => {
    const [first, second] = partialRows;
    const [locked, adjusted] = completeRows;
    const matches = [first, second, locked, move(adjusted)];
    const props = panel(matches, [origin(first), origin(second), origin(locked, true), origin(adjusted)], null);
    expect(props.overview.divisions.map(division => division.generation.state)).toEqual(['ready', 'generated', 'ready']);
    expect(props.overview.divisions.map(division => division.generation.partial)).toEqual([true, false, false]);
    expect(props.overview.divisions[0].matchCount).toBeGreaterThan(2);
    render(props);
    act(() => button(label).click());
    noGeneration();
    const all = label === '全部重新產生';
    const sheet = dialog();
    expect([...sheet.querySelectorAll('li')].map(line => line.textContent)).toEqual([
      ...(all ? ['1 場已調整、沒鎖定，會被蓋掉', '1 場已鎖定，不動'] : []),
      all ? '本次會產生公開組、樂活組、女子組的賽程。' : '本次會產生公開組、女子組的賽程。',
      `本次範圍內已有 ${all ? 4 : 2} 場。`,
      `其中 ${all ? 3 : 2} 場會重新排定時間與場地。`,
      '本次重排的場次會重新編號。已列印的賽程表請重新列印。',
    ]);
    expect(sheet.querySelector('label')?.textContent).toBe(all ? '我了解 1 場已調整的會被蓋掉' : undefined);
    expect(button(label, sheet).disabled).toBe(all);
  });

  it.each(['A', null])('blocks confirmation and writes when edit fields are unavailable (%s)', (selectedId) => {
    render(panel(partialRows, null, selectedId));
    act(() => button(selectedId ? '產生公開組' : '產生全部').click());
    noGeneration();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain('無法讀取場次的調整與鎖定狀態。請重新整理後再產生。');
  });

  it('confirms an existing unplaced row without counting it as a scheduled match', () => {
    const unplaced: ScoredMatchRecord = {
      ...partialRows[0], teamBId: null, courtNo: null, scheduledAt: null, matchNo: null, status: 'pending',
    };
    render(panel([unplaced], [origin(unplaced)], 'A'));
    act(() => button('產生公開組').click());
    noGeneration();
    const sheet = dialog();
    expect(sheet.textContent).toContain('本次範圍內已有 1 場。');
    expect(sheet.textContent).not.toContain('會重新排定時間與場地');
    expect(sheet.textContent).not.toContain('會重新編號');
    expect(sheet.textContent).not.toContain('場已調整');
    expect(button('產生', sheet).disabled).toBe(false);
  });

  it('excludes unready partial divisions from the ready batch even when edit fields are unavailable', async () => {
    const props = panel(partialRows, null, null, teams.filter(team => team.divisionId !== 'A'));
    expect(props.overview.divisions[0].generation).toMatchObject({ state: 'unready', partial: true });
    render(props);
    await act(async () => button('產生全部').click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(actions.ready).toHaveBeenCalledTimes(1);
  });

  it('sends pure first generation directly', async () => {
    render(panel([], [], 'A'));
    await act(async () => button('產生公開組').click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(actions.one).toHaveBeenCalledTimes(1);
  });

  it('keeps the full single-division confirmation and checkbox', () => {
    const [locked, adjusted] = completeRows;
    const matches = [locked, { ...adjusted, scheduledAt: eventTimestamp(schedule.days[0].date, 18 * 60) }];
    render(panel(matches, [origin(locked, true), origin(adjusted)], 'B'));
    act(() => button('重新產生樂活組').click());
    noGeneration();
    const sheet = dialog();
    expect(sheet.textContent).toContain('1 場已鎖定，不動');
    expect(sheet.textContent).toContain('1 場已調整、沒鎖定，會被蓋掉');
    expect(button('重新產生', sheet).disabled).toBe(true);
  });
});
