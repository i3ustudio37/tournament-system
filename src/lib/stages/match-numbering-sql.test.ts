import { describe, expect, it } from 'vitest';

import { assignMatchNumbers, type GeneratedStage } from './generate';
import type { RetainedMatch } from './retained-matches';

/**
 * `assignMatchNumbers` against the rule `persist_division_schedules_v1` re-derives
 * on the server (supabase/migrations/20261008100000_division_schedule_batches.sql,
 * the `ordered` / `free_number` CTEs). The oracle below is written from the SQL,
 * not from the TypeScript: candidates sorted `scheduled_at nulls last, court_no
 * nulls last, stage_order, match_key collate "C", stage_id`; the free numbers are
 * `generate_series(1, candidates + fixed)` minus the fixed numbers, and the i-th
 * candidate takes the i-th free number. The server refuses any payload that
 * differs, so the two must agree on every input, including ties and nulls.
 */

interface Row {
  match_key: string;
  court_no: number | null;
  scheduled_at: string | null;
  match_no?: number | null;
}

interface Target {
  stageId: string;
  stageOrder: number;
  rows: Row[];
}

function toStages(targets: readonly Target[]): GeneratedStage[] {
  return targets.map((target) => ({
    stage: { id: target.stageId, stageOrder: target.stageOrder },
    rows: target.rows.map((row) => ({ ...row, match_no: undefined })),
  })) as unknown as GeneratedStage[];
}

/** byte order of the UTF-8 text, which is what `collate "C"` compares */
function collateC(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

function nullsLast(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

interface OracleCandidate {
  at: number | null;
  court: number | null;
  stageOrder: number;
  matchKey: string;
  stageId: string;
  id: string;
}

function oracle(
  targets: readonly Target[],
  scored: readonly { stageId: string; matchKey: string; matchNo: number | null }[],
  retained: readonly RetainedMatch[],
): Map<string, number> {
  const protectedKey = new Set(scored.map((match) => `${match.stageId}\u0000${match.matchKey}`));
  const fixed = new Set<number>([
    ...scored.flatMap((match) => match.matchNo === null ? [] : [match.matchNo]),
    ...retained.flatMap((match) => !match.renumberable && match.matchNo !== null ? [match.matchNo] : []),
  ]);
  const candidates: OracleCandidate[] = [
    ...targets.flatMap((target) => target.rows
      // the payload carries a number only for a placed row (court or time)
      .filter((row) => (row.court_no !== null || row.scheduled_at !== null)
        && !protectedKey.has(`${target.stageId}\u0000${row.match_key}`))
      .map((row) => ({
        at: row.scheduled_at === null ? null : Date.parse(row.scheduled_at),
        court: row.court_no,
        stageOrder: target.stageOrder,
        matchKey: row.match_key,
        stageId: target.stageId,
        id: `target:${target.stageId}:${row.match_key}`,
      }))),
    ...retained.filter((match) => match.renumberable).map((match) => ({
      at: match.scheduledAt === null ? null : Date.parse(match.scheduledAt),
      court: match.courtNo,
      stageOrder: match.stageOrder,
      matchKey: match.matchKey,
      stageId: match.stageId,
      id: `retained:${match.id}`,
    })),
  ];

  candidates.sort((a, b) =>
    nullsLast(a.at, b.at) || nullsLast(a.court, b.court) || a.stageOrder - b.stageOrder
    || collateC(a.matchKey, b.matchKey) || collateC(a.stageId, b.stageId));

  const free: number[] = [];
  for (let value = 1; value <= candidates.length + fixed.size; value += 1) {
    if (!fixed.has(value)) free.push(value);
  }

  return new Map(candidates.map((candidate, index) => [candidate.id, free[index]]));
}

function retainedOf(partial: Partial<RetainedMatch> & { id: string }): RetainedMatch {
  return {
    divisionId: 'other',
    stageId: 'stage-other',
    stageOrder: 1,
    matchKey: 'm',
    matchNo: null,
    courtNo: 1,
    scheduledAt: '2026-08-15T01:00:00.000Z',
    startMinute: 540,
    occupancyMinutes: 50,
    playMinutes: 40,
    teamIds: [],
    renumberable: true,
    ...partial,
  };
}

function check(
  targets: readonly Target[],
  scored: readonly { stageId: string; matchKey: string; matchNo: number | null }[],
  retained: readonly RetainedMatch[],
) {
  const stages = toStages(targets);
  const renumber = assignMatchNumbers(stages, scored, retained);
  const expected = oracle(targets, scored, retained);
  const actual = new Map<string, number>();

  stages.forEach((entry, index) => {
    entry.rows.forEach((row, rowIndex) => {
      const source = targets[index].rows[rowIndex];
      const isProtected = scored.some((match) =>
        match.stageId === targets[index].stageId && match.matchKey === source.match_key);
      if (!isProtected && (source.court_no !== null || source.scheduled_at !== null)) {
        actual.set(`target:${targets[index].stageId}:${source.match_key}`, row.match_no as number);
      }
    });
  });
  for (const entry of renumber) actual.set(`retained:${entry.matchId}`, entry.matchNo);

  expect(actual).toEqual(expected);

  return { stages, renumber };
}

describe('assignMatchNumbers follows the persist_division_schedules_v1 rule', () => {
  it('numbers by time, court, stage order, key, then stage id, skipping fixed numbers', () => {
    const { stages, renumber } = check(
      [{
        stageId: 'stage-b',
        stageOrder: 1,
        rows: [
          { match_key: 'rr:m2', court_no: 1, scheduled_at: '2026-08-15T01:00:00.000Z' },
          { match_key: 'rr:m1', court_no: 1, scheduled_at: '2026-08-15T01:00:00.000Z' },
          { match_key: 'rr:m3', court_no: 2, scheduled_at: '2026-08-15T01:00:00.000Z' },
          { match_key: 'rr:m4', court_no: 1, scheduled_at: '2026-08-15T02:00:00.000Z' },
          { match_key: 'bye', court_no: null, scheduled_at: null },
        ],
      }],
      [],
      [
        retainedOf({ id: 'r1', matchKey: 'x', matchNo: 7, courtNo: 2, scheduledAt: '2026-08-15T00:30:00.000Z' }),
        retainedOf({ id: 'r2', matchKey: 'y', matchNo: 2, renumberable: false }),
        retainedOf({ id: 'r3', matchKey: 'z', matchNo: 1, courtNo: 1, scheduledAt: '2026-08-15T03:00:00.000Z' }),
      ],
    );

    // 固定號碼 2；候選依序 r1(00:30)、m1、m2、m3(court 2)、m4(02:00)、r3(03:00)。
    // 可用號碼 1,3,4,5,6,7。
    expect(stages[0].rows.map((row) => row.match_no)).toEqual([4, 3, 5, 6, null]);
    expect(Object.fromEntries(renumber.map((entry) => [entry.matchId, entry.matchNo])))
      .toEqual({ r1: 1, r3: 7 });
  });

  it('keeps the number of a scored target match and counts it as fixed', () => {
    const { stages } = check(
      [{
        stageId: 'stage-a',
        stageOrder: 1,
        rows: [
          { match_key: 'm1', court_no: 1, scheduled_at: '2026-08-15T01:00:00.000Z' },
          { match_key: 'm2', court_no: 1, scheduled_at: '2026-08-15T02:00:00.000Z' },
        ],
      }],
      [{ stageId: 'stage-a', matchKey: 'm1', matchNo: 1 }],
      [retainedOf({ id: 'r', scheduledAt: '2026-08-15T00:00:00.000Z' })],
    );

    expect(stages[0].rows.map((row) => row.match_no)).toEqual([1, 3]);
  });

  it('sorts a missing time or court after every real one', () => {
    check(
      [{
        stageId: 'stage-a',
        stageOrder: 1,
        rows: [
          { match_key: 'late', court_no: 2, scheduled_at: '2026-08-15T09:00:00.000Z' },
          { match_key: 'courtless', court_no: null, scheduled_at: '2026-08-15T01:00:00.000Z' },
          { match_key: 'timeless', court_no: 1, scheduled_at: null },
        ],
      }],
      [],
      [],
    );
  });

  it('agrees with the SQL rule on seeded random events', () => {
    let seed = 7;
    const next = (bound: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % bound;
    };
    const keys = ['a', 'b', 'rr:g1:r1:m1', 'rr:g1:r1:m10', 'rr:g1:r1:m2', 'de:wb:r2:m1', 'swiss:r2:m1', 'Z', 'é'];
    const at = (): string | null => next(8) === 0
      ? null
      : new Date(Date.UTC(2026, 7, 15, 0, 0) + next(6) * 30 * 60_000).toISOString();

    for (let round = 0; round < 200; round += 1) {
      const targets: Target[] = Array.from({ length: 1 + next(3) }, (_u, index) => ({
        stageId: `stage-${String.fromCharCode(97 + index)}`,
        stageOrder: 1 + next(2),
        rows: [...new Set(Array.from({ length: next(7) }, () => keys[next(keys.length)]))].map((key) => ({
          match_key: key,
          court_no: next(5) === 0 ? null : 1 + next(3),
          scheduled_at: at(),
        })),
      }));
      const scored = targets.flatMap((target) => target.rows
        .filter((row) => (row.court_no !== null || row.scheduled_at !== null) && next(5) === 0)
        .map((row) => ({ stageId: target.stageId, matchKey: row.match_key, matchNo: 1 + next(12) })));
      // numbers fixed by scored and by non-renumberable retained rows never collide
      const taken = new Set(scored.map((match) => match.matchNo));
      const retained = Array.from({ length: next(8) }, (_u, index) => {
        const renumberable = next(3) !== 0;
        let matchNo: number | null = null;
        if (!renumberable) {
          do matchNo = 1 + next(14); while (taken.has(matchNo));
          taken.add(matchNo);
        }
        return retainedOf({
          id: `r${index}`,
          stageId: `stage-${String.fromCharCode(120 + next(2))}`,
          stageOrder: 1 + next(2),
          matchKey: keys[next(keys.length)],
          courtNo: next(5) === 0 ? null : 1 + next(3),
          scheduledAt: at(),
          matchNo,
          renumberable,
        });
      });
      // scored numbers must be unique among themselves
      if (new Set(scored.map((match) => match.matchNo)).size !== scored.length) continue;

      check(targets, scored, retained);
    }
  });
});
