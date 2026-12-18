import { describe, expect, it } from 'vitest';

import { crossoverSlots, drawAdvancement, fillBestNext, type AdvancementQualifier, type DrawRng } from './crossover';

function seededRng(seed: number): DrawRng {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function qualifierField(groupCount: number, perGroup: number): AdvancementQualifier[] {
  return Array.from({ length: perGroup }, (_unusedRank, rankIndex) =>
    Array.from({ length: groupCount }, (_unusedGroup, groupIndex) => ({
      teamId: `g${groupIndex + 1}-r${rankIndex + 1}`,
      group: groupIndex + 1,
      rank: rankIndex + 1,
      ranking: {
        won: perGroup - rankIndex,
        pointsDiff: 40 - rankIndex,
        pointsFor: 60 - rankIndex,
      },
    })),
  ).flat();
}

function label(slot: { group: number; rank: number }): string {
  return `${String.fromCharCode(64 + slot.group)}${slot.rank}`;
}

function crossoverLabels(groupCount: number, perGroup: number): string[] {
  return crossoverSlots(groupCount, perGroup).map(({ a, b }) => `${label(a)}–${label(b)}`);
}

describe('crossoverSlots', () => {
  it.each([
    [2, 2, ['A1–B2', 'B1–A2']],
    [4, 1, ['A1–D1', 'B1–C1']],
    [4, 2, ['A1–C2', 'D1–B2', 'B1–D2', 'C1–A2']],
    [2, 4, ['A1–B4', 'B2–A3', 'B1–A4', 'A2–B3']],
    [4, 4, ['A1–D4', 'C2–B3', 'D1–A4', 'B2–C3', 'B1–C4', 'D2–A3', 'C1–B4', 'A2–D3']],
    [8, 1, ['A1–H1', 'D1–E1', 'B1–G1', 'C1–F1']],
    [8, 2, ['A1–G2', 'H1–B2', 'D1–F2', 'E1–C2', 'B1–H2', 'G1–A2', 'C1–E2', 'F1–D2']],
    [8, 4, [
      'A1–E4', 'G2–C3', 'H1–D4', 'B2–F3', 'D1–H4', 'F2–B3', 'E1–A4', 'C2–G3',
      'B1–F4', 'H2–D3', 'G1–C4', 'A2–E3', 'C1–G4', 'E2–A3', 'F1–B4', 'D2–H3',
    ]],
  ] as const)('matches the contract table for %i groups × top %i', (groupCount, perGroup, expected) => {
    expect(crossoverLabels(groupCount, perGroup)).toEqual(expected);
  });

  it('rejects non-power-of-two fields', () => {
    expect(() => crossoverSlots(3, 2)).toThrow(/power of two/);
  });
});

describe('drawAdvancement', () => {
  it('draws three groups of two plus two fillers (seed 88)', () => {
    const formal = qualifierField(3, 2);
    const fillers = fillBestNext(qualifierField(3, 3), 2, 2, seededRng(1));
    const fillerIds = fillers.map((team) => team.teamId);
    const draw = drawAdvancement([...formal, ...fillers], {
      groupCount: 3, lowestSeedTeamIds: fillerIds,
    }, seededRng(88));
    expect(draw.order).toHaveLength(8);
    expect(new Set(draw.order.map((team) => team.teamId)).size).toBe(8);
    expect(draw.byeTeamIds).toEqual([]);
    expect(draw.conflicts.sameGroup).toBe(0);
    expect(draw.conflicts.championAgainstChampion).toBe(0);
    expect(draw.firstRound).toHaveLength(4);
    for (const { a, b } of draw.firstRound) {
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      expect(a!.group).not.toBe(b!.group);
      expect(a!.rank === 1 && b!.rank === 1).toBe(false);
      expect(fillerIds.includes(a!.teamId) && fillerIds.includes(b!.teamId)).toBe(false);
    }
  });

  it.each([3, 5, 6, 7])('is seeded, keeps feasible draw constraints, and minimizes impossible byes for %i groups', (groupCount) => {
    for (let perGroup = 1; perGroup <= 3; perGroup += 1) {
      const qualifiers = qualifierField(groupCount, perGroup);
      const first = drawAdvancement(qualifiers, { groupCount }, seededRng(groupCount * 100 + perGroup));
      const second = drawAdvancement(qualifiers, { groupCount }, seededRng(groupCount * 100 + perGroup));
      expect(first).toEqual(second);

      const bracketSize = 2 ** Math.ceil(Math.log2(qualifiers.length));
      const byeCount = bracketSize - qualifiers.length;
      expect(first.byeTeamIds).toHaveLength(byeCount);
      expect(new Set(first.order.map((candidate) => candidate.teamId)).size).toBe(qualifiers.length);
      expect(first.conflicts.nonChampionBye).toBe(Math.max(0, byeCount - groupCount));
      if (byeCount <= groupCount) {
        expect(first.conflicts.sameGroup).toBe(0);
        expect(first.conflicts.championAgainstChampion).toBe(0);
      }
    }
  });

  it('rejects invalid RNG output', () => {
    expect(() => drawAdvancement(qualifierField(2, 1), { groupCount: 2 }, () => 1)).toThrow(/\[0, 1\)/);
  });
});

describe('fillBestNext', () => {
  it.each([3, 5, 6, 7])('fills feasible 1–3 place fields into conflict-minimal seeded brackets for %i groups', (groupCount) => {
    for (let perGroup = 1; perGroup <= 3; perGroup += 1) {
      const formal = qualifierField(groupCount, perGroup);
      const fillCount = 2 ** Math.ceil(Math.log2(formal.length)) - formal.length;
      const sourceStandings = [
        ...formal,
        ...Array.from({ length: groupCount }, (_unused, index) => ({
          teamId: `g${index + 1}-r${perGroup + 1}`,
          group: index + 1,
          rank: perGroup + 1,
          ranking: { won: groupCount - index, pointsDiff: groupCount - index, pointsFor: 30 + index },
        })),
      ];

      if (fillCount > groupCount) {
        expect(() => fillBestNext(sourceStandings, perGroup, fillCount, seededRng(groupCount + perGroup)))
          .toThrow(/source groups can supply/);
        continue;
      }

      const fillers = fillBestNext(sourceStandings, perGroup, fillCount, seededRng(groupCount + perGroup));
      const field = [...formal, ...fillers];
      const constraints = { groupCount, lowestSeedTeamIds: fillers.map((candidate) => candidate.teamId) };
      const first = drawAdvancement(field, constraints, seededRng(groupCount * 100 + perGroup));
      const second = drawAdvancement(field, constraints, seededRng(groupCount * 100 + perGroup));

      expect(first).toEqual(second);
      expect(first.order).toHaveLength(2 ** Math.ceil(Math.log2(formal.length)));
      expect(first.conflicts.sameGroup).toBe(0);
      expect(first.conflicts.nonChampionBye).toBe(0);
      if (groupCount <= first.order.length / 2) {
        expect(first.conflicts.championAgainstChampion).toBe(0);
      }

      const seedById = new Map(first.order.map((candidate, index) => [candidate.teamId, index + 1]));
      for (const filler of fillers) {
        const seed = seedById.get(filler.teamId)!;
        expect(seed).toBe(first.order.length - fillCount + filler.order);
        const match = first.firstRound.find(({ a, b }) => a?.teamId === filler.teamId || b?.teamId === filler.teamId);
        const opponent = match?.a?.teamId === filler.teamId ? match.b : match?.a;
        expect(seedById.get(opponent?.teamId ?? '')).toBe(first.order.length + 1 - seed);
      }
    }
  });

  it.each([3, 5, 6, 7])('selects seeded next-rank candidates once per source group for %i groups', (groupCount) => {
    for (let perGroup = 1; perGroup <= 3; perGroup += 1) {
      const formal = qualifierField(groupCount, perGroup);
      const sourceStandings = [
        ...formal,
        ...Array.from({ length: groupCount }, (_unused, index) => ({
          teamId: `g${index + 1}-r${perGroup + 1}`,
          group: index + 1,
          rank: perGroup + 1,
          ranking: { won: index + 1, pointsDiff: index - 2, pointsFor: 20 + index },
        })),
      ];
      const first = fillBestNext(sourceStandings, perGroup, Math.min(2, groupCount), seededRng(groupCount * 100 + perGroup));
      const second = fillBestNext(sourceStandings, perGroup, Math.min(2, groupCount), seededRng(groupCount * 100 + perGroup));

      expect(first).toEqual(second);
      expect(first).toHaveLength(Math.min(2, groupCount));
      expect(first.every((candidate) => candidate.rank === perGroup + 1)).toBe(true);
      expect(new Set(first.map((candidate) => candidate.group)).size).toBe(first.length);
      expect(first.map((candidate) => candidate.order)).toEqual(
        Array.from({ length: first.length }, (_unused, index) => index + 1),
      );
    }
  });

  it('chooses the strongest next-rank candidates across groups', () => {
    const standings: AdvancementQualifier[] = [
      { teamId: 'g1-r3', group: 1, rank: 3, ranking: { won: 2, pointsDiff: 4, pointsFor: 20 } },
      { teamId: 'g2-r3', group: 2, rank: 3, ranking: { won: 3, pointsDiff: 1, pointsFor: 21 } },
      { teamId: 'g3-r3', group: 3, rank: 3, ranking: { won: 3, pointsDiff: 2, pointsFor: 19 } },
      { teamId: 'g1-r4', group: 1, rank: 4, ranking: { won: 5, pointsDiff: 99, pointsFor: 99 } },
    ];

    expect(fillBestNext(standings, 2, 2, seededRng(12))).toEqual([
      { ...standings[2], order: 1 },
      { ...standings[1], order: 2 },
    ]);
  });

  it('uses RNG only for candidates still tied after the existing tiebreak', () => {
    const standings: AdvancementQualifier[] = [
      { teamId: 'g1-r2', group: 1, rank: 2, ranking: { won: 3, pointsDiff: 5, pointsFor: 25 } },
      { teamId: 'g2-r2', group: 2, rank: 2, ranking: { won: 3, pointsDiff: 5, pointsFor: 25 } },
    ];
    const alwaysFirst = fillBestNext(standings, 1, 1, () => 0);
    const alwaysLast = fillBestNext(standings, 1, 1, () => 0.99);
    expect(alwaysFirst[0]?.teamId).not.toBe(alwaysLast[0]?.teamId);
    expect(() => fillBestNext(standings, 1, 1, () => 1)).toThrow(/\[0, 1\)/);
  });

  it('does not take two fillers from one source group', () => {
    const standings: AdvancementQualifier[] = [
      { teamId: 'g1-a', group: 1, rank: 2, ranking: { won: 2, pointsDiff: 0, pointsFor: 18 } },
      { teamId: 'g1-b', group: 1, rank: 2, ranking: { won: 2, pointsDiff: 0, pointsFor: 18 } },
      { teamId: 'g2-a', group: 2, rank: 2, ranking: { won: 1, pointsDiff: -1, pointsFor: 15 } },
    ];
    const selected = fillBestNext(standings, 1, 2, seededRng(4));
    expect(selected).toHaveLength(2);
    expect(new Set(selected.map((candidate) => candidate.group)).size).toBe(2);
  });
});
