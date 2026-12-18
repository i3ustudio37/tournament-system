import { describe, expect, it } from 'vitest';

import type { GeneratedMatch, PlacementSeed, StageConfig, Team } from '@/lib/engine';
import {
  generateDoubleElimination,
  generateGroupDoubleElimination,
  generateSingleElimination,
  isWalkover,
  resolveEliminationPlaces,
} from '@/lib/engine';

import { buildFeedEdges } from './bracket';
import {
  buildFeedSlots,
  placementSeedsForStageData,
  planStagePropagation,
  propagationBlockMessage,
  resolveStage,
  resolveStagePlacements,
  resolveStagePlaces,
  resolveStageRanking,
  type SlotUpdate,
} from './propagate';
import { matchRef } from './schedule';
import type { MatchRecord, StageRecord } from './types';

const STAGE_ID = 'stage-1';

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    org: null,
    seed: index + 1,
    teamNo: index + 1,
  }));
}

function stage(overrides: Partial<StageRecord> = {}): StageRecord {
  const config: StageConfig = {
    format: 'double_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    grandFinal: 'reset',
    advanceCount: null,
    ...overrides.config,
  };

  return {
    ...overrides,
    id: STAGE_ID,
    stageOrder: 1,
    name: '決賽',
    format: config.format,
    divisionId: 'div-1',
    status: 'active',
    config,
  };
}

/**
 * A generated bracket as `toMatchRows` would persist it: concrete first-round
 * teams, NULL for every fed slot, and neither court nor time for a walkover.
 */
function persist(matches: readonly GeneratedMatch[]): MatchRecord[] {
  return matches.map((match, index) => {
    const walkover = isWalkover(match);
    const teamIdOf = (slot: GeneratedMatch['a']): string | null =>
      slot.kind === 'team' ? slot.teamId : null;

    return {
      id: `m${index + 1}`,
      stageId: STAGE_ID,
      matchKey: match.key,
      roundNo: match.round,
      groupNo: null,
      teamAId: teamIdOf(match.a),
      teamBId: teamIdOf(match.b),
      scoreA: null,
      scoreB: null,
      matchNo: null,
      courtNo: walkover ? null : 1,
      scheduledAt: walkover ? null : '2026-08-01T09:00:00+08:00',
      exactTime: true,
      conditional: match.conditional ?? false,
      status: 'pending',
    } satisfies MatchRecord;
  });
}

function apply(matches: readonly MatchRecord[], updates: readonly SlotUpdate[]): MatchRecord[] {
  const byId = new Map(updates.map((update) => [update.matchId, update]));

  return matches.map((match) => {
    const update = byId.get(match.id);

    return update === undefined
      ? match
      : { ...match, teamAId: update.teamAId, teamBId: update.teamBId };
  });
}

/** Record a result on a key, without touching anything else. */
function score(
  matches: readonly MatchRecord[],
  key: string,
  scoreA: number,
  scoreB: number,
): MatchRecord[] {
  return matches.map((match) =>
    match.matchKey === key ? { ...match, scoreA, scoreB, status: 'done' } : match,
  );
}

/** Score, then propagate, the way the Server Action does. */
function playThrough(
  record: StageRecord,
  matches: readonly MatchRecord[],
  key: string,
  winner: 'a' | 'b',
  placementSeeds: readonly PlacementSeed[] = [],
): MatchRecord[] {
  const scored = score(matches, key, winner === 'a' ? 13 : 7, winner === 'a' ? 7 : 13);
  const plan = planStagePropagation(record, scored, placementSeeds);

  expect(plan.blocked).toEqual([]);

  return apply(scored, plan.updates);
}

function find(matches: readonly MatchRecord[], key: string): MatchRecord {
  const match = matches.find((entry) => entry.matchKey === key);

  if (match === undefined) throw new Error(`no match ${key}`);

  return match;
}

/** Whoever is on the row now, whichever side they are on. */
function teamsOn(matches: readonly MatchRecord[], key: string): (string | null)[] {
  const match = find(matches, key);

  return [match.teamAId, match.teamBId];
}

describe('buildFeedSlots', () => {
  it.each([4, 5, 6, 8, 11, 16])('agrees with buildFeedEdges at %i teams', (count) => {
    const bracket = generateDoubleElimination(teams(count), {
      format: 'double_elim',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
      grandFinal: 'reset',
    });

    const keys = bracket.matches.map((match) => match.key);
    const feeds = buildFeedSlots(stage(), keys);

    const fromSlots = [...feeds]
      .flatMap(([to, sides]) =>
        [sides.a, sides.b].flatMap((source) =>
          source === null
            ? []
            : source.kind === 'band'
              ? source.sources.map((from) => `${from}>${to}:band:${source.seedRank}`)
              : [`${source.from}>${to}:${source.kind}`],
        ),
      )
      .sort();

    /*
     * `buildFeedEdges` reconstructs the *structural* graph from keys alone, so
     * it emits the loser feed of a walkover as well — a drop nobody makes. The
     * slot graph comes from the generator, which knows that side is a bye. So
     * the slots are a subset, and every slot must be a real structural edge.
     */
    const fromEdges = new Set(
      buildFeedEdges(keys).map((edge) => `${edge.from}>${edge.to}:${edge.kind}`),
    );

    expect(fromSlots.length).toBeGreaterThan(0);
    for (const entry of fromSlots) expect(fromEdges.has(entry)).toBe(true);
  });

  it('is empty for a format with nothing to advance into', () => {
    const record = stage({ config: { format: 'round_robin' } as StageConfig });

    expect(buildFeedSlots(record, ['rr:g1:r1:m1', 'rr:g1:r1:m2']).size).toBe(0);
  });
});

describe('single elimination', () => {
  it('advances a winner into the next round', () => {
    const record = stage({
      config: {
        format: 'single_elim',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
      },
    });
    const bracket = generateSingleElimination(teams(4), record.config);

    let matches = persist(bracket.matches);

    expect(teamsOn(matches, 'se:r2:m1')).toEqual([null, null]);

    matches = playThrough(record, matches, 'se:r1:m1', 'a');

    expect(teamsOn(matches, 'se:r2:m1')).toEqual([find(matches, 'se:r1:m1').teamAId, null]);

    matches = playThrough(record, matches, 'se:r1:m2', 'b');

    expect(teamsOn(matches, 'se:r2:m1')).toEqual([
      find(matches, 'se:r1:m1').teamAId,
      // Side B of the final is fed by the *second* first-round match.
      't3',
    ]);
  });

  it('advances a walkover without anyone playing', () => {
    const record = stage({
      config: {
        format: 'single_elim',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
      },
    });
    // Five teams: three of the four first-round matches are walkovers.
    const bracket = generateSingleElimination(teams(5), record.config);
    const matches = persist(bracket.matches);
    const plan = planStagePropagation(record, matches);
    const filled = apply(matches, plan.updates);

    const walkovers = matches.filter((match) => match.courtNo === null);

    expect(walkovers.length).toBeGreaterThan(0);

    for (const walkover of walkovers) {
      const advanced = walkover.teamAId ?? walkover.teamBId;

      expect(advanced).not.toBeNull();
      // The team that sat out is somewhere in the round after it, without a
      // single result having been entered.
      expect(
        filled.some(
          (match) =>
            match.matchKey !== walkover.matchKey &&
            (match.teamAId === advanced || match.teamBId === advanced),
        ),
      ).toBe(true);
    }
  });
});

describe('double elimination with a reset grand final', () => {
  const record = stage();

  /** Play the whole bracket, choosing a winner per match with `pick`. */
  function playAll(
    count: number,
    pick: (key: string, a: string, b: string) => 'a' | 'b',
  ): MatchRecord[] {
    const bracket = generateDoubleElimination(teams(count), record.config);
    let matches = apply(
      persist(bracket.matches),
      planStagePropagation(record, persist(bracket.matches)).updates,
    );

    for (let guard = 0; guard < 200; guard += 1) {
      const next = matches.find(
        (match) =>
          match.teamAId !== null &&
          match.teamBId !== null &&
          match.scoreA === null &&
          match.scoreB === null,
      );

      if (next === undefined) break;

      matches = playThrough(
        record,
        matches,
        next.matchKey,
        pick(next.matchKey, next.teamAId!, next.teamBId!),
      );
    }

    return matches;
  }

  it('drops a loser into the losers bracket', () => {
    const bracket = generateDoubleElimination(teams(8), record.config);
    let matches = persist(bracket.matches);

    matches = playThrough(record, matches, 'de:wb:r1:m1', 'a');

    const first = find(matches, 'de:wb:r1:m1');

    expect(teamsOn(matches, 'de:wb:r2:m1')).toEqual([first.teamAId, null]);
    expect(teamsOn(matches, 'de:lb:r1:m1')).toEqual([first.teamBId, null]);
  });

  it('voids the reset when the winners champion wins game one', () => {
    // Side A always wins, so the winners'-bracket champion reaches `de:gf:1`
    // on side A and wins it — the losers' champion never gets a second game.
    const matches = playAll(8, () => 'a');
    const plan = planStagePropagation(record, matches);

    expect(plan.voided).toEqual([matchRef(STAGE_ID, 'de:gf:2')]);
    expect(teamsOn(matches, 'de:gf:2')).toEqual([null, null]);

    const decider = find(matches, 'de:gf:1');

    expect(decider.scoreA).not.toBeNull();
    // The reset never becomes scorable.
    expect(find(matches, 'de:gf:2').scoreA).toBeNull();
  });

  it('plays the reset when the losers champion wins game one', () => {
    const matches = playAll(8, (key) => (key === 'de:gf:1' ? 'b' : 'a'));
    const plan = planStagePropagation(record, matches);

    expect(plan.voided).toEqual([]);

    const decider = find(matches, 'de:gf:1');
    const reset = find(matches, 'de:gf:2');

    // The rematch, with the sides as the generator wires them: the winner of
    // game one on A, the loser on B.
    expect(reset.teamAId).toBe(decider.teamBId);
    expect(reset.teamBId).toBe(decider.teamAId);
    // It became scorable, and `playAll` went on to play it.
    expect(reset.scoreA).not.toBeNull();
  });

  it('agrees with resolveEliminationPlaces about the champion', () => {
    const bracket = generateDoubleElimination(teams(8), record.config);
    const matches = playAll(8, (key) => (key === 'de:gf:1' ? 'b' : 'a'));
    const played = playThrough(record, matches, 'de:gf:2', 'a');

    const places = resolveEliminationPlaces(
      bracket,
      played
        .filter((match) => match.scoreA !== null && match.scoreB !== null)
        .map((match) => ({
          key: match.matchKey,
          teamAId: match.teamAId!,
          teamBId: match.teamBId!,
          scoreA: match.scoreA!,
          scoreB: match.scoreB!,
        })),
    );

    expect(places.first).toBe(find(played, 'de:gf:2').teamAId);
    expect(places.second).toBe(find(played, 'de:gf:2').teamBId);
  });

  /*
   * The bracket page reads these. A void reset final drawn as 待定 would say the
   * tournament is still running while the scoring page says it is over, so both
   * facts — that `de:gf:2` is void, and that the stage already has a winner —
   * have to come out of the same pass over the results.
   */
  describe('resolveStagePlaces', () => {
    it('crowns the winners champion the moment they win game one', () => {
      const matches = playAll(8, () => 'a');
      const places = resolveStagePlaces(record, matches);

      expect(resolveStage(record, matches).voided).toEqual(new Set(['de:gf:2']));
      expect(find(matches, 'de:gf:2').scoreA).toBeNull();
      // Decided by game one, with the reset never played.
      expect(places.first).toBe(find(matches, 'de:gf:1').teamAId);
      expect(places.second).toBe(find(matches, 'de:gf:1').teamBId);
    });

    it('crowns nobody while the reset is still to be played', () => {
      // `playAll` goes on to play the reset, so wind it back to the moment game
      // one finished: the losers' champion won, and the stage is not over.
      const played = playAll(8, (key) => (key === 'de:gf:1' ? 'b' : 'a'));
      const matches = played.map((match) =>
        match.matchKey === 'de:gf:2'
          ? { ...match, scoreA: null, scoreB: null, status: 'pending' as const }
          : match,
      );

      expect(resolveStage(record, matches).voided).toEqual(new Set());
      expect(resolveStagePlaces(record, matches)).toEqual({});
    });

    it('crowns the reset winner once it is played', () => {
      const played = playAll(8, (key) => (key === 'de:gf:1' ? 'b' : 'a'));
      const reset = find(played, 'de:gf:2');

      expect(reset.scoreA).not.toBeNull();
      expect(resolveStagePlaces(record, played).first).toBe(
        (reset.scoreA ?? 0) > (reset.scoreB ?? 0) ? reset.teamAId : reset.teamBId,
      );
    });

    it('crowns nobody before the grand final is played', () => {
      const bracket = generateDoubleElimination(teams(8), record.config);
      const matches = persist(bracket.matches);

      expect(resolveStagePlaces(record, matches)).toEqual({});
    });

    it('crowns the winner of a single-elimination final', () => {
      const single = stage({
        config: {
          format: 'single_elim',
          pointsToWin: 13,
          time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
        } as StageConfig,
      });
      const bracket = generateSingleElimination(teams(4), single.config);

      let matches = persist(bracket.matches);
      matches = playThrough(single, matches, 'se:r1:m1', 'a');
      matches = playThrough(single, matches, 'se:r1:m2', 'a');

      expect(resolveStagePlaces(single, matches)).toEqual({});

      matches = playThrough(single, matches, 'se:r2:m1', 'b');

      expect(resolveStagePlaces(single, matches).first).toBe(find(matches, 'se:r2:m1').teamBId);
    });

    it.each([
      [1, [1]],
      [3, [1, 2, 3, 4]],
    ] as const)('uses configured scope %i when resolving single-elimination placements', (scope, ranks) => {
      const single = stage({
        config: {
          format: 'single_elim',
          pointsToWin: 13,
          time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
          placementScope: scope,
          advanceCount: null,
        },
      });
      const bracket = generateSingleElimination(teams(4), single.config);
      let matches = persist(bracket.matches);

      matches = playThrough(single, matches, 'se:r1:m1', 'a');
      matches = playThrough(single, matches, 'se:r1:m2', 'b');
      matches = playThrough(single, matches, 'se:r2:m1', 'a');
      if (scope === 3) matches = playThrough(single, matches, 'pl:p3-4', 'a');

      const placements = resolveStagePlacements(single, matches);
      expect(placements?.scope).toBe(scope);
      expect(placements?.placements.map((placement) => placement.rank)).toEqual(ranks);
      expect(placements?.complete).toBe(true);
    });

    it('has nothing to say about a format with no bracket', () => {
      const roundRobin = stage({ config: { format: 'round_robin' } as StageConfig });

      expect(resolveStagePlaces(roundRobin, [])).toEqual({});
    });

    it('returns the complete top eight through the stage-level contract', () => {
      const placementStage = stage({
        config: {
          format: 'double_elim',
          pointsToWin: 13,
          time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
          grandFinal: 'none',
          placementScope: 8,
          advanceCount: null,
        },
      });
      const bracket = generateDoubleElimination(teams(8), placementStage.config);
      let matches = persist(bracket.matches);

      for (let guard = 0; guard < 200; guard += 1) {
        const next = matches.find(
          (match) =>
            match.teamAId !== null && match.teamBId !== null && match.scoreA === null,
        );
        if (next === undefined) break;
        matches = playThrough(placementStage, matches, next.matchKey, 'a');
      }

      const placements = resolveStagePlacements(placementStage, matches);

      expect(placements?.scope).toBe(8);
      expect(placements?.placements).toHaveLength(8);
      expect(placements?.complete).toBe(true);
      expect(new Set(placements?.placements.map((placement) => placement.teamId)).size).toBe(8);
    });

    it.each([
      [3, 3],
      [5, 5],
      [6, 5],
      [6, 6],
    ] as const)('rebuilds complete stored placements for %i teams at scope %i', (count, scope) => {
      const placementStage = stage({
        config: {
          format: 'single_elim',
          pointsToWin: 13,
          time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
          placementScope: scope,
          advanceCount: null,
        },
      });
      const bracket = generateSingleElimination(teams(count), placementStage.config);
      let matches = persist(bracket.matches);

      for (let guard = 0; guard < 100; guard += 1) {
        matches = apply(matches, planStagePropagation(placementStage, matches).updates);
        const next = matches.find(
          (match) =>
            match.teamAId !== null &&
            match.teamBId !== null &&
            match.scoreA === null &&
            match.scoreB === null,
        );
        if (next === undefined) break;
        matches = playThrough(placementStage, matches, next.matchKey, 'a');
      }

      const placements = resolveStagePlacements(placementStage, matches);

      expect(placements?.scope).toBe(scope);
      expect(placements?.placements.map((placement) => placement.rank)).toEqual(
        Array.from({ length: count }, (_, index) => index + 1),
      );
      expect(placements?.complete).toBe(true);
      if (count === 6) expect(find(matches, 'pl:p5-6').scoreA).not.toBeNull();
      if (count === 5) expect(matches.some((match) => match.matchKey === 'pl:p5-6')).toBe(false);
    });
  });

  it.each([4, 5, 6, 8, 11, 16])('reaches a champion at %i teams', (count) => {
    const matches = playAll(count, () => 'a');
    const outstanding = matches.filter(
      (match) =>
        match.teamAId !== null && match.teamBId !== null && match.scoreA === null,
    );

    expect(outstanding).toEqual([]);
    expect(planStagePropagation(record, matches).updates).toEqual([]);
  });
});

describe('idempotency', () => {
  const record = stage();

  it('produces the same slots however many times it runs', () => {
    const bracket = generateDoubleElimination(teams(8), record.config);
    let matches = persist(bracket.matches);

    matches = apply(matches, planStagePropagation(record, matches).updates);
    matches = playThrough(record, matches, 'de:wb:r1:m1', 'a');
    matches = playThrough(record, matches, 'de:wb:r1:m2', 'b');

    const settled = matches;

    for (let run = 0; run < 3; run += 1) {
      const plan = planStagePropagation(record, settled);

      expect(plan.updates).toEqual([]);
      expect(plan.blocked).toEqual([]);
    }
  });

  it('re-derives the same slots from the results alone', () => {
    const bracket = generateDoubleElimination(teams(8), record.config);
    const drawn = persist(bracket.matches);

    let played = apply(drawn, planStagePropagation(record, drawn).updates);
    played = playThrough(record, played, 'de:wb:r1:m1', 'a');
    played = playThrough(record, played, 'de:wb:r1:m2', 'a');

    // The same results with every derived column wiped: recomputing has to put
    // the same teams back.
    const wiped = played.map((match) => {
      const original = drawn.find((entry) => entry.id === match.id)!;

      return { ...match, teamAId: original.teamAId, teamBId: original.teamBId };
    });

    const rebuilt = apply(wiped, planStagePropagation(record, wiped).updates);

    for (const match of played) {
      expect(teamsOn(rebuilt, match.matchKey)).toEqual(teamsOn(played, match.matchKey));
    }
  });
});

describe('corrections', () => {
  const record = stage();

  function opening(): MatchRecord[] {
    const bracket = generateDoubleElimination(teams(8), record.config);
    const drawn = persist(bracket.matches);

    return apply(drawn, planStagePropagation(record, drawn).updates);
  }

  it('un-fills and re-fills downstream when nothing has been scored yet', () => {
    let matches = opening();

    matches = playThrough(record, matches, 'de:wb:r1:m1', 'a');

    const first = find(matches, 'de:wb:r1:m1');
    const wrongWinner = first.teamAId;
    const rightWinner = first.teamBId;

    expect(teamsOn(matches, 'de:wb:r2:m1')).toEqual([wrongWinner, null]);
    expect(teamsOn(matches, 'de:lb:r1:m1')).toEqual([rightWinner, null]);

    // 13:7 corrected to 7:13. The other team advances, and the wrong one drops.
    const corrected = score(matches, 'de:wb:r1:m1', 7, 13);
    const plan = planStagePropagation(record, corrected);

    expect(plan.blocked).toEqual([]);

    const fixed = apply(corrected, plan.updates);

    expect(teamsOn(fixed, 'de:wb:r2:m1')).toEqual([rightWinner, null]);
    expect(teamsOn(fixed, 'de:lb:r1:m1')).toEqual([wrongWinner, null]);
  });

  it('refuses a correction whose downstream match is already scored', () => {
    let matches = opening();

    matches = playThrough(record, matches, 'de:wb:r1:m1', 'a');
    matches = playThrough(record, matches, 'de:wb:r1:m2', 'a');
    // The winners'-bracket round 2 match those two feed is now played.
    matches = playThrough(record, matches, 'de:wb:r2:m1', 'a');

    const corrected = score(matches, 'de:wb:r1:m1', 7, 13);
    const plan = planStagePropagation(record, corrected);

    expect(plan.blocked.map((entry) => entry.matchKey)).toEqual(['de:wb:r2:m1']);
    // Nothing at all is written, not even the slots that would have been safe.
    expect(plan.updates.map((update) => update.matchKey)).not.toContain('de:wb:r2:m1');
  });

  it('refuses a correction that would detach a scored placement match', () => {
    const record = stage({
      config: {
        format: 'single_elim',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
        placementScope: 4,
        advanceCount: null,
      },
    });
    const bracket = generateSingleElimination(teams(4), record.config);
    let matches = persist(bracket.matches);

    matches = playThrough(record, matches, 'se:r1:m1', 'a');
    matches = playThrough(record, matches, 'se:r1:m2', 'a');
    matches = playThrough(record, matches, 'pl:p3-4', 'a');

    const corrected = score(matches, 'se:r1:m1', 7, 13);
    const plan = planStagePropagation(record, corrected);

    expect(plan.blocked.map((entry) => entry.matchKey)).toEqual(['pl:p3-4']);
  });

  it('refuses when the voided reset final already carries a score', () => {
    let matches = opening();

    for (let guard = 0; guard < 200; guard += 1) {
      const next = matches.find(
        (match) =>
          match.teamAId !== null && match.teamBId !== null && match.scoreA === null,
      );

      if (next === undefined) break;

      matches = playThrough(
        record,
        matches,
        next.matchKey,
        next.matchKey === 'de:gf:1' ? 'b' : 'a',
      );
    }

    expect(find(matches, 'de:gf:2').scoreA).not.toBeNull();

    // The referee now decides game one went the other way: the reset should
    // never have been played, but it has been.
    const corrected = score(matches, 'de:gf:1', 13, 7);
    const plan = planStagePropagation(record, corrected);

    expect(plan.blocked.map((entry) => entry.matchKey)).toEqual(['de:gf:2']);
  });

  it('keeps a score attached to the pairing it was entered against', () => {
    let matches = opening();

    matches = playThrough(record, matches, 'de:wb:r1:m1', 'a');
    matches = playThrough(record, matches, 'de:wb:r1:m2', 'a');
    matches = playThrough(record, matches, 'de:wb:r2:m1', 'a');

    const corrected = score(matches, 'de:wb:r1:m1', 7, 13);
    // The blocked match's own result decides nothing while it is disputed, so
    // nothing further down the bracket claims a winner from it.
    const resolution = resolveStage(record, corrected);

    expect(resolution.outcomes.has('de:wb:r2:m1')).toBe(false);
  });

  it.each([
    ['non-pending status', { status: 'playing' as const }],
    ['non-null empty ends', { endScores: [] as const }],
    ['non-null populated ends', { endScores: [{ a: 1, b: 0 }] as const }],
  ])('blocks participant changes for recorded downstream %s', (_label, recorded) => {
    let matches = opening();
    matches = playThrough(record, matches, 'de:wb:r1:m1', 'a');
    matches = playThrough(record, matches, 'de:wb:r1:m2', 'a');
    matches = matches.map((match) => match.matchKey === 'de:wb:r2:m1' ? { ...match, ...recorded } : match);
    const plan = planStagePropagation(record, score(matches, 'de:wb:r1:m1', 7, 13));
    expect(plan.blocked).toEqual([expect.objectContaining({
      stageId: STAGE_ID,
      matchId: find(matches, 'de:wb:r2:m1').id,
      matchKey: 'de:wb:r2:m1',
      stageFormat: 'double_elim',
    })]);
  });
});

describe('blocked correction owner guidance', () => {
  it.each([
    ['double_elim', '3–4名賽'],
    ['single_elim', '季軍賽'],
  ] as const)('names a legacy placement blocker in %s', (stageFormat, label) => {
    expect(propagationBlockMessage([{ stageName: '決賽階段', stageFormat, matchKey: 'pl:p3-4' }]))
      .toContain(`決賽階段 · ${label}。`);
  });

  it('names the downstream and asks for preservation instead of deleting the stage', () => {
    expect(propagationBlockMessage([{ stageName: '決賽階段', matchKey: 'se:r2:m1' }])).toBe(
      '這次沒有存檔：改成這個比分會換掉後面比賽的出賽隊伍，而以下比賽已經輸入比分，' +
      '成績會失去對應的對戰——決賽階段 · 第 2 輪 第 1 場。' +
      '請暫停受影響的場次，保留紙本比分與目前畫面，聯絡賽事負責人核對；不要刪除階段或比賽來繞過阻擋。',
    );
  });
});

describe('double-elimination band propagation', () => {
  const entrants = teams(8);
  const record = stage({
    config: {
      format: 'double_elim',
      pointsToWin: 13,
      time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
      grandFinal: 'none',
      placementRule: 'band',
      tieMode: 'playoff',
      placementScope: 8,
      advanceCount: null,
    },
  });
  const placementSeeds = placementSeedsForStageData(
    entrants.map((team, index) => ({
      stageId: record.id,
      teamId: team.id,
      seedInStage: index + 1,
    })),
    entrants.map((team) => ({ id: team.id, teamNo: team.teamNo ?? 0 })),
  ).get(record.id) ?? [];

  it('rebuilds placements from the recorded field size instead of its power-of-two bracket', () => {
    const field = teams(5);
    const fiveTeamStage = stage({
      config: {
        format: 'double_elim',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
        grandFinal: 'none',
        placementRule: 'band',
        placementScope: 5,
        advanceCount: null,
      },
    });
    const bracket = generateDoubleElimination(field, fiveTeamStage.config);
    const seeds = placementSeedsForStageData(
      field.map((team, index) => ({
        stageId: fiveTeamStage.id,
        teamId: team.id,
        seedInStage: index + 1,
      })),
      field.map((team) => ({ id: team.id, teamNo: team.teamNo ?? 0 })),
    ).get(fiveTeamStage.id) ?? [];
    const placements = resolveStagePlacements(fiveTeamStage, persist(bracket.matches), seeds);

    expect(placements?.placements.map((placement) => placement.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  function completedChampionship() {
    const generated = generateDoubleElimination(entrants, record.config);
    let matches = persist(generated.matches);
    const sourceRound = Math.max(
      ...generated.matches
        .filter((match) => match.key === 'de:lb:r2:m1' || match.key === 'de:lb:r2:m2')
        .map((match) => match.round),
    );
    for (const match of [...generated.matches].sort(
      (left, right) => left.round - right.round || left.key.localeCompare(right.key),
    )) {
      if (match.round > sourceRound || match.side === 'placement' || isWalkover(match)) continue;
      matches = playThrough(record, matches, match.key, 'a', placementSeeds);
    }
    return { generated, matches };
  }

  it('waits for every source, then fills A/B by the supplied stage-entry order', () => {
    const { generated, matches } = completedChampionship();
    const sourceKeys = ['de:lb:r2:m1', 'de:lb:r2:m2'];
    const waiting = resolveStage(record, persist(generated.matches), placementSeeds);
    expect(waiting.slots.get('pl:de:p5-6')).toEqual({ a: null, b: null });
    const sourceOutcomes = resolveStage(record, matches, placementSeeds).outcomes;
    const expectedLosers = sourceKeys.flatMap((key) => {
      const loser = sourceOutcomes.get(key)?.loserTeamId;
      return loser === null || loser === undefined ? [] : [loser];
    }).sort((left, right) => {
      const leftSeed = placementSeeds.find((entry) => entry.teamId === left)?.seedInStage ?? Infinity;
      const rightSeed = placementSeeds.find((entry) => entry.teamId === right)?.seedInStage ?? Infinity;
      return leftSeed - rightSeed;
    });
    const bandMatch = generated.matches.find((match) => match.key === 'pl:de:p5-6');
    expect(bandMatch?.a).toEqual({ kind: 'band', sources: sourceKeys, seedRank: 1 });
    expect(bandMatch?.b).toEqual({ kind: 'band', sources: sourceKeys, seedRank: 2 });
    expect(teamsOn(matches, 'pl:de:p5-6')).toEqual(expectedLosers);
  });

  it('re-fills an unscored placement match and blocks a scored one after a correction', () => {
    const { matches } = completedChampionship();
    const sourceKey = 'de:lb:r2:m1';
    const corrected = score(matches, sourceKey, 7, 13);
    const pendingPlan = planStagePropagation(record, corrected, placementSeeds);
    const bandUpdate = pendingPlan.updates.find((update) => update.matchKey === 'pl:de:p5-6');

    expect(pendingPlan.blocked).toEqual([]);
    expect(bandUpdate).toBeDefined();
    expect([bandUpdate?.teamAId, bandUpdate?.teamBId]).not.toEqual(teamsOn(matches, 'pl:de:p5-6'));

    const recorded = score(matches, 'pl:de:p5-6', 13, 7);
    const blockedPlan = planStagePropagation(
      record,
      score(recorded, sourceKey, 7, 13),
      placementSeeds,
    );

    expect(blockedPlan.blocked.map((entry) => entry.matchKey)).toContain('pl:de:p5-6');
  });
});

describe('group double-elimination propagation', () => {
  const entrants = teams(16);
  const record = stage({ config: {
    format: 'group_double_elim',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    groupCount: 2,
    groupMethod: 'random',
    sameUnit: 'allow',
    grandFinal: 'none',
    placementRule: 'band',
    tieMode: 'playoff',
    placementScope: 8,
    advanceCount: null,
  } });
  const groups = [entrants.filter((_team, index) => index % 2 === 0),
    entrants.filter((_team, index) => index % 2 === 1)];
  const bracketOrders = groups.map((group) => [...group].reverse());
  const generated = generateGroupDoubleElimination(entrants, record.config, {
    version: 1,
    kind: 'group_double_elim',
    method: 'random',
    sameUnit: 'allow',
    groupCount: 2,
    inputTeamIds: entrants.map((team) => team.id).sort(),
    groups: groups.map((group) => group.map((team) => team.id)),
    bracketOrders: bracketOrders.map((group) => group.map((team) => team.id)),
  });
  const placementSeeds = placementSeedsForStageData(
    bracketOrders.flatMap((group, groupIndex) => group.map((team, index) => ({
      stageId: record.id,
      teamId: team.id,
      seedInStage: groupIndex * 8 + index + 1,
      groupNo: groupIndex + 1,
    }))),
    entrants.map((team) => ({ id: team.id, teamNo: team.teamNo ?? 0 })),
  ).get(record.id) ?? [];
  const opening = (): MatchRecord[] => persist(generated.matches).map((match) => ({
    ...match,
    groupNo: Number(/^gde:g(\d+):/.exec(match.matchKey)?.[1]),
  }));

  it('feeds each group from its own match keys and recorded bracket order', () => {
    const feeds = buildFeedSlots(record, generated.matches.map((match) => match.key), placementSeeds);
    for (const [key, sides] of feeds) {
      const groupPrefix = key.slice(0, key.indexOf(':', 4) + 1);
      for (const source of [sides.a, sides.b]) {
        if (source?.kind === 'band') {
          expect(source.sources.every((entry) => entry.startsWith(groupPrefix))).toBe(true);
        } else if (source) {
          expect(source.from.startsWith(groupPrefix)).toBe(true);
        }
      }
    }

    let matches = opening();
    matches = playThrough(record, matches, 'gde:g1:wb:r1:m1', 'a', placementSeeds);
    expect(teamsOn(matches, 'gde:g1:wb:r2:m1')[0]).toBe(find(matches, 'gde:g1:wb:r1:m1').teamAId);
    expect(teamsOn(matches, 'gde:g2:wb:r2:m1')).toEqual([null, null]);
    matches = playThrough(record, matches, 'gde:g2:wb:r1:m1', 'b', placementSeeds);
    expect(teamsOn(matches, 'gde:g2:wb:r2:m1')[0]).toBe(find(matches, 'gde:g2:wb:r1:m1').teamBId);
  });

  it('uses each group’s actual entrant count when byes prune its graph', () => {
    const smallerGroups = [bracketOrders[0].slice(0, 5), bracketOrders[1]];
    const field = smallerGroups.flat();
    const bracket = generateGroupDoubleElimination(field, record.config, {
      version: 1,
      kind: 'group_double_elim',
      method: 'random',
      sameUnit: 'allow',
      groupCount: 2,
      inputTeamIds: field.map((team) => team.id).sort(),
      groups: smallerGroups.map((group) => group.map((team) => team.id)),
      bracketOrders: smallerGroups.map((group) => group.map((team) => team.id)),
    });
    const seeds = placementSeedsForStageData(
      field.map((team, index) => ({
        stageId: record.id,
        teamId: team.id,
        groupNo: index < 5 ? 1 : 2,
        seedInStage: index + 1,
      })),
      field.map((team) => ({ id: team.id, teamNo: team.teamNo ?? 0 })),
    ).get(record.id) ?? [];
    const keys = bracket.matches.map((match) => match.key);
    const feeds = buildFeedSlots(record, keys, seeds);
    expect([...feeds.values()].flatMap((sides) => [sides.a, sides.b]).every((source) =>
      source === null || (source.kind === 'band'
        ? source.sources.every((key) => keys.includes(key))
        : keys.includes(source.from)))).toBe(true);
    const placements = resolveStagePlacements(record, persist(bracket.matches), seeds);
    expect(placements?.placements.filter((placement) => placement.group === 1)
      .map((placement) => placement.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it('recalculates an unscored downstream match and blocks a scored one on correction', () => {
    let matches = opening();
    for (const group of [1, 2]) {
      matches = playThrough(record, matches, `gde:g${group}:wb:r1:m1`, 'a', placementSeeds);
      matches = playThrough(record, matches, `gde:g${group}:wb:r1:m2`, 'a', placementSeeds);
    }
    const source = 'gde:g1:wb:r1:m1';
    const downstream = 'gde:g1:wb:r2:m1';
    const otherGroup = teamsOn(matches, 'gde:g2:wb:r2:m1');
    const corrected = score(matches, source, 7, 13);
    const pendingPlan = planStagePropagation(record, corrected, placementSeeds);
    expect(pendingPlan.blocked).toEqual([]);
    expect(pendingPlan.updates).toContainEqual(expect.objectContaining({
      matchKey: downstream,
      teamAId: find(matches, source).teamBId,
    }));
    expect(pendingPlan.updates.some((update) => update.matchKey.startsWith('gde:g2:'))).toBe(false);
    expect(teamsOn(apply(corrected, pendingPlan.updates), 'gde:g2:wb:r2:m1')).toEqual(otherGroup);

    const recorded = score(matches, downstream, 13, 7);
    const blockedPlan = planStagePropagation(record, score(recorded, source, 7, 13), placementSeeds);
    expect(blockedPlan.blocked.map((entry) => entry.matchKey)).toEqual([downstream]);
  });

  it('fills and resolves band placements independently within each group', () => {
    let matches = opening();
    for (const match of [...generated.matches].sort((left, right) =>
      left.round - right.round || left.key.localeCompare(right.key))) {
      if (match.round > 4 || match.side === 'placement' || isWalkover(match)) continue;
      matches = playThrough(record, matches, match.key, 'a', placementSeeds);
    }
    const resolution = resolveStage(record, matches, placementSeeds);
    for (const group of [1, 2]) {
      const key = `gde:g${group}:pl:p5-6`;
      const sourceKeys = [`gde:g${group}:lb:r2:m1`, `gde:g${group}:lb:r2:m2`];
      const expected = sourceKeys.map((source) => resolution.outcomes.get(source)?.loserTeamId)
        .filter((teamId): teamId is string => teamId != null)
        .sort((left, right) =>
          (placementSeeds.find((seed) => seed.teamId === left)?.seedInStage ?? Infinity)
          - (placementSeeds.find((seed) => seed.teamId === right)?.seedInStage ?? Infinity));
      expect(expected).toHaveLength(2);
      expect(teamsOn(matches, key)).toEqual(expected);
      expect(expected.every((teamId) => placementSeeds.find((seed) => seed.teamId === teamId)?.group === group)).toBe(true);
      matches = playThrough(record, matches, key, 'a', placementSeeds);
    }
    const placements = resolveStagePlacements(record, matches, placementSeeds);
    for (const group of [1, 2]) {
      const band = placements?.placements.filter((placement) => placement.group === group &&
        (placement.rank === 5 || placement.rank === 6));
      expect(band?.map((placement) => placement.teamId)).toEqual(teamsOn(matches, `gde:g${group}:pl:p5-6`));
    }
  });
});

describe('resolveStageRanking from stored rows', () => {
  it('ranks only the real entrants when the bracket is rebuilt from match keys', () => {
    const field = teams(8);
    const record = stage({
      config: {
        format: 'single_elim',
        pointsToWin: 13,
        time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
        placementScope: 4,
        advanceCount: 8,
      },
    });
    const seeds = placementSeedsForStageData(
      field.map((team, index) => ({ stageId: record.id, teamId: team.id, seedInStage: index + 1 })),
      field.map((team) => ({ id: team.id, teamNo: team.teamNo ?? 0 })),
    ).get(record.id) ?? [];
    let matches = persist(generateSingleElimination(field, record.config).matches);
    for (let guard = 0; guard < 50; guard += 1) {
      const next = matches.find(
        (match) => match.teamAId !== null && match.teamBId !== null && match.scoreA === null,
      );
      if (next === undefined) break;
      matches = playThrough(record, matches, next.matchKey, 'a', seeds);
    }

    const ranking = resolveStageRanking(record, matches, seeds);

    expect(ranking?.map((entry) => entry.teamId).sort()).toEqual(field.map((team) => team.id).sort());
    expect(ranking?.map((entry) => entry.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
