/**
 * #168 S1: the director removes a team from the advancement list and a
 * replacement takes its seat. Pure logic only: `applyAdvancementOverrides`,
 * `replacementCandidates`/`suggestReplacement`, the saved-draw rewrite in
 * `planNextStageDraw`, and the overall placements (ADR 0012).
 */
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { StageConfig } from '@/lib/engine';
import { generateSingleElimination } from '@/lib/engine';

import {
  applyAdvancementOverrides,
  planNextStageDraw,
  replacementCandidates,
  resolveAdvancement,
  suggestReplacement,
  type AdvancementCandidate,
  type AdvancementDrawSnapshot,
  type AdvancementOverride,
  type AdvancementPlan,
  type NextStageInput,
} from './advance';
import { defaultStageConfig } from './config';
import { deriveOverallPlacements } from './overall';
import { placeholderEntrants } from './types';
import type { MatchRecord, StageRecord } from './types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function seededDraw(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** `gN-rM`: group N, finishing rank M. Rank 1 has better stats than rank 2, and so on. */
function standingsOf(groupCount: number, ranks: number): AdvancementCandidate[] {
  return Array.from({ length: ranks }, (_unused, rankIndex) =>
    Array.from({ length: groupCount }, (_unusedGroup, groupIndex) => ({
      teamId: `g${groupIndex + 1}-r${rankIndex + 1}`,
      group: groupIndex + 1,
      rank: rankIndex + 1,
      ranking: {
        won: ranks - rankIndex,
        pointsDiff: 40 - rankIndex * 10 - groupIndex,
        pointsFor: 60 - rankIndex * 5,
      },
    })),
  ).flat();
}

const topRanks = (standings: readonly AdvancementCandidate[], ranks: number) =>
  standings.filter((candidate) => candidate.rank <= ranks);

function override(
  teamId: string,
  replacementTeamId: string,
  createdAt = '2026-10-21T10:00:00.000Z',
  kind: AdvancementOverride['kind'] = 'disqualified',
): AdvancementOverride {
  return { stageId: 'stage-1', teamId, kind, replacementTeamId, createdAt };
}

function target(byeRule?: 'draw' | 'fill-best-next'): StageRecord {
  return {
    id: 'stage-2',
    stageOrder: 2,
    name: '決賽',
    format: 'single_elim',
    divisionId: 'div-1',
    status: 'draft',
    config: {
      ...defaultStageConfig('single_elim'),
      pairingRule: 'draw-v1',
      ...(byeRule === undefined ? {} : { byeRule }),
    },
  };
}

function drawnFinals(stage: StageRecord, advanceCount: number): MatchRecord[] {
  const bracket = generateSingleElimination(placeholderEntrants(advanceCount), stage.config);
  return bracket.matches.map((match, index) => ({
    id: `f${index + 1}`,
    stageId: stage.id,
    matchKey: match.key,
    roundNo: match.round,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: match.a.kind === 'bye' || match.b.kind === 'bye' ? null : index + 1,
    courtNo: match.a.kind === 'bye' || match.b.kind === 'bye' ? null : 2,
    scheduledAt: match.a.kind === 'bye' || match.b.kind === 'bye' ? null : '2026-08-01T14:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
  }));
}

interface DrawFixture {
  stage: StageRecord;
  standings: AdvancementCandidate[];
  groupCount: number;
  advancePerGroup: number;
}

function baseInput(fixture: DrawFixture, qualifiers: readonly AdvancementCandidate[]): NextStageInput {
  return {
    tournamentId: 'tour-1',
    stage: fixture.stage,
    matches: drawnFinals(fixture.stage, fixture.groupCount * fixture.advancePerGroup),
    order: qualifiers.map((candidate) => candidate.teamId),
    qualifiers,
    sourceGroupCount: fixture.groupCount,
    sourceStandings: fixture.standings,
    teamNames: new Map(fixture.standings.map((candidate) => [candidate.teamId, candidate.teamId])),
  };
}

function firstDraw(fixture: DrawFixture, seed = 31) {
  const qualifiers = topRanks(fixture.standings, fixture.advancePerGroup);
  const result = planNextStageDraw({ ...baseInput(fixture, qualifiers), rng: seededDraw(seed) });
  if (!result.ok) throw new Error(result.error);
  const snapshot = result.value.advancementSnapshot;
  if (snapshot === undefined) throw new Error('missing snapshot');
  return { qualifiers, result: result.value, snapshot };
}

/** Apply records on top of the derived list the way the action will. */
function applied(qualifiers: readonly AdvancementCandidate[], overrides: readonly AdvancementOverride[]) {
  return applyAdvancementOverrides(
    { order: qualifiers.map((candidate) => candidate.teamId), qualifiers },
    overrides,
  );
}

function swapIds<T extends string | null>(id: T, from: string, to: string): T | string {
  return id === from ? to : id;
}

// ---------------------------------------------------------------------------
// applyAdvancementOverrides
// ---------------------------------------------------------------------------

describe('applyAdvancementOverrides', () => {
  const standings = standingsOf(3, 4);
  const qualifiers = topRanks(standings, 2).map((candidate, index) => ({ ...candidate, order: index + 1 }));

  it('puts the replacement in the removed team seat and keeps everything else of the seat', () => {
    const result = applied(qualifiers, [override('g1-r2', 'g1-r3')]);
    const index = qualifiers.findIndex((candidate) => candidate.teamId === 'g1-r2');

    expect(result.order[index]).toBe('g1-r3');
    expect(result.qualifiers[index]).toEqual({ ...qualifiers[index], teamId: 'g1-r3' });
    expect(result.qualifiers[index]).toMatchObject({ group: 1, rank: 2, order: index + 1 });
    expect(result.qualifiers[index]?.ranking).toEqual(qualifiers[index]?.ranking);
    expect(result.order).toHaveLength(qualifiers.length);
    expect(result.order.filter((teamId) => teamId !== 'g1-r3')).toEqual(
      qualifiers.map((candidate) => candidate.teamId).filter((teamId) => teamId !== 'g1-r2'),
    );
    expect(result.statuses.get('g1-r2')).toBe('applied');
    expect(result.blockedReason).toBeNull();
  });

  it('does not touch its inputs', () => {
    const before = JSON.parse(JSON.stringify(qualifiers));
    const order = qualifiers.map((candidate) => candidate.teamId);
    applyAdvancementOverrides({ order, qualifiers }, [override('g1-r2', 'g1-r3')]);
    expect(qualifiers).toEqual(before);
    expect(order).toEqual(before.map((candidate: AdvancementCandidate) => candidate.teamId));
  });

  it('chains: A→B then B→C leaves C in the seat of A, whatever order the records come in', () => {
    const records = [
      override('g1-r2', 'g1-r3', '2026-10-21T10:00:00.000Z'),
      override('g1-r3', 'g1-r4', '2026-10-21T11:00:00.000Z'),
    ];
    for (const list of [records, [...records].reverse()]) {
      const result = applied(qualifiers, list);
      const index = qualifiers.findIndex((candidate) => candidate.teamId === 'g1-r2');
      expect(result.order[index]).toBe('g1-r4');
      expect(result.qualifiers[index]).toMatchObject({ teamId: 'g1-r4', group: 1, rank: 2 });
      expect(result.order).not.toContain('g1-r2');
      expect(result.order).not.toContain('g1-r3');
      expect(result.statuses.get('g1-r2')).toBe('applied');
      expect(result.statuses.get('g1-r3')).toBe('applied');
      expect(result.blockedReason).toBeNull();
    }
  });

  it('records created at the same instant apply in team id order', () => {
    const same = '2026-10-21T10:00:00.000Z';
    const result = applied(qualifiers, [
      override('g2-r2', 'g2-r3', same),
      override('g1-r2', 'g1-r3', same),
    ]);
    expect(result.statuses.get('g1-r2')).toBe('applied');
    expect(result.statuses.get('g2-r2')).toBe('applied');
    expect(result.order).toContain('g1-r3');
    expect(result.order).toContain('g2-r3');
  });

  it('a replacement that qualified on its own blocks, and the removed team is still off the list', () => {
    // A score fix lifted g1-r3 into the list on its own.
    const withNatural = [...qualifiers, { ...standings.find((c) => c.teamId === 'g1-r3')! }];
    const result = applyAdvancementOverrides(
      { order: withNatural.map((candidate) => candidate.teamId), qualifiers: withNatural },
      [override('g1-r2', 'g1-r3')],
      new Map([['g1-r2', '甲隊'], ['g1-r3', '乙隊']]),
    );

    expect(result.statuses.get('g1-r2')).toBe('needs-new-replacement');
    expect(result.blockedReason).toContain('甲隊');
    expect(result.blockedReason).toContain('乙隊');
    expect(result.blockedReason).toContain('已自然晉級');
    expect(result.order).not.toContain('g1-r2');
    expect(result.qualifiers.map((candidate) => candidate.teamId)).not.toContain('g1-r2');
    // The natural qualifier stays exactly once.
    expect(result.order.filter((teamId) => teamId === 'g1-r3')).toHaveLength(1);
    expect(result.qualifiers).toHaveLength(withNatural.length - 1);
  });

  it('a removed team that fell out on its own is not replaced and the replacement is not added', () => {
    const result = applied(qualifiers, [override('g1-r3', 'g1-r4')]);

    expect(result.statuses.get('g1-r3')).toBe('removed-not-qualified');
    expect(result.blockedReason).toBeNull();
    expect(result.order).toEqual(qualifiers.map((candidate) => candidate.teamId));
    expect(result.qualifiers).toEqual(qualifiers);
    expect(result.order).not.toContain('g1-r4');
  });

  it('a replacement that is itself removed cannot take a seat', () => {
    // g1-r3 was removed first (it was not qualified), then g1-r2 picked it.
    const result = applied(qualifiers, [
      override('g1-r3', 'g1-r4', '2026-10-21T10:00:00.000Z'),
      override('g1-r2', 'g1-r3', '2026-10-21T11:00:00.000Z'),
    ]);
    expect(result.statuses.get('g1-r2')).toBe('needs-new-replacement');
    expect(result.blockedReason).not.toBeNull();
    expect(result.order).not.toContain('g1-r3');
    expect(result.order).not.toContain('g1-r2');
  });

  it('a removed team is never on the list, whatever the mix of records', () => {
    const scenarios: AdvancementOverride[][] = [
      [override('g1-r1', 'g1-r3')],
      [override('g1-r1', 'g1-r2')],
      [override('g1-r1', 'g1-r1')],
      [override('g1-r4', 'g1-r1')],
      [override('g1-r1', 'g1-r3', '2026-10-21T10:00:00.000Z'), override('g1-r3', 'g1-r1', '2026-10-21T11:00:00.000Z')],
      [override('g1-r1', 'g1-r3', '2026-10-21T10:00:00.000Z'), override('g2-r1', 'g1-r3', '2026-10-21T11:00:00.000Z')],
    ];
    for (const records of scenarios) {
      const result = applied(qualifiers, records);
      const removed = new Set(records.map((record) => record.teamId));
      expect(result.order.some((teamId) => removed.has(teamId))).toBe(false);
      expect(result.qualifiers.some((candidate) => removed.has(candidate.teamId))).toBe(false);
      expect(new Set(result.order).size).toBe(result.order.length);
    }
  });

  it('with no records it returns the same list', () => {
    const result = applied(qualifiers, []);
    expect(result.order).toEqual(qualifiers.map((candidate) => candidate.teamId));
    expect(result.qualifiers).toEqual(qualifiers);
    expect(result.statuses.size).toBe(0);
    expect(result.blockedReason).toBeNull();
  });

  it('works on what resolveAdvancement returns, picks included', () => {
    const plan: AdvancementPlan = {
      advanceCount: 4,
      qualified: qualifiers.slice(0, 3),
      openPlaces: 1,
      contenders: [qualifiers[3]!, qualifiers[4]!],
      outstanding: 0,
      blockedReason: null,
    };
    const resolved = resolveAdvancement(plan, [qualifiers[4]!.teamId]);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const result = applyAdvancementOverrides(resolved, [override(qualifiers[4]!.teamId, 'g1-r4')]);
    expect(result.order).toEqual([...qualifiers.slice(0, 3).map((c) => c.teamId), 'g1-r4']);
    expect(result.qualifiers[3]).toMatchObject({ teamId: 'g1-r4', group: qualifiers[4]!.group, rank: qualifiers[4]!.rank });
  });
});

// ---------------------------------------------------------------------------
// Suggested replacements
// ---------------------------------------------------------------------------

describe('replacementCandidates / suggestReplacement', () => {
  const standings = standingsOf(3, 4);
  const qualifiers = topRanks(standings, 2);
  const base = { sourceStandings: standings, qualifiers, overrides: [] as AdvancementOverride[] };

  it('suggests the next unqualified place of the same group', () => {
    expect(suggestReplacement({ ...base, removedTeamId: 'g1-r2', sameGroupOnly: true })).toBe('g1-r3');
    expect(replacementCandidates({ ...base, removedTeamId: 'g1-r2', sameGroupOnly: true })
      .map((candidate) => candidate.teamId)).toEqual(['g1-r3', 'g1-r4']);
  });

  it('without the same-group limit lists the removed team group first, then by rank', () => {
    expect(replacementCandidates({ ...base, removedTeamId: 'g1-r2', sameGroupOnly: false })
      .map((candidate) => candidate.teamId)).toEqual(['g1-r3', 'g1-r4', 'g2-r3', 'g3-r3', 'g2-r4', 'g3-r4']);
    expect(suggestReplacement({ ...base, removedTeamId: 'g1-r2', sameGroupOnly: false })).toBe('g1-r3');
  });

  it('skips the removed team, teams on the list, other records, and their replacements', () => {
    // g1-r1 was already replaced by g1-r3 (now sitting in the list).
    const listed = qualifiers.map((candidate) =>
      candidate.teamId === 'g1-r1' ? { ...candidate, teamId: 'g1-r3' } : candidate);
    const records = [override('g1-r1', 'g1-r3')];
    const candidates = replacementCandidates({
      sourceStandings: standings, qualifiers: listed, removedTeamId: 'g1-r2', overrides: records, sameGroupOnly: true,
    }).map((candidate) => candidate.teamId);
    expect(candidates).toEqual(['g1-r4']);
    expect(candidates).not.toContain('g1-r1');
    expect(candidates).not.toContain('g1-r3');
    expect(candidates).not.toContain('g1-r2');
  });

  it('skips a team removed by another record even when it never qualified', () => {
    const records = [override('g1-r3', 'g1-r4')];
    expect(replacementCandidates({
      ...base, removedTeamId: 'g1-r2', overrides: records, sameGroupOnly: true,
    })).toEqual([]);
    expect(suggestReplacement({
      ...base, removedTeamId: 'g1-r2', overrides: records, sameGroupOnly: true,
    })).toBeNull();
  });

  it('ignores the removed team own record, so a new replacement can be chosen', () => {
    const own = [override('g1-r2', 'g1-r3')];
    expect(suggestReplacement({
      ...base, removedTeamId: 'g1-r2', overrides: own, sameGroupOnly: true,
    })).toBe('g1-r3');
  });

  it('never suggests or offers a fill-best-next filler', () => {
    const input = { ...base, removedTeamId: 'g1-r2', fillerTeamIds: ['g1-r3'], sameGroupOnly: true };
    expect(suggestReplacement(input)).toBe('g1-r4');
    expect(replacementCandidates(input).map((candidate) => candidate.teamId)).toEqual(['g1-r4']);
  });

  it('one table: the next unqualified place of the table, whoever is removed', () => {
    const table: AdvancementCandidate[] = Array.from({ length: 6 }, (_unused, index) => ({
      teamId: `s${index + 1}`, group: null, rank: index + 1,
    }));
    const input = { sourceStandings: table, qualifiers: table.slice(0, 4), overrides: [], sameGroupOnly: true };
    expect(suggestReplacement({ ...input, removedTeamId: 's2' })).toBe('s5');
    expect(replacementCandidates({ ...input, removedTeamId: 's2' }).map((c) => c.teamId)).toEqual(['s5', 's6']);
  });

  it('group double elimination source: the same group next place path', () => {
    const places: AdvancementCandidate[] = [
      { teamId: 'a1', group: 1, rank: 1 }, { teamId: 'a2', group: 1, rank: 2 },
      { teamId: 'a3', group: 1, rank: 3 }, { teamId: 'a4', group: 1, rank: 4 },
      { teamId: 'b1', group: 2, rank: 1 }, { teamId: 'b2', group: 2, rank: 2 },
      { teamId: 'b3', group: 2, rank: 3 }, { teamId: 'b4', group: 2, rank: 4 },
    ];
    const listed = places.filter((place) => place.rank <= 2);
    expect(suggestReplacement({
      sourceStandings: places, qualifiers: listed, removedTeamId: 'b1', overrides: [], sameGroupOnly: true,
    })).toBe('b3');
    expect(suggestReplacement({
      sourceStandings: places, qualifiers: listed, removedTeamId: 'a2', overrides: [], sameGroupOnly: true,
    })).toBe('a3');
  });

  it('nothing left in the group gives null under the same-group limit, but not without it', () => {
    const short = standings.filter((candidate) => !(candidate.group === 1 && candidate.rank > 2));
    expect(suggestReplacement({ ...base, sourceStandings: short, removedTeamId: 'g1-r2', sameGroupOnly: true })).toBeNull();
    expect(suggestReplacement({ ...base, sourceStandings: short, removedTeamId: 'g1-r2', sameGroupOnly: false })).toBe('g2-r3');
  });
});

// ---------------------------------------------------------------------------
// Draw snapshot rewrite
// ---------------------------------------------------------------------------

describe('planNextStageDraw with director adjustments', () => {
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  /** Re-plan after the records, with a different rng that must not be used. */
  function replan(
    fixture: DrawFixture,
    saved: AdvancementDrawSnapshot,
    records: readonly AdvancementOverride[],
    extra: Partial<NextStageInput> = {},
  ) {
    const derived = topRanks(fixture.standings, fixture.advancePerGroup);
    const list = applied(derived, records);
    return {
      list,
      result: planNextStageDraw({
        ...baseInput(fixture, list.qualifiers),
        rng: seededDraw(999),
        savedAdvancementSnapshot: saved,
        overridePairs: records.map((record) => ({ from: record.teamId, to: record.replacementTeamId })),
        removedTeamIds: records.map((record) => record.teamId),
        ...extra,
      }),
    };
  }

  function expectIdSwapOnly(
    before: AdvancementDrawSnapshot,
    after: AdvancementDrawSnapshot,
    swap: ReadonlyMap<string, string>,
  ) {
    const sub = (id: string | null) => (id === null ? null : swap.get(id) ?? id);
    expect(after.firstRound).toEqual(before.firstRound.map((row) => ({
      matchKey: row.matchKey, teamAId: sub(row.teamAId), teamBId: sub(row.teamBId),
    })));
    expect(after.seeds).toEqual(before.seeds.map((row) => ({ ...row, teamId: sub(row.teamId) })));
    expect(after.byeTeamIds).toEqual(before.byeTeamIds.map((id) => sub(id)));
    expect(after.fillers).toEqual(before.fillers);
    expect(after.inputTeamIds).toEqual(before.inputTeamIds.map((id) => sub(id)!).sort());
    expect(after.method).toBe(before.method);
    expect(after.sourceGroupCount).toBe(before.sourceGroupCount);
    // `qualified` and `seeds` agree on every seat.
    const seatOwner = new Map(after.qualified.map((row) => [`${row.group}:${row.rank}`, row.teamId]));
    for (const seed of after.seeds.filter((row) => row.source === 'qualified')) {
      expect(seatOwner.get(`${seed.group}:${seed.rank}`)).toBe(seed.teamId);
    }
  }

  it('bracket size is a power of two: swaps ids in place and draws nothing again', () => {
    const fixture: DrawFixture = {
      stage: target(), standings: standingsOf(4, 4), groupCount: 4, advancePerGroup: 2,
    };
    const { result: first, snapshot } = firstDraw(fixture);
    const frozen = clone(snapshot);
    const { list, result } = replan(fixture, snapshot, [override('g2-r2', 'g2-r3')]);

    expect(list.blockedReason).toBeNull();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.value.advancementSnapshot!;
    expect(snapshot).toEqual(frozen);
    expect(next).not.toBe(snapshot);
    expectIdSwapOnly(snapshot, next, new Map([['g2-r2', 'g2-r3']]));
    expect(next.qualified).toContainEqual({ teamId: 'g2-r3', group: 2, rank: 2 });
    expect(next.qualified.map((row) => row.teamId)).not.toContain('g2-r2');
    expect(next.inputTeamIds).toEqual([...next.inputTeamIds].sort());
    // The bracket is the same one, only the id differs.
    expect(result.value.fills).toEqual(first.fills.map((fill) => ({
      ...fill,
      teamAId: swapIds(fill.teamAId, 'g2-r2', 'g2-r3'),
      teamBId: swapIds(fill.teamBId, 'g2-r2', 'g2-r3'),
    })));
    const entryTeams = result.value.entryRows.map((row) => row.team_id);
    expect(entryTeams).toContain('g2-r3');
    expect(entryTeams).not.toContain('g2-r2');
    expect(result.value.entryRows.map((row) => row.seed_in_stage))
      .toEqual(first.entryRows.map((row) => row.seed_in_stage));
  });

  it('byeRule draw: the removed team held a bye and the replacement keeps it', () => {
    const fixture: DrawFixture = {
      stage: target('draw'), standings: standingsOf(3, 4), groupCount: 3, advancePerGroup: 2,
    };
    const { result: first, snapshot } = firstDraw(fixture);
    expect(snapshot.byeTeamIds).toHaveLength(2);
    const removed = snapshot.byeTeamIds[0]!;
    const group = Number(removed.slice(1, 2));
    const replacement = `g${group}-r3`;

    const { result } = replan(fixture, snapshot, [override(removed, replacement)]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.value.advancementSnapshot!;
    expectIdSwapOnly(snapshot, next, new Map([[removed, replacement]]));
    expect(next.byeTeamIds).toContain(replacement);
    expect(next.byeTeamIds).not.toContain(removed);
    expect(next.qualified).toContainEqual({ teamId: replacement, group, rank: 1 });
    const bye = (value: typeof first.fills) => value.filter((fill) =>
      fill.teamAId === removed || fill.teamBId === removed || fill.teamAId === replacement || fill.teamBId === replacement);
    expect(bye(result.value.fills)).toEqual(bye(first.fills).map((fill) => ({
      ...fill,
      teamAId: swapIds(fill.teamAId, removed, replacement),
      teamBId: swapIds(fill.teamBId, removed, replacement),
    })));
  });

  describe('fill-best-next', () => {
    const fixture: DrawFixture = {
      stage: target('fill-best-next'), standings: standingsOf(3, 4), groupCount: 3, advancePerGroup: 2,
    };

    it('swaps a formal qualifier and leaves the fillers alone', () => {
      const { result: first, snapshot } = firstDraw(fixture, 41);
      expect(snapshot.method).toBe('fill-best-next');
      const fillerGroups = new Set(snapshot.fillers.map((filler) => filler.group));
      const group = [1, 2, 3].find((candidate) => !fillerGroups.has(candidate))!;

      const { result } = replan(fixture, snapshot, [override(`g${group}-r2`, `g${group}-r3`)]);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const next = result.value.advancementSnapshot!;
      expectIdSwapOnly(snapshot, next, new Map([[`g${group}-r2`, `g${group}-r3`]]));
      expect(next.fillers).toEqual(snapshot.fillers);
      expect(result.value.fills).toEqual(first.fills.map((fill) => ({
        ...fill,
        teamAId: swapIds(fill.teamAId, `g${group}-r2`, `g${group}-r3`),
        teamBId: swapIds(fill.teamBId, `g${group}-r2`, `g${group}-r3`),
      })));
    });

    it('a replacement that is a filler is refused', () => {
      const { snapshot } = firstDraw(fixture, 41);
      const filler = snapshot.fillers[0]!;
      const { result } = replan(fixture, snapshot, [override(`g${filler.group}-r2`, filler.teamId)]);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toContain('最佳下一名');
    });

    it('a new draw never picks a removed team as filler', () => {
      // g1-r3 is the strongest third place, so without the exclusion it is a filler.
      const standings = standingsOf(3, 4).map((candidate) => candidate.teamId === 'g1-r3'
        ? { ...candidate, ranking: { won: 9, pointsDiff: 99, pointsFor: 99 } }
        : candidate);
      const custom: DrawFixture = { ...fixture, standings };
      const qualifiers = topRanks(standings, 2);

      const open = planNextStageDraw({ ...baseInput(custom, qualifiers), rng: seededDraw(5) });
      expect(open.ok && open.value.advancementSnapshot?.fillers.map((f) => f.teamId)).toContain('g1-r3');

      const closed = planNextStageDraw({
        ...baseInput(custom, qualifiers), rng: seededDraw(5), removedTeamIds: ['g1-r3'],
      });
      expect(closed.ok).toBe(true);
      if (!closed.ok) return;
      const fillerIds = closed.value.advancementSnapshot!.fillers.map((filler) => filler.teamId);
      expect(fillerIds).toHaveLength(2);
      expect(fillerIds).not.toContain('g1-r3');
      expect(closed.value.entryRows.map((row) => row.team_id)).not.toContain('g1-r3');
    });

    it('a replacement is never picked as a filler in a new draw', () => {
      const qualifiers = applied(topRanks(fixture.standings, 2), [override('g1-r2', 'g1-r3')]).qualifiers;
      const result = planNextStageDraw({
        ...baseInput(fixture, qualifiers), rng: seededDraw(7), removedTeamIds: ['g1-r2'],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const snapshot = result.value.advancementSnapshot!;
      expect(snapshot.fillers.map((filler) => filler.teamId)).not.toContain('g1-r3');
      expect(snapshot.fillers.map((filler) => filler.teamId)).not.toContain('g1-r2');
      expect(snapshot.qualified).toContainEqual({ teamId: 'g1-r3', group: 1, rank: 2 });
    });
  });

  it('a revert goes back through the same rewrite (replacement → removed)', () => {
    const fixture: DrawFixture = {
      stage: target('draw'), standings: standingsOf(3, 4), groupCount: 3, advancePerGroup: 2,
    };
    const { snapshot: original } = firstDraw(fixture);
    const record = override('g1-r2', 'g1-r3');
    const forward = replan(fixture, original, [record]).result;
    expect(forward.ok).toBe(true);
    if (!forward.ok) return;
    const swapped = forward.value.advancementSnapshot!;

    // Records are gone; the derived list has g1-r2 again, the saved draw has g1-r3.
    const backward = planNextStageDraw({
      ...baseInput(fixture, topRanks(fixture.standings, 2)),
      rng: seededDraw(2),
      savedAdvancementSnapshot: swapped,
      overridePairs: [{ from: 'g1-r3', to: 'g1-r2' }],
    });
    expect(backward.ok).toBe(true);
    if (!backward.ok) return;
    expect(backward.value.advancementSnapshot).toEqual(original);
    expect(backward.value.fills).toEqual(firstDraw(fixture).result.fills);
  });

  it('a chain A→B→C present at once still rewrites from the original draw', () => {
    const fixture: DrawFixture = {
      stage: target(), standings: standingsOf(4, 4), groupCount: 4, advancePerGroup: 2,
    };
    const { snapshot } = firstDraw(fixture);
    const records = [
      override('g3-r2', 'g3-r3', '2026-10-21T10:00:00.000Z'),
      override('g3-r3', 'g3-r4', '2026-10-21T11:00:00.000Z'),
    ];
    const { result } = replan(fixture, snapshot, records);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expectIdSwapOnly(snapshot, result.value.advancementSnapshot!, new Map([['g3-r2', 'g3-r4']]));
  });

  it('two replacements at once', () => {
    const fixture: DrawFixture = {
      stage: target(), standings: standingsOf(4, 4), groupCount: 4, advancePerGroup: 2,
    };
    const { snapshot } = firstDraw(fixture);
    const { result } = replan(fixture, snapshot, [override('g1-r1', 'g1-r3'), override('g4-r2', 'g4-r3')]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expectIdSwapOnly(snapshot, result.value.advancementSnapshot!, new Map([['g1-r1', 'g1-r3'], ['g4-r2', 'g4-r3']]));
  });

  it('keeps the old behaviour when the difference is not only from the records', () => {
    const fixture: DrawFixture = {
      stage: target(), standings: standingsOf(4, 4), groupCount: 4, advancePerGroup: 2,
    };
    const { snapshot } = firstDraw(fixture);
    const changed = applied(topRanks(fixture.standings, 2), [override('g2-r2', 'g2-r3')]).qualifiers;

    // No pairs at all: exactly the old call.
    const old = planNextStageDraw({ ...baseInput(fixture, changed), rng: seededDraw(11), savedAdvancementSnapshot: snapshot });
    const fresh = planNextStageDraw({ ...baseInput(fixture, changed), rng: seededDraw(11) });
    expect(old.ok).toBe(true);
    expect(fresh.ok).toBe(true);
    if (!old.ok || !fresh.ok) return;
    expect(old.value.advancementSnapshot).toEqual(fresh.value.advancementSnapshot);
    expect(old.value.advancementSnapshot).not.toEqual(snapshot);

    // A pair for another team does not explain the difference.
    const unrelated = planNextStageDraw({
      ...baseInput(fixture, changed), rng: seededDraw(11), savedAdvancementSnapshot: snapshot,
      overridePairs: [{ from: 'g1-r1', to: 'g1-r3' }],
    });
    expect(unrelated.ok).toBe(true);
    if (!unrelated.ok) return;
    expect(unrelated.value.advancementSnapshot).toEqual(fresh.value.advancementSnapshot);

    // One seat explained, one not: still a fresh draw.
    const mixed = applied(topRanks(fixture.standings, 2), [override('g2-r2', 'g2-r3'), override('g1-r1', 'g1-r3')])
      .qualifiers;
    const partial = planNextStageDraw({
      ...baseInput(fixture, mixed), rng: seededDraw(11), savedAdvancementSnapshot: snapshot,
      overridePairs: [{ from: 'g2-r2', to: 'g2-r3' }],
    });
    const partialFresh = planNextStageDraw({ ...baseInput(fixture, mixed), rng: seededDraw(11) });
    expect(partial.ok && partialFresh.ok).toBe(true);
    if (!partial.ok || !partialFresh.ok) return;
    expect(partial.value.advancementSnapshot).toEqual(partialFresh.value.advancementSnapshot);
  });

  it('with no records it still reuses the exact saved snapshot', () => {
    const fixture: DrawFixture = {
      stage: target('draw'), standings: standingsOf(3, 4), groupCount: 3, advancePerGroup: 2,
    };
    const { qualifiers, snapshot, result } = firstDraw(fixture);
    const again = planNextStageDraw({
      ...baseInput(fixture, qualifiers), rng: seededDraw(1), savedAdvancementSnapshot: snapshot, overridePairs: [],
    });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.value.advancementSnapshot).toBe(snapshot);
    expect(again.value.fills).toEqual(result.fills);
  });

  it('a started match still blocks a changed draw but not a swap', () => {
    const fixture: DrawFixture = {
      stage: target(), standings: standingsOf(4, 4), groupCount: 4, advancePerGroup: 2,
    };
    const { snapshot } = firstDraw(fixture);
    const changed = applied(topRanks(fixture.standings, 2), [override('g2-r2', 'g2-r3')]).qualifiers;
    const started = drawnFinals(fixture.stage, 8).map((match, index) =>
      index === 0 ? { ...match, status: 'playing' as const } : match);

    const blocked = planNextStageDraw({
      ...baseInput(fixture, changed), matches: started, rng: seededDraw(3), savedAdvancementSnapshot: snapshot,
    });
    expect(blocked.ok).toBe(false);

    const swapped = planNextStageDraw({
      ...baseInput(fixture, changed), matches: started, rng: seededDraw(3), savedAdvancementSnapshot: snapshot,
      overridePairs: [{ from: 'g2-r2', to: 'g2-r3' }],
    });
    // Rewriting is planning only: the database refuses a started stage (apply_advancement_v1).
    expect(swapped.ok).toBe(true);
  });

  it('inputTeamIds sort exactly as the database sorts uuids', () => {
    const ids = Array.from({ length: 200 }, () => randomUUID());
    const byValue = [...ids].sort((left, right) => {
      const a = BigInt(`0x${left.replaceAll('-', '')}`);
      const b = BigInt(`0x${right.replaceAll('-', '')}`);
      return a < b ? -1 : a > b ? 1 : 0;
    });
    expect([...ids].sort()).toEqual(byValue);
  });
});

// ---------------------------------------------------------------------------
// Overall placements (ADR 0012)
// ---------------------------------------------------------------------------

describe('deriveOverallPlacements with a director adjustment', () => {
  const TIME = { mode: 'timed' as const, minutes: 30, bufferMinutes: 5 };
  const teams = Array.from({ length: 8 }, (_unused, index) => ({
    id: `t${index + 1}`, name: `T${index + 1}`, teamNo: index + 1, seed: null,
  }));
  const groups: StageRecord = {
    id: 's1', stageOrder: 1, name: '預賽', format: 'round_robin', divisionId: 'd', status: 'active',
    config: { format: 'round_robin', pointsToWin: 13, groupCount: 2, advanceCount: 4, time: TIME } as StageConfig,
  };
  const last: StageRecord = {
    id: 's2', stageOrder: 2, name: '決賽圈', format: 'round_robin', divisionId: 'd', status: 'active',
    config: {
      format: 'round_robin', pointsToWin: 13, groupCount: 1, advanceCount: null, time: TIME,
      finalRankingRule: 'bands-v1',
    } as StageConfig,
  };

  /** Lower number wins every match. */
  function played(stageId: string, group: number | null, ids: readonly number[], offset: number): MatchRecord[] {
    const rows: MatchRecord[] = [];
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const n = offset + rows.length + 1;
        rows.push({
          id: `${stageId}-m${n}`, stageId, matchKey: `rr:g${group ?? 1}:r${n}:m1`, roundNo: n, groupNo: group,
          teamAId: `t${ids[i]}`, teamBId: `t${ids[j]}`, scoreA: 13, scoreB: 5,
          matchNo: n, courtNo: 1, scheduledAt: null, exactTime: false, conditional: false, status: 'done',
        });
      }
    }
    return rows;
  }

  const groupEntries = teams.map((team) => ({
    stageId: 's1', teamId: team.id, groupNo: Number(team.id.slice(1)) <= 4 ? 1 : 2, seedInStage: null,
  }));
  const sourceMatches = [...played('s1', 1, [1, 2, 3, 4], 0), ...played('s1', 2, [5, 6, 7, 8], 6)];
  const entriesOf = (ids: readonly string[]) => ids.map((teamId, index) => (
    { stageId: 's2', teamId, groupNo: null, seedInStage: index + 1 }));
  const places = (advanced: readonly string[]) => {
    const ids = advanced.map((id) => Number(id.slice(1)));
    const overall = deriveOverallPlacements({
      stages: [groups, last],
      matches: [...sourceMatches, ...played('s2', null, ids, 100)],
      entries: [...groupEntries, ...entriesOf(advanced)],
      teams,
    })!;
    return overall.places.map((place) => [place.teamId, place.place, place.bandEnd]);
  };

  it('the removed team keeps its source rank band; nobody else is re-ranked', () => {
    // Without the adjustment: t1 t2 t5 t6 advance.
    expect(places(['t1', 't2', 't5', 't6'])).toEqual([
      ['t1', 1, null], ['t2', 2, null], ['t5', 3, null], ['t6', 4, null],
      ['t3', 5, 6], ['t7', 5, 6],
      ['t4', 7, 8], ['t8', 7, 8],
    ]);

    // t2 disqualified, t3 takes the seat: t2 went out in the source stage at its own rank (2nd of group 1).
    expect(places(['t1', 't3', 't5', 't6'])).toEqual([
      ['t1', 1, null], ['t3', 2, null], ['t5', 3, null], ['t6', 4, null],
      ['t2', 5, null],
      ['t7', 6, null],
      ['t4', 7, 8], ['t8', 7, 8],
    ]);
  });
});
