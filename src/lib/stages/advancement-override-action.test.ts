vi.mock('@/lib/stages/manual-rankings', () => ({ listManualRankings: vi.fn(async () => []) }));
vi.mock('@/lib/stages/group-confirmations', () => ({ listGroupConfirmations: vi.fn(async () => []) }));
vi.mock('@/lib/stages/group-confirmation', async (original) => ({ ...await original<typeof import('./group-confirmation')>(), confirmationRequirement: vi.fn(() => null) }));
/**
 * #168 S1 — the Server Actions around 主辦方調整.
 *
 * Data access is mocked (the same way as `advancement-action.test.ts`); the
 * derivation is the real one (`applyAdvancementOverrides`, `replacementCandidates`,
 * the saved-draw rewrite inside `planNextStageDraw`), so what reaches the RPC
 * mocks is what the database would receive.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), getTournamentDetail: vi.fn(), listDivisionTargets: vi.fn(),
  listTeamsForDivision: vi.fn(), listStagesForDivision: vi.fn(),
  listMatchesForDivision: vi.fn(), listStageEntriesForDivision: vi.fn(),
  readScheduleRevision: vi.fn(), readCurrentAdvancementSnapshot: vi.fn(),
  readWithdrawnAdvancementSnapshot: vi.fn(),
  applyAdvancementAtomically: vi.fn(), redrawAdvancementAtomically: vi.fn(),
  planAdvancement: vi.fn(), planNextStageDraw: vi.fn(),
  buildStageStandings: vi.fn(), placementSeedsForStageData: vi.fn(),
  planStagePropagation: vi.fn(), cryptoRng: vi.fn(), revalidatePath: vi.fn(),
  listAdvancementOverrides: vi.fn(), overrideAdvancementAtomically: vi.fn(),
  revertAdvancementOverrideAtomically: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stages/tie-resolutions', () => ({ listTieResolutions: vi.fn(async () => []) }));
vi.mock('@/lib/supabase/auth', () => ({ requireUser: mocks.requireUser }));
vi.mock('@/lib/teams/repository', () => ({
  getTournamentDetail: mocks.getTournamentDetail,
  listDivisionTargets: mocks.listDivisionTargets,
  listTeamsForDivision: mocks.listTeamsForDivision,
}));
vi.mock('@/lib/stages/repository', () => ({
  listStagesForDivision: mocks.listStagesForDivision,
  listMatchesForDivision: mocks.listMatchesForDivision,
  listStageEntriesForDivision: mocks.listStageEntriesForDivision,
  readScheduleRevision: mocks.readScheduleRevision,
  readCurrentAdvancementSnapshot: mocks.readCurrentAdvancementSnapshot,
  readWithdrawnAdvancementSnapshot: mocks.readWithdrawnAdvancementSnapshot,
  applyAdvancementAtomically: mocks.applyAdvancementAtomically,
  redrawAdvancementAtomically: mocks.redrawAdvancementAtomically,
}));
vi.mock('@/lib/stages/advance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/stages/advance')>()),
  planAdvancement: mocks.planAdvancement,
  planNextStageDraw: mocks.planNextStageDraw,
}));
vi.mock('@/lib/stages/advancement-overrides', () => ({
  listAdvancementOverrides: mocks.listAdvancementOverrides,
  overrideAdvancementAtomically: mocks.overrideAdvancementAtomically,
  revertAdvancementOverrideAtomically: mocks.revertAdvancementOverrideAtomically,
}));
vi.mock('@/lib/stages/results', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./results')>()),
  buildStageStandings: mocks.buildStageStandings,
  countOutstanding: vi.fn(),
}));
vi.mock('@/lib/stages/propagate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./propagate')>()),
  placementSeedsForStageData: mocks.placementSeedsForStageData,
  planStagePropagation: mocks.planStagePropagation,
  propagationBlockMessage: vi.fn(() => 'blocked'),
}));
vi.mock('@/lib/stages/draw.server', () => ({ cryptoRng: mocks.cryptoRng }));

import { generateSingleElimination } from '@/lib/engine';
import { advanceToNextStage, redrawAdvancement, previewSeatReuse } from '@/app/(app)/t/[id]/standings/actions';
import {
  recordAdvancementOverride,
  revertAdvancementOverride,
} from '@/app/(app)/t/[id]/standings/override-actions';
import { OVERRIDE_STARTED_ERROR } from '@/app/(app)/t/[id]/standings/override-model';

import {
  type AdvancementCandidate,
  type AdvancementOverride,
  type AdvancementPlan,
} from './advance';
import { buildAdvancementPayload } from './advancement-payload';
import { defaultStageConfig } from './config';
import { placeholderEntrants } from './types';
import type { MatchRecord, StageRecord } from './types';

const realAdvance = await vi.importActual<typeof import('./advance')>('./advance');

const tournamentId = '10000000-0000-4000-8000-000000000001';
const divisionId = '20000000-0000-4000-8000-000000000001';
const sourceId = '30000000-0000-4000-8000-000000000001';
const targetId = '30000000-0000-4000-8000-000000000002';

/** `team(2, 3)`: group 2, finishing rank 3. */
const team = (group: number, rank: number) =>
  `4000000${group}-0000-4000-8000-00000000000${rank}`;
const g1r1 = team(1, 1);
const g1r2 = team(1, 2);
const g1r3 = team(1, 3);
const g2r1 = team(2, 1);
const g2r2 = team(2, 2);
const g2r3 = team(2, 3);

function seededDraw(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const standings: AdvancementCandidate[] = [1, 2].flatMap((group) => [1, 2, 3].map((rank) => ({
  teamId: team(group, rank),
  group,
  rank,
  ranking: { won: 4 - rank, pointsDiff: 30 - rank * 10 - group, pointsFor: 60 - rank * 5, played: 3, pointsAgainst: 20 },
})));
const byRank = (ranks: number[]) => standings.filter((candidate) => ranks.includes(candidate.rank));
const names = new Map(standings.map((candidate) => [candidate.teamId, `隊 ${candidate.group}-${candidate.rank}`]));

const sourceStage: StageRecord = {
  id: sourceId, divisionId, stageOrder: 1, name: '預賽', format: 'round_robin', status: 'draft',
  config: { ...defaultStageConfig('round_robin'), groupCount: 2, advanceCount: 4 },
};
const targetStage: StageRecord = {
  id: targetId, divisionId, stageOrder: 2, name: '決賽', format: 'single_elim', status: 'draft',
  config: { ...defaultStageConfig('single_elim'), pairingRule: 'draw-v1' },
};

function finals(status: MatchRecord['status'] = 'pending'): MatchRecord[] {
  return generateSingleElimination(placeholderEntrants(4), targetStage.config).matches.map((match, index) => ({
    id: `5000000${index + 1}-0000-4000-8000-000000000001`,
    stageId: targetId, matchKey: match.key, roundNo: match.round, groupNo: null,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: index + 1, courtNo: 1,
    scheduledAt: '2026-08-01T14:00:00+08:00', exactTime: true, conditional: false,
    status: index === 0 ? status : 'pending',
  }));
}

function plan(overrides: Partial<AdvancementPlan> = {}): AdvancementPlan {
  return { advanceCount: 4, qualified: byRank([1, 2]), contenders: [], openPlaces: 0,
    outstanding: 0, blockedReason: null, ...overrides };
}

function record(
  teamId: string, replacementTeamId: string, createdAt = '2026-10-21T10:00:00.000Z',
): AdvancementOverride {
  return { stageId: sourceId, teamId, kind: 'disqualified', replacementTeamId, createdAt };
}

/** The draw the first send of the natural list would have saved. */
function savedDraw(qualifiers: readonly AdvancementCandidate[] = byRank([1, 2])) {
  const result = realAdvance.planNextStageDraw({
    tournamentId, stage: targetStage, matches: finals(),
    order: qualifiers.map((candidate) => candidate.teamId), qualifiers, sourceGroupCount: 2,
    sourceStandings: standings, rng: seededDraw(31), teamNames: names,
  });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const previous = { error: null, savedAt: null, advanced: 0 };

function form(fields: Record<string, string | string[]> = {}, stage = sourceId): FormData {
  const data = new FormData();
  data.set('tournamentId', tournamentId);
  data.set('divisionId', divisionId);
  data.set('stageId', stage);
  for (const [name, value] of Object.entries(fields)) {
    for (const entry of Array.isArray(value) ? value : [value]) data.append(name, entry);
  }
  return data;
}

const recordForm = (fields: Record<string, string | string[]>) => form({
  kind: 'disqualified', reason: '  未出賽  ', ...fields,
});

function entriesOf(teamIds: readonly string[]) {
  return teamIds.map((teamId, index) => ({
    stageId: targetId, teamId, seedInStage: index + 1, groupNo: null,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireUser.mockResolvedValue({ id: 'owner' });
  mocks.getTournamentDetail.mockResolvedValue({ id: tournamentId });
  mocks.listDivisionTargets.mockResolvedValue([{ id: divisionId }]);
  mocks.listStagesForDivision.mockResolvedValue([sourceStage, targetStage]);
  mocks.listTeamsForDivision.mockResolvedValue(standings.map((candidate) =>
    ({ id: candidate.teamId, name: names.get(candidate.teamId) })));
  mocks.listMatchesForDivision.mockResolvedValue(finals());
  mocks.listStageEntriesForDivision.mockResolvedValue([]);
  mocks.readScheduleRevision.mockResolvedValue(7);
  mocks.listAdvancementOverrides.mockResolvedValue([]);
  mocks.readCurrentAdvancementSnapshot.mockResolvedValue(null);
  mocks.readWithdrawnAdvancementSnapshot.mockResolvedValue(null);
  mocks.placementSeedsForStageData.mockReturnValue(new Map());
  mocks.planStagePropagation.mockReturnValue({ voided: [], blocked: [], updates: [] });
  mocks.buildStageStandings.mockReturnValue({ tables: [1, 2].map((group) => ({
    group,
    standings: standings.filter((candidate) => candidate.group === group).map((candidate) => ({
      teamId: candidate.teamId, rank: candidate.rank, ...candidate.ranking,
    })),
  })) });
  mocks.planAdvancement.mockReturnValue(plan());
  mocks.planNextStageDraw.mockImplementation(realAdvance.planNextStageDraw);
  mocks.cryptoRng.mockImplementation(() => seededDraw(31));
  mocks.applyAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
  mocks.overrideAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
  mocks.revertAdvancementOverrideAtomically.mockResolvedValue({ ok: true, revision: 8 });
  mocks.redrawAdvancementAtomically.mockResolvedValue({ ok: true, revision: 8 });
});

function sentTeamIds(call: { entries: Array<{ team_id: string }> }): string[] {
  return call.entries.map((entry) => entry.team_id).sort();
}

describe('advanceToNextStage with adjustment records', () => {
  it('applies the replacement and rewrites the saved draw instead of drawing again', async () => {
    const saved = savedDraw();
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(saved.advancementSnapshot);
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);

    const result = await advanceToNextStage(previous, form());

    expect(result.error).toBeNull();
    expect(mocks.listAdvancementOverrides).toHaveBeenCalledWith(tournamentId, [sourceId]);
    expect(mocks.planNextStageDraw).toHaveBeenCalledWith(expect.objectContaining({
      order: expect.arrayContaining([g1r3]),
      overridePairs: [{ from: g1r2, to: g1r3 }],
      removedTeamIds: [g1r2],
    }));
    const [, , , entries, fills, snapshot] = mocks.applyAdvancementAtomically.mock.calls[0]!;
    expect(sentTeamIds({ entries })).toEqual([g1r1, g1r3, g2r1, g2r2].sort());
    const was = saved.advancementSnapshot!;
    expect(snapshot.firstRound).toEqual(was.firstRound.map((slot) => ({
      ...slot,
      teamAId: slot.teamAId === g1r2 ? g1r3 : slot.teamAId,
      teamBId: slot.teamBId === g1r2 ? g1r3 : slot.teamBId,
    })));
    expect(fills).toHaveLength(saved.fills.length);
  });

  it('refuses to send while a record has no usable replacement', async () => {
    // The replacement qualified on its own after a score fix.
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r1)]);

    const result = await advanceToNextStage(previous, form());

    expect(result.error).toContain('已自然晉級');
    expect(mocks.planNextStageDraw).not.toHaveBeenCalled();
    expect(mocks.applyAdvancementAtomically).not.toHaveBeenCalled();
  });

  it('without records the draw input and the RPC arguments are those of a plain send', async () => {
    const result = await advanceToNextStage(previous, form());

    expect(result.error).toBeNull();
    const expected = savedDraw();
    const [scope, userId, revision, entries, fills, snapshot] = mocks.applyAdvancementAtomically.mock.calls[0]!;
    expect(scope).toEqual({ tournamentId, divisionId, stageId: targetId });
    expect([userId, revision]).toEqual(['owner', 7]);
    expect({ entries, fills }).toEqual(buildAdvancementPayload(expected.entryRows, expected.fills, []));
    expect(snapshot).toEqual(expected.advancementSnapshot);
    expect(mocks.planNextStageDraw).toHaveBeenCalledWith(expect.objectContaining({
      overridePairs: [], removedTeamIds: [],
    }));
  });
});

describe('recordAdvancementOverride', () => {
  it('replaces a team: RPC gets the trimmed reason, the swapped list and the rewritten draw', async () => {
    const saved = savedDraw();
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(saved.advancementSnapshot);
    mocks.listStageEntriesForDivision.mockResolvedValue(entriesOf(saved.entryRows.map((row) => row.team_id)));

    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3 }));

    expect(result.error).toBeNull();
    expect(result.savedAt).not.toBeNull();
    expect(mocks.applyAdvancementAtomically).not.toHaveBeenCalled();
    const call = mocks.overrideAdvancementAtomically.mock.calls[0]![0];
    expect(call).toMatchObject({
      tournamentId, targetStageId: targetId, expectedRevision: 7, teamId: g1r2,
      kind: 'disqualified', replacementTeamId: g1r3, reason: '未出賽',
    });
    expect(sentTeamIds(call)).toEqual([g1r1, g1r3, g2r1, g2r2].sort());
    expect(call.advancementSnapshot.qualified.map((row: { teamId: string }) => row.teamId))
      .not.toContain(g1r2);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/t/${tournamentId}/d/${divisionId}/standings`);
  });

  it('works out the picks from the list the receiving stage holds when places are contested', async () => {
    // Three places: both group winners plus one of the two runners-up.
    mocks.planAdvancement.mockReturnValue(plan({
      advanceCount: 3, qualified: byRank([1]), contenders: byRank([2]), openPlaces: 1,
    }));
    mocks.listAdvancementOverrides.mockResolvedValue([record(g2r2, g2r3)]);
    // The director picked g2-2, who was then disqualified: g2-3 sits in the list.
    mocks.listStageEntriesForDivision.mockResolvedValue(entriesOf([g1r1, g2r1, g2r3]));
    mocks.planNextStageDraw.mockReturnValue({ ok: false, error: 'stop here' });

    const result = await recordAdvancementOverride(previous, recordForm({
      teamId: g1r1, replacementTeamId: g1r2,
      // A stale form pick must not matter once the stage holds the list.
      pick: [g1r2],
    }));

    expect(result.error).toBe('stop here');
    const input = mocks.planNextStageDraw.mock.calls[0]![0];
    expect([...input.order].sort()).toEqual([g1r2, g2r1, g2r3].sort());
    expect(input.overridePairs).toEqual(expect.arrayContaining([
      { from: g2r2, to: g2r3 }, { from: g1r1, to: g1r2 },
    ]));
    expect([...input.removedTeamIds].sort()).toEqual([g1r1, g2r2].sort());
  });

  it('before the list is sent, the form picks decide the contested places', async () => {
    mocks.planAdvancement.mockReturnValue(plan({
      advanceCount: 3, qualified: byRank([1]), contenders: byRank([2]), openPlaces: 1,
    }));
    mocks.planNextStageDraw.mockReturnValue({ ok: false, error: 'stop here' });

    await recordAdvancementOverride(previous, recordForm({
      teamId: g1r1, replacementTeamId: g1r2, pick: [g2r2],
    }));
    // g1-2 is contending but not picked, so it is a legal replacement of g1-1.
    expect([...mocks.planNextStageDraw.mock.calls[0]![0].order].sort())
      .toEqual([g1r2, g2r1, g2r2].sort());

    mocks.planNextStageDraw.mockClear();
    const refused = await recordAdvancementOverride(previous, recordForm({
      teamId: g1r1, replacementTeamId: g1r2, pick: [],
    }));
    expect(refused.error).toContain('還有 1 個名額');
    expect(mocks.planNextStageDraw).not.toHaveBeenCalled();
  });

  it('choosing another replacement for a team that already has a record keeps the old pair for the draw rewrite', async () => {
    const swapped = byRank([1, 2]).map((candidate) =>
      candidate.teamId === g1r2 ? { ...candidate, teamId: g1r3 } : candidate);
    const saved = savedDraw(swapped);
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(saved.advancementSnapshot);
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);
    mocks.listStageEntriesForDivision.mockResolvedValue(entriesOf(saved.entryRows.map((row) => row.team_id)));
    // Only g1-4 would do, but there is none: the group has three teams.
    const refused = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g2r3 }));
    expect(refused.error).toContain('不得作為替補');

    // g1-3 is its own current replacement and is free once the record is replaced.
    const result = await recordAdvancementOverride(previous, recordForm({
      teamId: g1r2, replacementTeamId: g1r3, kind: 'withdrawn',
    }));
    expect(result.error).toBeNull();
    expect(mocks.overrideAdvancementAtomically.mock.calls[0]![0]).toMatchObject({
      teamId: g1r2, kind: 'withdrawn', replacementTeamId: g1r3,
    });
  });

  it.each([
    ['from another group', g2r3],
    ['already on the list', g2r1],
    ['the removed team itself', g1r2],
    ['not a team of this division', '99999999-0000-4000-8000-000000000009'],
  ])('refuses a replacement %s before any RPC', async (_label, replacementTeamId) => {
    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId }));

    expect(result.error).toContain('不得作為替補');
    expect(mocks.overrideAdvancementAtomically).not.toHaveBeenCalled();
  });

  it('refuses a best-next filler of the saved draw as replacement', async () => {
    const saved = savedDraw();
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue({
      ...saved.advancementSnapshot!,
      fillers: [{ teamId: g1r3, group: 1, rank: 3, order: 1 }],
    });

    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3 }));

    expect(result.error).toContain('不得作為替補');
    expect(mocks.overrideAdvancementAtomically).not.toHaveBeenCalled();
  });

  it('refuses a team that is not on the list', async () => {
    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r3, replacementTeamId: g1r2 }));

    expect(result.error).toContain('不在晉級名單');
    expect(mocks.overrideAdvancementAtomically).not.toHaveBeenCalled();
  });

  it('does not call the RPC once a receiving match has started', async () => {
    for (const started of [{ status: 'playing' }, { status: 'pending', scoreA: 3 }]) {
      mocks.listMatchesForDivision.mockResolvedValue([{ ...finals()[0]!, ...started }, ...finals().slice(1)]);

      const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3 }));
      const reverted = await revertAdvancementOverride(previous, form({ teamId: g1r2, reason: '誤植' }));

      expect(result.error).toBe(OVERRIDE_STARTED_ERROR);
      expect(reverted.error).toBe(OVERRIDE_STARTED_ERROR);
    }
    expect(mocks.overrideAdvancementAtomically).not.toHaveBeenCalled();
    expect(mocks.revertAdvancementOverrideAtomically).not.toHaveBeenCalled();
  });

  it('shows the same sentence for the database refusing on timing', async () => {
    mocks.overrideAdvancementAtomically.mockResolvedValue({ ok: false, code: 'blocked_dependency' });
    mocks.revertAdvancementOverrideAtomically.mockResolvedValue({ ok: false, code: 'blocked_dependency' });

    const recorded = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3 }));
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);
    const reverted = await revertAdvancementOverride(previous, form({ teamId: g1r2, reason: '誤植' }));

    expect(recorded.error).toBe(OVERRIDE_STARTED_ERROR);
    expect(reverted.error).toBe(OVERRIDE_STARTED_ERROR);
  });

  it('uses the standard words for other database codes', async () => {
    mocks.overrideAdvancementAtomically.mockResolvedValue({ ok: false, code: 'stale_revision' });

    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3 }));

    expect(result.error).toContain('賽程已變更');
  });

  it.each([
    ['no reason', { reason: '   ' }],
    ['an over-long reason', { reason: 'x'.repeat(201) }],
    ['an unknown kind', { kind: 'cheated' }],
    ['a malformed team id', { teamId: 'not-a-uuid' }],
  ])('refuses %s without touching the database', async (_label, fields) => {
    const result = await recordAdvancementOverride(previous, recordForm({
      teamId: g1r2, replacementTeamId: g1r3, ...fields,
    }));

    expect(result.error).not.toBeNull();
    expect(mocks.overrideAdvancementAtomically).not.toHaveBeenCalled();
  });

  it('accepts the longest reason', async () => {
    const result = await recordAdvancementOverride(previous, recordForm({
      teamId: g1r2, replacementTeamId: g1r3, reason: '長'.repeat(200),
    }));

    expect(result.error).toBeNull();
  });

  it('is not reachable for another owner\'s tournament', async () => {
    mocks.getTournamentDetail.mockResolvedValue(null);

    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3 }));

    expect(result.error).toContain('找不到');
    expect(mocks.overrideAdvancementAtomically).not.toHaveBeenCalled();
  });
});

describe('revertAdvancementOverride', () => {
  it('keeps the reverted pair for the draw rewrite but not for the removed teams', async () => {
    const swapped = byRank([1, 2]).map((candidate) => {
      if (candidate.teamId === g1r2) return { ...candidate, teamId: g1r3 };
      if (candidate.teamId === g2r2) return { ...candidate, teamId: g2r3 };
      return candidate;
    });
    const saved = savedDraw(swapped);
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(saved.advancementSnapshot);
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3), record(g2r2, g2r3)]);
    mocks.listStageEntriesForDivision.mockResolvedValue(entriesOf(saved.entryRows.map((row) => row.team_id)));

    const result = await revertAdvancementOverride(previous, form({ teamId: g1r2, reason: '  誤判  ' }));

    expect(result.error).toBeNull();
    expect(mocks.planNextStageDraw).toHaveBeenCalledWith(expect.objectContaining({
      overridePairs: expect.arrayContaining([{ from: g1r2, to: g1r3 }, { from: g2r2, to: g2r3 }]),
      removedTeamIds: [g2r2],
    }));
    const call = mocks.revertAdvancementOverrideAtomically.mock.calls[0]![0];
    expect(call).toMatchObject({ tournamentId, targetStageId: targetId, expectedRevision: 7, teamId: g1r2, reason: '誤判' });
    // g1-2 is back, g2-3 still holds its seat.
    expect(sentTeamIds(call)).toEqual([g1r1, g1r2, g2r1, g2r3].sort());
    expect(call.advancementSnapshot.qualified.map((row: { teamId: string }) => row.teamId))
      .toEqual(expect.arrayContaining([g1r2, g2r3]));
    expect(call.advancementSnapshot.qualified.map((row: { teamId: string }) => row.teamId))
      .not.toContain(g1r3);
  });

  it('can revert a record whose replacement qualified on its own', async () => {
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r1)]);

    const result = await revertAdvancementOverride(previous, form({ teamId: g1r2, reason: '改回' }));

    expect(result.error).toBeNull();
    expect(mocks.revertAdvancementOverrideAtomically).toHaveBeenCalledTimes(1);
  });

  it('needs a reason and an existing record', async () => {
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);

    const noReason = await revertAdvancementOverride(previous, form({ teamId: g1r2, reason: ' ' }));
    const noRecord = await revertAdvancementOverride(previous, form({ teamId: g2r2, reason: '誤植' }));

    expect(noReason.error).toContain('原因');
    expect(noRecord.error).toContain('找不到');
    expect(mocks.revertAdvancementOverrideAtomically).not.toHaveBeenCalled();
  });

  it('without other records the draw input is that of a plain send', async () => {
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);

    await revertAdvancementOverride(previous, form({ teamId: g1r2, reason: '誤植' }));

    const expected = savedDraw();
    const call = mocks.revertAdvancementOverrideAtomically.mock.calls[0]![0];
    expect({ entries: call.entries, fills: call.fills })
      .toEqual(buildAdvancementPayload(expected.entryRows, expected.fills, []));
    expect(call.advancementSnapshot).toEqual(expected.advancementSnapshot);
  });
});

describe('redrawAdvancement with adjustment records', () => {
  const redrawForm = () => form({ reason: '  重抽  ' }, targetId);
  const swappedQualifiers = byRank([1, 2]).map((candidate) =>
    candidate.teamId === g1r2 ? { ...candidate, teamId: g1r3 } : candidate);

  it('compares the list with the records applied against the saved draw', async () => {
    const saved = savedDraw(swappedQualifiers);
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(saved.advancementSnapshot);
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);

    const result = await redrawAdvancement(previous, redrawForm());

    expect(result.error).toBeNull();
    expect(mocks.planNextStageDraw).toHaveBeenCalledWith(expect.objectContaining({
      order: expect.arrayContaining([g1r3]), removedTeamIds: [g1r2],
    }));
    expect(mocks.planNextStageDraw.mock.calls[0]![0]).not.toHaveProperty('savedAdvancementSnapshot');
    const [, , , reason, entries, , snapshot] = mocks.redrawAdvancementAtomically.mock.calls[0]!;
    expect(reason).toBe('重抽');
    expect(sentTeamIds({ entries })).toEqual([g1r1, g1r3, g2r1, g2r2].sort());
    expect(snapshot.qualified.map((row: { teamId: string }) => row.teamId)).not.toContain(g1r2);
  });

  it('refuses when the saved draw no longer matches the list the records give', async () => {
    // Record says g1-3 sits in g1-2\'s seat, but the saved draw still has g1-2.
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(savedDraw().advancementSnapshot);
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);

    const result = await redrawAdvancement(previous, redrawForm());

    expect(result.error).toContain('已變更');
    expect(mocks.redrawAdvancementAtomically).not.toHaveBeenCalled();
  });

  it('refuses while a record has no usable replacement', async () => {
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(savedDraw().advancementSnapshot);
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r1)]);

    const result = await redrawAdvancement(previous, redrawForm());

    expect(result.error).toContain('已自然晉級');
    expect(mocks.redrawAdvancementAtomically).not.toHaveBeenCalled();
  });

  it('without records it redraws exactly as before', async () => {
    const saved = savedDraw();
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(saved.advancementSnapshot);

    const result = await redrawAdvancement(previous, redrawForm());

    expect(result.error).toBeNull();
    const [scope, userId, revision, reason, entries, fills, snapshot] = mocks.redrawAdvancementAtomically.mock.calls[0]!;
    expect(scope).toEqual({ tournamentId, divisionId, stageId: targetId });
    expect([userId, revision, reason]).toEqual(['owner', 7, '重抽']);
    expect(entries).toEqual(buildAdvancementPayload(saved.entryRows, [], []).entries);
    expect(fills).toHaveLength(saved.advancementSnapshot!.firstRound.length);
    expect(snapshot).toEqual(saved.advancementSnapshot);
  });
});


describe('elimination source replacements', () => {
  async function setup() {
    const propagation = await vi.importActual<typeof import('./propagate')>('./propagate');
    const results = await vi.importActual<typeof import('./results')>('./results');
    const mockedResults = await import('./results');
    vi.mocked(mockedResults.countOutstanding).mockImplementation(results.countOutstanding);
    mocks.placementSeedsForStageData.mockImplementation(propagation.placementSeedsForStageData);
    mocks.planStagePropagation.mockImplementation(propagation.planStagePropagation);
    const ids = [g1r1, g1r2, g1r3, g2r1];
    const source: StageRecord = { ...sourceStage, format: 'single_elim',
      config: { ...defaultStageConfig('single_elim'), placementScope: 2, advanceCount: 2 } };
    const target: StageRecord = { ...targetStage, config: { ...targetStage.config, pairingRule: 'avoid-v1' } };
    const rows = [
      ['se:r1:m1', g1r1, g2r1],
      ['se:r1:m2', g1r2, g1r3],
      ['se:r2:m1', g1r1, g1r2],
    ].map(([matchKey, teamAId, teamBId], i): MatchRecord => ({
      ...finals()[0]!, id: `source-${i}`, stageId: sourceId, matchKey,
      roundNo: i === 2 ? 2 : 1, teamAId, teamBId, scoreA: 13, scoreB: 7, status: 'done',
    }));
    mocks.listStagesForDivision.mockResolvedValue([source, target]);
    mocks.listMatchesForDivision.mockResolvedValue([...rows, ...finals()]);
    mocks.listStageEntriesForDivision.mockResolvedValue(ids.map((teamId, i) => ({
      stageId: sourceId, teamId, seedInStage: i + 1, groupNo: null,
    })));
    mocks.listTeamsForDivision.mockResolvedValue(ids.map((id, i) => ({ id, name: id, teamNo: i + 1, seed: i + 1 })));
  }

  it.each(['disqualified', 'withdrawn'])('accepts an eliminated replacement for a %s qualifier', async (kind) => {
    await setup();
    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3, kind }));
    expect(result.error).toBeNull();
    expect(mocks.overrideAdvancementAtomically).toHaveBeenCalled();
  });

  it.each([g1r1, g1r2, '99999999-0000-4000-8000-000000000009'])('rejects illegal elimination replacement %s', async (replacementTeamId) => {
    await setup();
    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId }));
    expect(result.error).toContain('不得作為替補');
    expect(mocks.overrideAdvancementAtomically).not.toHaveBeenCalled();
  });
});

// U2b uses real list resolution, reseating and draw planning all the way to the RPC boundary.
describe('withdrawn seat reuse confirmation and preview actions', () => {
  async function setup(kind: 'reuse' | 'blocked' | 'none' | 'current' = 'reuse') {
    const snapshot = savedDraw().advancementSnapshot!;
    if (kind === 'current') mocks.readCurrentAdvancementSnapshot.mockResolvedValue(snapshot);
    else if (kind !== 'none') mocks.readWithdrawnAdvancementSnapshot.mockResolvedValue({ snapshot, version: 3 });
    if (kind === 'blocked') {
      // Same total, but one outgoing from group 1 and one incoming into group 2.
      mocks.planAdvancement.mockReturnValue(plan({ qualified: byRank([1, 2]).map((q) => q.teamId === g1r2 ? { ...q, teamId: g2r3, group: 2, rank: 3 } : q) }));
    }
    return previewSeatReuse(form());
  }
  it.each([
    ['current', undefined, true], ['current', 'reuse', false], ['current', 'redraw', false],
    ['none', undefined, true], ['none', 'reuse', false], ['none', 'redraw', false],
    ['reuse', 'reuse', true], ['reuse', 'redraw', true], ['blocked', 'redraw', true],
    ['blocked', 'reuse', false], ['reuse', undefined, false], ['blocked', undefined, false],
  ] as const)('table row: %s with %s permits writing = %s', async (kind, seatMode, writes) => {
    const preview = await setup(kind);
    const data = form(seatMode ? { seatMode, seatPlanKey: preview.seatPlanKey! } : {});
    const result = await advanceToNextStage(previous, data);
    if (writes) {
      expect(result.error).toBeNull(); expect(mocks.applyAdvancementAtomically).toHaveBeenCalledOnce();
    } else {
      expect(result.error).toContain('賽程已變更'); expect(mocks.applyAdvancementAtomically).not.toHaveBeenCalled();
    }
  });
  it.each(['reuse', 'blocked'] as const)('rejects a mismatched confirmation key (%s)', async (kind) => {
    await setup(kind);
    const result = await advanceToNextStage(previous, form({ seatMode: 'redraw', seatPlanKey: 'stale' }));
    expect(result.error).toContain('賽程已變更'); expect(mocks.applyAdvancementAtomically).not.toHaveBeenCalled();
  });
  it('writes exactly the reseated snapshot and keeps preview team ids private', async () => {
    await setup();
    const changed = byRank([1, 2]).map((q) => q.teamId === g1r2 ? { ...q, teamId: g1r3 } : q);
    mocks.planAdvancement.mockReturnValue(plan({ qualified: changed }));
    const preview = await previewSeatReuse(form());
    expect(preview).toMatchObject({ kind: 'reuse', error: null, swaps: [{ outTeam: names.get(g1r2), inTeam: names.get(g1r3) }] });
    expect(JSON.stringify(preview)).not.toContain(g1r2);
    const { loadAdvanceContext, planSeatReuse } = await import('@/app/(app)/t/[id]/standings/advancement-core');
    const loaded = await loadAdvanceContext(form()); if (!loaded.ok) throw new Error(loaded.error);
    const planned = planSeatReuse(loaded.ctx, { qualifiers: changed }); if (planned.kind !== 'reuse') throw new Error(planned.kind);
    await advanceToNextStage(previous, form({ seatMode: 'reuse', seatPlanKey: preview.seatPlanKey! }));
    expect(mocks.applyAdvancementAtomically.mock.calls[0][5]).toEqual(planned.snapshot);
  });
  it('uses the same selected open-place picks for preview and submit', async () => {
    mocks.planAdvancement.mockReturnValue(plan({ qualified: byRank([1]), contenders: byRank([2]), openPlaces: 2 }));
    mocks.readWithdrawnAdvancementSnapshot.mockResolvedValue({ snapshot: savedDraw().advancementSnapshot!, version: 4 });
    const picks = [g1r2, g2r2];
    const preview = await previewSeatReuse(form({ pick: picks }));
    expect(preview.kind).toBe('reuse');
    const result = await advanceToNextStage(previous, form({ pick: picks, seatMode: 'reuse', seatPlanKey: preview.seatPlanKey! }));
    expect(result.error).toBeNull(); expect(mocks.applyAdvancementAtomically).toHaveBeenCalledOnce();
    expect((await previewSeatReuse(form({ pick: [g1r2] }))).error).not.toBeNull();
  });
  it('supports overrides that existed before withdrawal, keeping their assigned labels', async () => {
    const qualifiers = byRank([1, 2]).map((q) => q.teamId === g1r2 ? { ...q, teamId: g1r3 } : q);
    mocks.listAdvancementOverrides.mockResolvedValue([record(g1r2, g1r3)]);
    const snapshot = savedDraw(qualifiers).advancementSnapshot!;
    mocks.readWithdrawnAdvancementSnapshot.mockResolvedValue({ snapshot, version: 5 });
    const preview = await previewSeatReuse(form());
    expect(preview).toMatchObject({ kind: 'reuse', swaps: [] });
    const result = await advanceToNextStage(previous, form({ seatMode: 'reuse', seatPlanKey: preview.seatPlanKey! }));
    expect(result.error).toBeNull(); expect(mocks.applyAdvancementAtomically.mock.calls[0][5]).toEqual(snapshot);
    expect(snapshot.qualified).toContainEqual({ teamId: g1r3, group: 1, rank: 2 });
  });
  it('returns a generic error when a swap team has no name', async () => {
    await setup();
    mocks.planAdvancement.mockReturnValue(plan({ qualified: byRank([1, 2]).map((q) => q.teamId === g1r2 ? { ...q, teamId: g1r3 } : q) }));
    mocks.listTeamsForDivision.mockResolvedValue(standings.filter((q) => q.teamId !== g1r2).map((q) => ({ id: q.teamId, name: names.get(q.teamId) })));
    expect(await previewSeatReuse(form())).toMatchObject({ kind: 'none', error: '無法儲存，請稍後再試。', swaps: [], seatPlanKey: null });
  });
  it('reads withdrawal inside the revision guard, but skips it if a current snapshot exists', async () => {
    await setup('current'); expect(mocks.readWithdrawnAdvancementSnapshot).not.toHaveBeenCalled();
    mocks.readCurrentAdvancementSnapshot.mockResolvedValue(null);
    mocks.readWithdrawnAdvancementSnapshot.mockImplementation(async () => {
      mocks.readScheduleRevision.mockResolvedValue(8); return { snapshot: savedDraw().advancementSnapshot!, version: 3 };
    });
    expect((await previewSeatReuse(form())).error).toContain('賽程已變更');
  });
  it('changes the plan key when the latest withdrawn version changes', async () => {
    const preview = await setup();
    mocks.readWithdrawnAdvancementSnapshot.mockResolvedValue({ snapshot: savedDraw().advancementSnapshot!, version: 4 });
    expect((await previewSeatReuse(form())).seatPlanKey).not.toBe(preview.seatPlanKey);
    expect(preview.seatPlanKey).toMatch(/^[a-f0-9]{64}$/);
  });
  it('keeps the issue 168 adjustment after withdrawal on its original redraw path', async () => {
    await setup();
    const result = await recordAdvancementOverride(previous, recordForm({ teamId: g1r2, replacementTeamId: g1r3 }));
    expect(result.error).toBeNull(); expect(mocks.overrideAdvancementAtomically).toHaveBeenCalledOnce();
    expect(mocks.planNextStageDraw).toHaveBeenLastCalledWith(expect.objectContaining({ savedAdvancementSnapshot: null }));
    // A supplied saved draw would consume no RNG. This path still draws afresh.
    const input = mocks.planNextStageDraw.mock.calls.at(-1)![0]; const rng = vi.fn(seededDraw(71));
    expect(realAdvance.planNextStageDraw({ ...input, rng }).ok).toBe(true); expect(rng).toHaveBeenCalled();
  });
  it('board preview exposes actual positions for reuse, random mode for redraw or an omitted mode', async () => {
    await setup();
    const { previewAdvancement } = await import('@/app/(board)/board/[id]/preview-actions');
    const reuse = await previewAdvancement(form(), 'reuse');
    expect(reuse.random).toBe(false); expect(reuse.fills.length).toBeGreaterThan(0);
    expect(reuse.seatReuse?.kind).toBe('reuse');
    expect(reuse.seatPlanKey).toBe((await previewSeatReuse(form())).seatPlanKey);
    const redraw = await previewAdvancement(form(), 'redraw');
    expect(redraw.random).toBe(true); expect(redraw.fills).toEqual([]);
    expect(redraw.seatReuse).toEqual(reuse.seatReuse);
    expect((await previewAdvancement(form())).random).toBe(true);
  });
});
