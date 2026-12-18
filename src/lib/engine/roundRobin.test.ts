import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { generateRoundRobin } from './roundRobin';
import { cycleOfRound, cycleRounds } from './round-robin-cycles';
import type { GeneratedMatch, StageConfig, Team } from './types';

vi.mock(import('./round-robin-cycles'), async (importOriginal) => ({
  ...await importOriginal(),
  ROUND_ROBIN_CYCLES_ENABLED: true,
}));

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i + 1}`,
    name: `Team ${i + 1}`,
    seed: i + 1,
  }));
}

function config(groupCount?: number): StageConfig {
  return {
    format: 'round_robin',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 30, bufferMinutes: 10 },
    ...(groupCount === undefined ? {} : { groupCount }),
  };
}

function teamIds(m: GeneratedMatch): [string, string] {
  if (m.a.kind !== 'team' || m.b.kind !== 'team') {
    throw new Error(`round robin must only emit concrete team slots: ${m.key}`);
  }
  return [m.a.teamId, m.b.teamId];
}

function pairKey(m: GeneratedMatch): string {
  const [a, b] = teamIds(m);
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

describe('generateRoundRobin', () => {
  it('schedules every pair exactly once for 6 teams in 5 rounds', () => {
    const bracket = generateRoundRobin(teams(6), config());

    expect(bracket.totalRounds).toBe(5);
    expect(bracket.matches).toHaveLength(15);

    const pairs = new Set(bracket.matches.map(pairKey));
    expect(pairs.size).toBe(15);

    for (let round = 1; round <= 5; round += 1) {
      const inRound = bracket.matches.filter((m) => m.round === round);
      expect(inRound).toHaveLength(3);
      const playing = inRound.flatMap(teamIds);
      expect(new Set(playing).size).toBe(6);
      expect(inRound.map((m) => m.key)).toEqual([
        `rr:g1:r${round}:m1`,
        `rr:g1:r${round}:m2`,
        `rr:g1:r${round}:m3`,
      ]);
    }

    expect(Object.values(bracket.groupAssignments).every((g) => g === 1)).toBe(true);
    expect(Object.keys(bracket.groupAssignments)).toHaveLength(6);
  });

  it('gives every team exactly one idle round with an odd field of 7', () => {
    const bracket = generateRoundRobin(teams(7), config());

    expect(bracket.totalRounds).toBe(7);
    expect(bracket.matches).toHaveLength(21);
    expect(new Set(bracket.matches.map(pairKey)).size).toBe(21);

    const idleCount = new Map<string, number>();
    for (const t of teams(7)) idleCount.set(t.id, 0);

    for (let round = 1; round <= 7; round += 1) {
      const inRound = bracket.matches.filter((m) => m.round === round);
      expect(inRound).toHaveLength(3);
      const playing = new Set(inRound.flatMap(teamIds));
      expect(playing.size).toBe(6);
      for (const t of teams(7)) {
        if (!playing.has(t.id)) idleCount.set(t.id, (idleCount.get(t.id) ?? 0) + 1);
      }
    }

    for (const t of teams(7)) expect(idleCount.get(t.id)).toBe(1);
  });

  it('splits 12 teams into 3 groups of 4, each playing 3 rounds of 2 matches', () => {
    const bracket = generateRoundRobin(teams(12), config(3));

    expect(bracket.totalRounds).toBe(3);
    expect(bracket.matches).toHaveLength(18);

    for (let group = 1; group <= 3; group += 1) {
      const members = Object.entries(bracket.groupAssignments)
        .filter(([, g]) => g === group)
        .map(([id]) => id);
      expect(members).toHaveLength(4);

      const groupMatches = bracket.matches.filter((m) => m.group === group);
      expect(groupMatches).toHaveLength(6);
      expect(new Set(groupMatches.map(pairKey)).size).toBe(6);

      for (const m of groupMatches) {
        const [a, b] = teamIds(m);
        expect(members).toContain(a);
        expect(members).toContain(b);
      }

      for (let round = 1; round <= 3; round += 1) {
        const inRound = groupMatches.filter((m) => m.round === round);
        expect(inRound.map((m) => m.key)).toEqual([
          `rr:g${group}:r${round}:m1`,
          `rr:g${group}:r${round}:m2`,
        ]);
      }
    }
  });

  it('snake seeds so the strongest teams land in different groups', () => {
    const bracket = generateRoundRobin(teams(12), config(3));
    const g = bracket.groupAssignments;

    expect(g.t1).toBe(1);
    expect(g.t2).toBe(2);
    expect(g.t3).toBe(3);
    // Snake: the next block runs back down, so seed 4 rejoins seed 3's group.
    expect(g.t4).toBe(3);
    expect(g.t5).toBe(2);
    expect(g.t6).toBe(1);
    expect(new Set([g.t1, g.t2, g.t3]).size).toBe(3);
  });

  it('sorts unseeded teams after seeded ones, by name', () => {
    const field: Team[] = [
      { id: 'z', name: 'Zulu', seed: null },
      { id: 'a', name: 'Alpha', seed: null },
      { id: 's2', name: 'Second', seed: 2 },
      { id: 's1', name: 'First', seed: 1 },
    ];

    const bracket = generateRoundRobin(field, config(2));

    expect(bracket.groupAssignments.s1).toBe(1);
    expect(bracket.groupAssignments.s2).toBe(2);
    expect(bracket.groupAssignments.a).toBe(2);
    expect(bracket.groupAssignments.z).toBe(1);
    expect(bracket.matches.map((match) => [
      match.key,
      match.a.kind === 'team' ? match.a.teamId : null,
      match.b.kind === 'team' ? match.b.teamId : null,
    ])).toEqual([
      ['rr:g1:r1:m1', 's1', 'z'],
      ['rr:g2:r1:m1', 's2', 'a'],
    ]);
  });

  it('is deterministic across repeated calls', () => {
    const first = generateRoundRobin(teams(9), config(2));
    const second = generateRoundRobin(teams(9), config(2));

    expect(second).toEqual(first);
  });

  it('reports the longest group as totalRounds when groups are uneven', () => {
    // 9 teams into 2 groups -> 5 and 4; the group of 5 needs 5 rounds.
    const bracket = generateRoundRobin(teams(9), config(2));
    expect(bracket.totalRounds).toBe(5);
  });
});

it('matches the single-cycle bracket bytes from d99728b3', () => {
  // Hash the complete JSON output, including match order and property order,
  // to keep the snapshot of all field/group combinations compact.
  const hashes: Record<string, string> = {};
  for (let teamCount = 0; teamCount <= 8; teamCount += 1) {
    for (let groupCount = 1; groupCount <= 4; groupCount += 1) {
      const bracket = generateRoundRobin(teams(teamCount), config(groupCount));
      const explicit = generateRoundRobin(teams(teamCount), { ...config(groupCount), cycleCount: 1 });
      expect(JSON.stringify(explicit)).toBe(JSON.stringify(bracket));
      hashes[`${teamCount} teams / ${groupCount} groups`] = createHash('sha256')
        .update(JSON.stringify(bracket))
        .digest('hex');
    }
  }
  expect(hashes).toMatchInlineSnapshot(`
    {
      "0 teams / 1 groups": "b0a56804cc54977d000ae4ac9b7155e715480d660e2e2cf9a6cd0cd2bde3ebde",
      "0 teams / 2 groups": "b0a56804cc54977d000ae4ac9b7155e715480d660e2e2cf9a6cd0cd2bde3ebde",
      "0 teams / 3 groups": "b0a56804cc54977d000ae4ac9b7155e715480d660e2e2cf9a6cd0cd2bde3ebde",
      "0 teams / 4 groups": "b0a56804cc54977d000ae4ac9b7155e715480d660e2e2cf9a6cd0cd2bde3ebde",
      "1 teams / 1 groups": "7a681f2131fd2c7f4ecb288e6f2f7cb1852f64f155a7dbfd781faeca3d729380",
      "1 teams / 2 groups": "7a681f2131fd2c7f4ecb288e6f2f7cb1852f64f155a7dbfd781faeca3d729380",
      "1 teams / 3 groups": "7a681f2131fd2c7f4ecb288e6f2f7cb1852f64f155a7dbfd781faeca3d729380",
      "1 teams / 4 groups": "7a681f2131fd2c7f4ecb288e6f2f7cb1852f64f155a7dbfd781faeca3d729380",
      "2 teams / 1 groups": "0ef701208aa179b6afbc4c7618369514ed84db9b8887e0cf5489f970a1511698",
      "2 teams / 2 groups": "7f8e9b4f5e4e5462b670c6336d693c8f7aa818b8b5518d04c225d23cb6073436",
      "2 teams / 3 groups": "7f8e9b4f5e4e5462b670c6336d693c8f7aa818b8b5518d04c225d23cb6073436",
      "2 teams / 4 groups": "7f8e9b4f5e4e5462b670c6336d693c8f7aa818b8b5518d04c225d23cb6073436",
      "3 teams / 1 groups": "b312f37379d77cdb2541ed33babdbae022ca3c9cdf219eb60d53e4273f46b171",
      "3 teams / 2 groups": "c29b2d572d6a99ac808f9a6c44eb9ef24fde32517638547afea19385d0d847f2",
      "3 teams / 3 groups": "03d8a6d6949361e6060ba3b4b137f3a50253f148c01cd18a30be5bc5f24e3e75",
      "3 teams / 4 groups": "03d8a6d6949361e6060ba3b4b137f3a50253f148c01cd18a30be5bc5f24e3e75",
      "4 teams / 1 groups": "a8681fd36769f67ac7f53fea953c230dbcf3e6009e12893d9a827239d2e707b6",
      "4 teams / 2 groups": "8a2881c486307e923f4bbed26ad2432202d7d311485565b720586c24616e94ca",
      "4 teams / 3 groups": "8cee33045967b7de916cdc623149e30edbf5b81ca8a739b7cc9d075fc7834bf5",
      "4 teams / 4 groups": "290b6b67d6ba4f3e58446d4a0b204eac8956ccdbd5bc007ddd6939cde988d803",
      "5 teams / 1 groups": "a79da6bac2b4cd44d5a736f56c72531365a99bc17c3e5ac05a032b84ecaf8880",
      "5 teams / 2 groups": "a83bfcdeb0a0006e99ba0060a518735b4fe35da2988fe7fae2b0f1c557bafc40",
      "5 teams / 3 groups": "746f9f471f8849b13593537c4d7e1cf50920a6ced1f599848804b0b41665de98",
      "5 teams / 4 groups": "724dc7c096d073215052edc81d2b220b1af0e021768df67aca390d11629a7d48",
      "6 teams / 1 groups": "7add7847d767891307f60eb8be5ef7ebf0996edfd178e5c08cf9aaf1e000fddc",
      "6 teams / 2 groups": "b78ca5e10d5ce89d017cda548320678781c992406cf29f5cf81a74688ac05980",
      "6 teams / 3 groups": "f3583b0085be9d00d2efa6ffc0af07719ef91820c8de6774f6a66586fa37540e",
      "6 teams / 4 groups": "19cbabf4faa3b832614fc268b9f1614bb67fcdd2d225af4d903b8e5c1abaca6f",
      "7 teams / 1 groups": "33a71de5f0b105be79061f26abd4572d2ce1c24381a575fb6e7b8e052f0d0d39",
      "7 teams / 2 groups": "f5d430e147ae0a29d8c928a03d0d8862e79b0dec59cfce8205ef62360b7f0a6c",
      "7 teams / 3 groups": "a4e14c70bc0ce5d701b015fb78b7b00996d8c622180539f575fbaeac0c64b223",
      "7 teams / 4 groups": "0ea6701f74e87fcfe772df949a8e8503d65dabc7cfd588debd4ad37d8e2e84d3",
      "8 teams / 1 groups": "e1fba087f217379b3908f4ed21f5152c39df3c320e676b8467765a2aa9a4290f",
      "8 teams / 2 groups": "c9c983ee7cc542af4d27da26468ca272fb361d97cc06f86b0c8b5d56aac569e8",
      "8 teams / 3 groups": "4c1dcfc35284a1afa5f8532b9215d5c0b93e5e0099537ea7c51109c7593a62bb",
      "8 teams / 4 groups": "87300f5f974239777cb11ff9b141d36f807eafc5750a4017069b65df0f910c67",
    }
  `);
});

const equalGroups = [
  { size: 2, rounds: 1 }, { size: 3, rounds: 3 }, { size: 4, rounds: 3 },
  { size: 5, rounds: 5 }, { size: 6, rounds: 5 }, { size: 7, rounds: 7 },
  { size: 8, rounds: 7 },
].flatMap(({ size, rounds }) => [{ sizes: [size], rounds }, { sizes: [size, size], rounds }]);

describe.each([
  ...equalGroups,
  { sizes: [4, 5], rounds: 5 },
  { sizes: [3, 4], rounds: 3 },
  { sizes: [4, 2, 1], rounds: 3 },
  { sizes: [2, 1], rounds: 1 },
  { sizes: [1, 1], rounds: 1 },
])('multi-cycle brackets for group sizes $sizes', ({ sizes, rounds }) => {
  const field = teams(sizes.reduce((total, size) => total + size, 0));
  const groups = sizes.flatMap((size, index) => Array<number>(size).fill(index + 1));
  const assignedGroups = new Map(field.map(({ id }, index) => [id, groups[index]]));
  const settings = config(sizes.length);
  const first = generateRoundRobin(field, settings, undefined, assignedGroups);

  it.each([1, 2, 3, 4])('schedules and identifies every match across %i cycles', (cycleCount) => {
    const bracket = generateRoundRobin(field, { ...settings, cycleCount }, undefined, assignedGroups);
    expect(bracket.totalRounds).toBe(cycleCount * rounds);
    expect(bracket.groupAssignments).toEqual(Object.fromEntries(assignedGroups));
    expect(new Set(bracket.matches.map(({ key }) => key)).size).toBe(bracket.matches.length);
    const maxRound = Math.max(0, ...bracket.matches.map(({ round }) => round));
    const inferredRounds = cycleRounds(cycleCount, sizes, maxRound);
    expect(inferredRounds).toBe(rounds);

    sizes.forEach((size, index) => {
      const group = index + 1;
      const groupMatches = bracket.matches.filter((match) => match.group === group);
      const firstCycle = first.matches.filter((match) => match.group === group);
      const matchesPerCycle = size * (size - 1) / 2;
      expect(groupMatches).toHaveLength(cycleCount * matchesPerCycle);

      const pairCounts = new Map<string, number>();
      const roundTeams = new Map<number, Set<string>>();
      for (const match of groupMatches) {
        const pair = pairKey(match);
        pairCounts.set(pair, (pairCounts.get(pair) ?? 0) + 1);
        const playing = roundTeams.get(match.round) ?? new Set<string>();
        for (const id of teamIds(match)) {
          expect(assignedGroups.get(id)).toBe(group);
          expect(playing.has(id)).toBe(false);
          playing.add(id);
        }
        roundTeams.set(match.round, playing);
      }
      expect(pairCounts.size).toBe(matchesPerCycle);
      for (const count of pairCounts.values()) expect(count).toBe(cycleCount);

      for (let index = 0; index < cycleCount; index += 1) {
        const matches = groupMatches.slice(index * matchesPerCycle, (index + 1) * matchesPerCycle);
        expect(matches.map(({ round }) => cycleOfRound(round, inferredRounds)))
          .toEqual(firstCycle.map(() => index + 1));
        expect(matches).toEqual(firstCycle.map((match) => {
          const round = index * rounds + match.round;
          return {
            ...match,
            key: `rr:g${group}:r${round}:${match.key.split(':').at(-1)}`,
            round,
            a: index % 2 === 0 ? match.a : match.b,
            b: index % 2 === 0 ? match.b : match.a,
          };
        }));
      }
    });
  });
});

describe('multi-cycle brackets with unequal groups', () => {
  it('starts the four-team group again at round six, after two idle rounds', () => {
    const bracket = generateRoundRobin(teams(9), { ...config(2), cycleCount: 2 });
    const groupRounds = (group: number) => [...new Set(bracket.matches
      .filter((match) => match.group === group)
      .map(({ round }) => round))];
    expect(groupRounds(1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(groupRounds(2)).toEqual([1, 2, 3, 6, 7, 8]);
  });

  it.each([0, 5, -1, 2.5, '2', null])('throws for invalid cycleCount %j on direct calls', (cycleCount) => {
    const invalidConfig = { ...config(), cycleCount } as StageConfig;
    expect(() => generateRoundRobin(teams(3), invalidConfig))
      .toThrow('round-robin cycleCount must be an integer from 1 to 4');
  });
});

describe('cycleRounds', () => {
  const { matches } = generateRoundRobin(teams(3), { ...config(), cycleCount: 2 });
  const teamInFinalRound = teamIds(matches[5])[0];
  const missingMatches = matches.filter((match) => !teamIds(match).includes(teamInFinalRound));

  it.each([
    { label: 'missing fixtures', groupSize: 3, remaining: missingMatches, expectedMax: 5 },
    { label: 'a smaller roster', groupSize: 2, remaining: matches, expectedMax: 6 },
    { label: 'no fixtures', groupSize: 3, remaining: [], expectedMax: 0 },
  ])('recovers the original cycle length with $label', ({ groupSize, remaining, expectedMax }) => {
    const maxRound = Math.max(0, ...remaining.map(({ round }) => round));
    expect(maxRound).toBe(expectedMax);
    const rounds = cycleRounds(2, [groupSize], maxRound);
    expect(rounds).toBe(3);
    for (const match of remaining) {
      expect(cycleOfRound(match.round, rounds)).toBe(matches.indexOf(match) < 3 ? 1 : 2);
    }
  });

  it('rounds up the stored-round estimate and defaults to one for a matchless field', () => {
    expect(cycleRounds(2, [2], 5)).toBe(3);
    expect(cycleRounds(4, [1, 0])).toBe(1);
    expect(cycleRounds(4, [])).toBe(1);
  });
});
