import { describe, expect, it } from 'vitest';

import type { DrawSnapshot, StageConfig } from '@/lib/engine';
import { defaultStageConfig } from './config';
import {
  decideEditStageDraw,
  deriveStageDrawState,
  drawStageSnapshot,
  isStageSetupDrawable,
  planApplyClearsDraw,
  planStageOrderDrawClear,
  snapshotMatchesStageInput,
  stageDrawInputChanged,
  stageGraphLocked,
  STAGE_DRAW_NON_FIRST_ORDER_ERROR,
} from './setup-draw';
import type { StageRecord } from './types';

const DIVISION = 'division-1';
const IDS = ['t1', 't2', 't3', 't4', 't5', 't6'];

function stage(order: number, format: StageRecord['format'], config: Partial<StageConfig> = {}): StageRecord {
  return {
    id: `s${order}`,
    divisionId: DIVISION,
    stageOrder: order,
    name: `階段 ${order}`,
    format,
    config: { ...defaultStageConfig(format), advanceCount: order === 3 ? null : 4, ...config },
    status: 'active',
  };
}

function groups(groupCount = 2, ids = IDS): Extract<DrawSnapshot, { kind: 'groups' }> {
  return {
    version: 1, kind: 'groups', method: 'random', sameUnit: 'separate', groupCount,
    inputTeamIds: [...ids].sort(), groups: [ids.slice(0, 3), ids.slice(3)],
  };
}

describe('isStageSetupDrawable', () => {
  it('accepts the drawable formats and a round robin with draw settings only', () => {
    expect(isStageSetupDrawable(stage(1, 'single_elim'))).toBe(true);
    expect(isStageSetupDrawable(stage(1, 'double_elim'))).toBe(true);
    expect(isStageSetupDrawable(stage(1, 'group_double_elim'))).toBe(true);
    expect(isStageSetupDrawable(stage(1, 'round_robin'))).toBe(true);
    expect(isStageSetupDrawable(stage(1, 'swiss'))).toBe(true);
    expect(isStageSetupDrawable(stage(2, 'swiss'))).toBe(false);
    const legacy = stage(1, 'round_robin');
    delete legacy.config.groupMethod;
    delete legacy.config.sameUnit;
    expect(isStageSetupDrawable(legacy)).toBe(false);
  });
});

describe('deriveStageDrawState', () => {
  const first = stage(1, 'round_robin', { groupCount: 2 });
  const roster = IDS.map((id) => ({ id }));

  it('is none without a draw, current when it matches, stale otherwise', () => {
    expect(deriveStageDrawState(first, undefined, roster)).toBe('none');
    expect(deriveStageDrawState(undefined, groups(), roster)).toBe('none');
    expect(deriveStageDrawState(first, groups(), roster)).toBe('current');
    expect(deriveStageDrawState(first, groups(), [...roster, { id: 't7' }])).toBe('stale');
    expect(deriveStageDrawState(first, groups(), roster.slice(1))).toBe('stale');
    expect(deriveStageDrawState(first, groups(), [{ id: 'x' }, ...roster.slice(1)])).toBe('stale');
    expect(deriveStageDrawState(first, groups(3), roster)).toBe('stale');
  });

  it('agrees with snapshotMatchesStageInput', () => {
    expect(snapshotMatchesStageInput(first, groups(), roster)).toBe(true);
    expect(snapshotMatchesStageInput(stage(1, 'single_elim'), groups(), roster)).toBe(false);
  });

  it('keeps an opening Swiss draw on seed changes and marks a replaced entrant stale', () => {
    const swiss = stage(1, 'swiss');
    const teams = IDS.map((id, seed) => ({ id, name: id, seed }));
    const snapshot = drawStageSnapshot(swiss, teams, () => 0)!;
    expect(deriveStageDrawState(swiss, snapshot, teams.map((team) => ({ ...team, seed: null })))).toBe('current');
    expect(deriveStageDrawState(swiss, snapshot, [...teams.slice(1), { id: 't7' }])).toBe('stale');
  });
});

describe('drawStageSnapshot', () => {
  const entrants = IDS.map((id, index) => ({ id, name: id, org: `org${index % 2}`, seed: index + 1 }));
  const rng = () => 0.5;

  it('builds the snapshot kind each format needs, and null for undrawable stages', () => {
    expect(drawStageSnapshot(stage(1, 'round_robin', { groupCount: 2 }), entrants, rng)).toMatchObject({ kind: 'groups', groupCount: 2 });
    expect(drawStageSnapshot(stage(1, 'group_double_elim'), entrants, rng)).toMatchObject({ kind: 'group_double_elim' });
    expect(drawStageSnapshot(stage(1, 'single_elim'), entrants, rng)).toMatchObject({ kind: 'bracket' });
    expect(drawStageSnapshot(stage(1, 'double_elim'), entrants, rng)).toMatchObject({ kind: 'bracket' });
    expect(drawStageSnapshot(stage(1, 'swiss'), entrants, rng)).toEqual({
      version: 1, kind: 'swiss', inputTeamIds: IDS, order: IDS,
    });
    expect(drawStageSnapshot(stage(2, 'swiss'), entrants, rng)).toBeNull();
  });

  it('produces a snapshot the stage then accepts as current', () => {
    const rr = stage(1, 'round_robin', { groupCount: 2 });
    const snapshot = drawStageSnapshot(rr, entrants, rng);
    expect(snapshot).not.toBeNull();
    expect(snapshotMatchesStageInput(rr, snapshot as DrawSnapshot, entrants)).toBe(true);
  });
});

describe('stageDrawInputChanged', () => {
  const rr = stage(1, 'round_robin', { groupCount: 2, groupMethod: 'random', sameUnit: 'separate' });
  const next = (overrides: Partial<StageConfig>, format: StageRecord['format'] = 'round_robin') =>
    ({ format, config: { ...rr.config, format, ...overrides } });

  it('ignores fields outside the draw input', () => {
    for (const change of [{ advanceCount: 2 }, { pointsToWin: 11 }, { time: { mode: 'open' as const, minutes: 20, bufferMinutes: 5 } }]) {
      expect(stageDrawInputChanged(rr, next(change))).toBe(false);
    }
  });

  it('sees the draw inputs, including key presence', () => {
    expect(stageDrawInputChanged(rr, next({ groupCount: 3 }))).toBe(true);
    expect(stageDrawInputChanged(rr, next({ groupMethod: 'seed' }))).toBe(true);
    expect(stageDrawInputChanged(rr, next({ sameUnit: 'allow' }))).toBe(true);
    expect(stageDrawInputChanged(rr, next({}, 'single_elim'))).toBe(true);
    const withoutMethod = { ...rr.config };
    delete withoutMethod.groupMethod;
    expect(stageDrawInputChanged(rr, { format: 'round_robin', config: withoutMethod })).toBe(true);
  });

  it('adds the group double elimination fields only for that format', () => {
    const gde = stage(1, 'group_double_elim', { placementScope: 2 });
    const change = (overrides: Partial<StageConfig>) => ({ format: 'group_double_elim' as const, config: { ...gde.config, ...overrides } });
    expect(stageDrawInputChanged(gde, change({ placementScope: 4 }))).toBe(true);
    expect(stageDrawInputChanged(gde, change({ tieMode: 'tie' }))).toBe(true);
    expect(stageDrawInputChanged(gde, change({ advanceCount: 2 }))).toBe(false);
    const single = stage(1, 'single_elim');
    expect(stageDrawInputChanged(single, { format: 'single_elim', config: { ...single.config, placementScope: 4 } })).toBe(false);
  });
});

describe('decideEditStageDraw and stageGraphLocked agree with the database locks', () => {
  const stages = [stage(1, 'round_robin', { groupCount: 2 }), stage(2, 'single_elim')];
  const changes: Record<string, (config: StageConfig) => StageConfig> = {
    none: (config) => ({ ...config }),
    pointsToWin: (config) => ({ ...config, pointsToWin: 11 }),
    advanceCount: (config) => ({ ...config, advanceCount: 2 }),
    groupCount: (config) => ({ ...config, groupCount: 3 }),
    groupMethod: (config) => ({ ...config, groupMethod: 'seed' }),
  };
  const drawSets: Record<string, string[]> = { none: [], first: ['s1'], second: ['s2'], both: ['s1', 's2'] };
  const matchSets: Record<string, string[]> = { none: [], first: ['s1'], second: ['s2'] };

  const cases = Object.entries(changes).flatMap(([changeName, change]) =>
    Object.entries(drawSets).flatMap(([drawName, drawn]) =>
      Object.entries(matchSets).flatMap(([matchName, matched]) =>
        [0, 1].map((index) => ({ changeName, change, drawName, drawn, matchName, matched, index })))));

  it.each(cases)('$changeName / draws $drawName / matches $matchName / stage index $index', ({ change, drawn, matched, index }) => {
    const decision = decideEditStageDraw({
      stages, index, next: change(stages[index].config),
      matchStageIds: new Set(matched), drawnStageIds: new Set(drawn),
    });
    const locked = stageGraphLocked({
      index,
      stageHasMatches: matched.includes(stages[index].id),
      successorHasMatches: stages[index + 1] !== undefined && matched.includes(stages[index + 1].id),
      stageDrawn: drawn.includes(stages[index].id),
      successorDrawn: stages[index + 1] !== undefined && drawn.includes(stages[index + 1].id),
      divisionHasMatches: matched.length > 0,
    });

    // A plain edit offered by the UI must never be one the database refuses.
    if (!locked) expect(decision.kind).not.toBe('locked');
    // A draw is cleared only in the relaxed case.
    if (decision.kind === 'clear_first') {
      expect(index).toBe(0);
      expect(matched).toEqual([]);
      expect(drawn).toContain('s1');
      expect(locked).toBe(false);
    }
    // Locked UI state means the draw stays (the structure goes through change_stage_structure).
    if (locked && decision.kind !== 'proceed') expect(decision.kind).toBe('locked');
  });

  it('releases only stage 1 with a draw and no matches', () => {
    const lock = (overrides: Partial<Parameters<typeof stageGraphLocked>[0]>) => stageGraphLocked({
      index: 0, stageHasMatches: false, successorHasMatches: false, stageDrawn: false,
      successorDrawn: false, divisionHasMatches: false, ...overrides,
    });
    expect(lock({ stageDrawn: true })).toBe(false);
    expect(lock({ stageDrawn: true, divisionHasMatches: true })).toBe(true);
    expect(lock({ stageDrawn: true, successorDrawn: true })).toBe(true);
    expect(lock({ index: 1, stageDrawn: true })).toBe(true);
    expect(lock({ stageHasMatches: true })).toBe(true);
    expect(lock({})).toBe(false);
  });

  it('clears first only when stage 1 changes a draw input', () => {
    const base = { stages, index: 0, matchStageIds: new Set<string>(), drawnStageIds: new Set(['s1']) };
    expect(decideEditStageDraw({ ...base, next: changes.groupCount(stages[0].config) })).toEqual({ kind: 'clear_first', stageId: 's1' });
    expect(decideEditStageDraw({ ...base, next: changes.pointsToWin(stages[0].config) })).toEqual({ kind: 'proceed' });
    expect(decideEditStageDraw({ ...base, next: changes.advanceCount(stages[0].config) })).toEqual({ kind: 'proceed' });
  });

  it('refuses stage 1 advanceCount and groupCount edits after a cancelled tournament (both stages drawn)', () => {
    const base = { stages, index: 0, matchStageIds: new Set<string>(), drawnStageIds: new Set(['s1', 's2']) };
    expect(decideEditStageDraw({ ...base, next: changes.advanceCount(stages[0].config) })).toEqual({ kind: 'locked' });
    expect(decideEditStageDraw({ ...base, next: changes.groupCount(stages[0].config) })).toEqual({ kind: 'locked' });
  });
});

describe('planStageOrderDrawClear', () => {
  const stages = [stage(1, 'round_robin'), stage(2, 'single_elim'), stage(3, 'single_elim')];
  const plan = (operation: Parameters<typeof planStageOrderDrawClear>[0]['operation'], drawn: string[], divisionHasMatches = false) =>
    planStageOrderDrawClear({ stages, divisionId: DIVISION, divisionHasMatches, drawnStageIds: new Set(drawn), operation });

  it('clears the first-stage draw when stage 1 is deleted or swapped', () => {
    expect(plan({ kind: 'delete', stageId: 's1' }, ['s1'])).toEqual({ ok: true, clearStageId: 's1' });
    expect(plan({ kind: 'move', stageId: 's1', direction: 'down' }, ['s1'])).toEqual({ ok: true, clearStageId: 's1' });
    expect(plan({ kind: 'move', stageId: 's2', direction: 'up' }, ['s1'])).toEqual({ ok: true, clearStageId: 's1' });
  });

  it('leaves the draw alone when stage 1 is not touched, when nothing is drawn, or with matches', () => {
    expect(plan({ kind: 'delete', stageId: 's2' }, ['s1'])).toEqual({ ok: true, clearStageId: null });
    expect(plan({ kind: 'move', stageId: 's2', direction: 'down' }, ['s1'])).toEqual({ ok: true, clearStageId: null });
    expect(plan({ kind: 'delete', stageId: 's1' }, [])).toEqual({ ok: true, clearStageId: null });
    expect(plan({ kind: 'delete', stageId: 's1' }, ['s1'], true)).toEqual({ ok: true, clearStageId: null });
    expect(plan({ kind: 'move', stageId: 's1', direction: 'up' }, ['s1'])).toEqual({ ok: true, clearStageId: null });
  });

  it('refuses when a leftover later-stage draw would fail the database check', () => {
    expect(plan({ kind: 'move', stageId: 's1', direction: 'down' }, ['s1', 's2'])).toEqual({ ok: false, error: STAGE_DRAW_NON_FIRST_ORDER_ERROR });
    expect(plan({ kind: 'delete', stageId: 's1' }, ['s1', 's2'])).toEqual({ ok: false, error: STAGE_DRAW_NON_FIRST_ORDER_ERROR });
    expect(plan({ kind: 'delete', stageId: 's2' }, ['s2'])).toEqual({ ok: false, error: STAGE_DRAW_NON_FIRST_ORDER_ERROR });
    // The last stage leaves no one to renumber, so a draw elsewhere is harmless.
    expect(plan({ kind: 'delete', stageId: 's3' }, ['s1', 's2'])).toEqual({ ok: true, clearStageId: null });
  });
});

describe('planApplyClearsDraw', () => {
  const stored = [stage(1, 'round_robin', { groupCount: 2 }), stage(2, 'single_elim')]
    .map((item) => ({ existingStageId: item.id, config: item.config }));

  it('flags moved, deleted, re-signed and later-stage draws only', () => {
    expect(planApplyClearsDraw(stored, stored, ['s1'])).toBe(false);
    expect(planApplyClearsDraw(stored, [{ ...stored[0], config: { ...stored[0].config, advanceCount: 2 } }, stored[1]], ['s1'])).toBe(false);
    expect(planApplyClearsDraw(stored, [{ ...stored[0], config: { ...stored[0].config, groupCount: 3 } }, stored[1]], ['s1'])).toBe(true);
    expect(planApplyClearsDraw(stored, [stored[1], stored[0]], ['s1'])).toBe(true);
    expect(planApplyClearsDraw(stored, [stored[1]], ['s1'])).toBe(true);
    expect(planApplyClearsDraw(stored, stored, ['s2'])).toBe(true);
    expect(planApplyClearsDraw(stored, stored, [])).toBe(false);
  });
});
