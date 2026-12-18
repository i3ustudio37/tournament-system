import { describe, expect, it } from 'vitest';

import type { StageConfig } from '@/lib/engine';

import { defaultStageConfig } from './config';
import { derivePlaceholderLabels, matchRef } from './schedule';
import {
  availabilityOf,
  compareByStart,
  endsBlockedReason,
  endsComplete,
  positionLabel,
  priorStageFor,
  validateEnds,
  validateTotals,
} from './scoring';
import type { MatchRecord, StageRecord } from './types';

const OPEN: StageConfig = {
  format: 'round_robin',
  pointsToWin: 13,
  time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
};

const ENDS: StageConfig = {
  format: 'single_elim',
  pointsToWin: 13,
  time: { mode: 'ends', endsLimit: 3, minutesPerEnd: 8, bufferMinutes: 10 },
};

function match(overrides: Partial<MatchRecord> & { matchKey: string }): MatchRecord {
  return {
    id: `id-${overrides.matchKey}`,
    stageId: 'stage-1',
    roundNo: 1,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt: '2026-08-01T09:00:00+08:00',
    exactTime: true,
    conditional: false,
    status: 'pending',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

describe('validateTotals', () => {
  it('accepts two ordinary scores', () => {
    expect(validateTotals({ a: '13', b: '7' }, OPEN, true)).toEqual({
      ok: true,
      value: { a: 13, b: 7 },
    });
  });

  it('refuses a score above the stage’s target', () => {
    const result = validateTotals({ a: '14', b: '7' }, OPEN, true);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.field).toBe('scoreA');
    expect(result.ok === false && result.error).toContain('13');
  });

  it('accepts a score exactly at the target', () => {
    expect(validateTotals({ a: '13', b: '13' }, OPEN, false).ok).toBe(true);
  });

  it('refuses a draw when the referee is finishing the match', () => {
    const result = validateTotals({ a: '7', b: '7' }, OPEN, true);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('平手');
  });

  it('allows a level score while the match is still running', () => {
    expect(validateTotals({ a: '7', b: '7' }, OPEN, false)).toEqual({
      ok: true,
      value: { a: 7, b: 7 },
    });
  });

  it('refuses anything that is not a whole number', () => {
    expect(validateTotals({ a: '7.5', b: '3' }, OPEN, true).ok).toBe(false);
    expect(validateTotals({ a: '', b: '3' }, OPEN, true).ok).toBe(false);
    expect(validateTotals({ a: '-1', b: '3' }, OPEN, true).ok).toBe(false);
    expect(validateTotals({ a: 13, b: '3' }, OPEN, true).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Ends
// ---------------------------------------------------------------------------

describe('validateEnds', () => {
  it('accepts a full set of ends', () => {
    expect(
      validateEnds([{ a: '3', b: '0' }, { a: '0', b: '2' }, { a: '1', b: '0' }], ENDS),
    ).toEqual({ ok: true, value: [{ a: 3, b: 0 }, { a: 0, b: 2 }, { a: 1, b: 0 }] });
  });

  it('accepts a part-played match', () => {
    expect(validateEnds([{ a: '3', b: '0' }], ENDS).ok).toBe(true);
  });

  it('refuses an end where both sides scored', () => {
    const result = validateEnds([{ a: '3', b: '2' }], ENDS);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('第 1 局');
  });

  it('refuses an end nobody scored in', () => {
    const result = validateEnds([{ a: '3', b: '0' }, { a: '0', b: '0' }], ENDS);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('第 2 局');
  });

  it('refuses an end worth more than six points', () => {
    expect(validateEnds([{ a: '7', b: '0' }], ENDS).ok).toBe(false);
    expect(validateEnds([{ a: '6', b: '0' }], ENDS).ok).toBe(true);
  });

  it('refuses an extra end once the limit has already separated them', () => {
    const decided = [{ a: '3', b: '0' }, { a: '2', b: '0' }, { a: '0', b: '1' }];
    const result = validateEnds([...decided, { a: '1', b: '0' }], ENDS);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('3 局');
  });

  it('allows an extra end when the limit left the totals level', () => {
    // 3-0, 0-2, 0-1 → 3:3 after three ends. A drawn `done` match is refused by
    // the database, so the tie has to be played out.
    const level = [{ a: '3', b: '0' }, { a: '0', b: '2' }, { a: '0', b: '1' }];

    expect(validateEnds([...level, { a: '2', b: '0' }], ENDS).ok).toBe(true);
  });

  it('refuses an end played after an extra end had already decided it', () => {
    // endsLimit 2, level 6:6 at the limit, decided 9:6 at end three. The two
    // ends after that would hand the match to the side that lost it — 11:10 —
    // and no browser sends them; a hand-rolled POST does.
    const twoEnds: StageConfig = {
      ...ENDS,
      time: { mode: 'ends', endsLimit: 2, minutesPerEnd: 8, bufferMinutes: 10 },
    };
    const result = validateEnds(
      [
        { a: '6', b: '0' },
        { a: '0', b: '6' },
        { a: '3', b: '0' },
        { a: '0', b: '4' },
        { a: '2', b: '0' },
      ],
      twoEnds,
    );

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.field).toBe('ends');
    expect(result.ok === false && result.error).toContain('2 局');
  });

  it('accepts the one extra end that breaks a tie at the limit', () => {
    const twoEnds: StageConfig = {
      ...ENDS,
      time: { mode: 'ends', endsLimit: 2, minutesPerEnd: 8, bufferMinutes: 10 },
    };

    // 6:0, 0:6 → level at the limit, so one more end may be played. It decides
    // the match, and that is where the ends stop.
    expect(
      validateEnds([{ a: '6', b: '0' }, { a: '0', b: '6' }, { a: '3', b: '0' }], twoEnds).ok,
    ).toBe(true);
  });

  it('refuses a running total above the stage’s target score', () => {
    const longStage: StageConfig = {
      ...ENDS,
      time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
    };
    const result = validateEnds(
      [{ a: '6', b: '0' }, { a: '6', b: '0' }, { a: '6', b: '0' }],
      longStage,
    );

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('13 分');
  });

  it('accepts a running total that reaches the target exactly', () => {
    const longStage: StageConfig = {
      ...ENDS,
      time: { mode: 'ends', endsLimit: 5, minutesPerEnd: 8, bufferMinutes: 10 },
    };

    expect(
      validateEnds(
        [{ a: '6', b: '0' }, { a: '0', b: '2' }, { a: '6', b: '0' }, { a: '1', b: '0' }],
        longStage,
      ).ok,
    ).toBe(true);
  });
});

describe('endsComplete / endsBlockedReason', () => {
  it('is complete once the limit is reached and the totals differ', () => {
    const ends = [{ a: 3, b: 0 }, { a: 0, b: 2 }, { a: 1, b: 0 }];

    expect(endsComplete(ends, ENDS)).toBe(true);
    expect(endsBlockedReason(ends, ENDS)).toBeNull();
  });

  it('is not complete while ends remain, and says how many', () => {
    const ends = [{ a: 3, b: 0 }];

    expect(endsComplete(ends, ENDS)).toBe(false);
    expect(endsBlockedReason(ends, ENDS)).toContain('2 局');
  });

  it('is not complete when the full set ties', () => {
    const ends = [{ a: 3, b: 0 }, { a: 0, b: 2 }, { a: 0, b: 1 }];

    expect(endsComplete(ends, ENDS)).toBe(false);
    expect(endsBlockedReason(ends, ENDS)).toContain('同分');
  });
});

// ---------------------------------------------------------------------------
// Playability
// ---------------------------------------------------------------------------

describe('availabilityOf', () => {
  const empty = new Map<string, { a: string | null; b: string | null }>();

  it('is ready when both teams are known and nothing is recorded', () => {
    const target = match({ matchKey: 'se:r1:m1', teamAId: 't1', teamBId: 't2' });

    expect(availabilityOf({ match: target, stageMatches: [target], placeholders: empty })).toEqual({
      kind: 'ready',
    });
  });

  it('is done once a final score is recorded', () => {
    const target = match({
      matchKey: 'se:r1:m1',
      teamAId: 't1',
      teamBId: 't2',
      scoreA: 13,
      scoreB: 4,
      status: 'done',
    });

    expect(availabilityOf({ match: target, stageMatches: [target], placeholders: empty })).toEqual({
      kind: 'done',
    });
  });

  it('is a bye when the row carries no court and no time', () => {
    const target = match({
      matchKey: 'se:r1:m1',
      teamAId: 't1',
      courtNo: null,
      scheduledAt: null,
    });

    expect(availabilityOf({ match: target, stageMatches: [target], placeholders: empty })).toEqual({
      kind: 'bye',
      winnerTeamId: 't1',
    });
  });

  it('names the earlier match a waiting bracket slot depends on', () => {
    const feeders = [
      match({ matchKey: 'de:wb:r1:m1', teamAId: 't1', teamBId: 't2' }),
      match({ matchKey: 'de:wb:r1:m2', teamAId: 't3', teamBId: 't4' }),
    ];
    const target = match({ matchKey: 'de:wb:r2:m1', roundNo: 2 });

    const availability = availabilityOf({
      match: target,
      stageMatches: [...feeders, target],
      placeholders: empty,
    });

    expect(availability.kind).toBe('waiting');
    expect(availability.kind === 'waiting' && availability.reason).toContain('勝部 · 第 1 輪 第 2 場');
  });

  it('exposes each direct unfinished feeder as a structured dependency', () => {
    const feeders = [
      match({ matchKey: 'se:r1:m1', teamAId: 't1', teamBId: 't2' }),
      match({ matchKey: 'se:r1:m2', teamAId: 't3', teamBId: 't4' }),
    ];
    const target = match({ matchKey: 'se:r2:m1', roundNo: 2 });

    const availability = availabilityOf({
      match: target,
      stageMatches: [...feeders, target],
      placeholders: empty,
    });

    expect(availability.kind).toBe('waiting');
    expect(availability.kind === 'waiting' && availability.dependencies).toEqual([
      {
        matchRef: 'stage-1\u0000se:r1:m1',
        stageId: 'stage-1',
        matchKey: 'se:r1:m1',
        label: '第 1 輪 第 1 場 勝隊',
      },
      {
        matchRef: 'stage-1\u0000se:r1:m2',
        stageId: 'stage-1',
        matchKey: 'se:r1:m2',
        label: '第 1 輪 第 2 場 勝隊',
      },
    ]);
  });

  it('drops a feeder that has already been played', () => {
    const played = match({
      matchKey: 'de:wb:r1:m1',
      teamAId: 't1',
      teamBId: 't2',
      scoreA: 13,
      scoreB: 3,
      status: 'done',
    });
    const pending = match({ matchKey: 'de:wb:r1:m2', teamAId: 't3', teamBId: 't4' });
    const target = match({ matchKey: 'de:wb:r2:m1', roundNo: 2, teamAId: 't1' });

    const availability = availabilityOf({
      match: target,
      stageMatches: [played, pending, target],
      placeholders: empty,
    });

    expect(availability.kind === 'waiting' && availability.reason).toContain('第 1 輪 第 2 場');
    expect(availability.kind === 'waiting' && availability.reason).not.toContain('第 1 輪 第 1 場');
    expect(availability.kind === 'waiting' && availability.dependencies).toEqual([
      {
        matchRef: 'stage-1\u0000de:wb:r1:m2',
        stageId: 'stage-1',
        matchKey: 'de:wb:r1:m2',
        label: '勝部 · 第 1 輪 第 2 場 勝隊',
      },
    ]);
  });

  it('lists only unfinished direct feeders, not their unfinished ancestors', () => {
    const ancestors = [
      match({ matchKey: 'se:r1:m1', teamAId: 't1', teamBId: 't2' }),
      match({ matchKey: 'se:r1:m2', teamAId: 't3', teamBId: 't4' }),
      match({ matchKey: 'se:r1:m3', teamAId: 't5', teamBId: 't6' }),
      match({ matchKey: 'se:r1:m4', teamAId: 't7', teamBId: 't8' }),
    ];
    const settledDirect = match({
      matchKey: 'se:r2:m1',
      roundNo: 2,
      teamAId: 't1',
      teamBId: 't3',
      scoreA: 13,
      scoreB: 8,
      status: 'done',
    });
    const unfinishedDirect = match({ matchKey: 'se:r2:m2', roundNo: 2 });
    const target = match({ matchKey: 'se:r3:m1', roundNo: 3, teamAId: 't1' });

    const availability = availabilityOf({
      match: target,
      stageMatches: [...ancestors, settledDirect, unfinishedDirect, target],
      placeholders: empty,
    });

    expect(availability.kind === 'waiting' && availability.dependencies).toEqual([
      {
        matchRef: 'stage-1\u0000se:r2:m2',
        stageId: 'stage-1',
        matchKey: 'se:r2:m2',
        label: '第 2 輪 第 2 場 勝隊',
      },
    ]);
  });

  it('names the qualifying place a later stage is waiting on', () => {
    const stages: StageRecord[] = [
      {
        id: 'stage-1',
        stageOrder: 1,
        name: '預賽',
        format: 'round_robin',
        config: {
          format: 'round_robin',
          pointsToWin: 13,
          time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
          groupCount: 1,
          advanceCount: 4,
        },
        divisionId: 'div-1',
        status: 'active',
      },
      {
        id: 'stage-2',
        stageOrder: 2,
        name: '決賽',
        format: 'single_elim',
        config: {
          format: 'single_elim',
          pointsToWin: 13,
          time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
          advanceCount: null,
        },
        divisionId: 'div-1',
        status: 'draft',
      },
    ];

    const target = match({ matchKey: 'se:r1:m1', stageId: 'stage-2' });
    const unfinished = match({
      matchKey: 'rr:g1:r1:m1',
      stageId: 'stage-1',
      groupNo: 1,
      teamAId: 't1',
      teamBId: 't2',
    });
    const finished = match({
      matchKey: 'rr:g1:r1:m2',
      stageId: 'stage-1',
      groupNo: 1,
      teamAId: 't3',
      teamBId: 't4',
      scoreA: 13,
      scoreB: 7,
      status: 'done',
    });
    const voided = match({
      matchKey: 'de:gf:2',
      stageId: 'stage-1',
      conditional: true,
    });

    const availability = availabilityOf({
      match: target,
      stageMatches: [target],
      placeholders: derivePlaceholderLabels(stages),
      priorStage: { name: '預賽', matches: [unfinished, finished, voided] },
      voided: new Set([matchRef(voided.stageId, voided.matchKey)]),
    });

    expect(availability.kind).toBe('waiting');
    expect(availability.kind === 'waiting' && availability.reason).toContain('「預賽」第');
    expect(availability.kind === 'waiting' && availability.dependencies).toEqual([
      {
        matchRef: 'stage-1\u0000rr:g1:r1:m1',
        stageId: 'stage-1',
        matchKey: 'rr:g1:r1:m1',
        label: '預賽 · A 組 · 第 1 輪 第 1 場',
      },
    ]);
    expect(availability.kind === 'waiting' && availability.reason).toContain(
      '「預賽 · A 組 · 第 1 輪 第 1 場」結果',
    );
  });

  it('summarises a Swiss stage instead of listing every remaining pairing', () => {
    const stages: StageRecord[] = [
      {
        id: 'stage-1',
        stageOrder: 1,
        name: '瑞士制四輪',
        format: 'swiss',
        config: {
          format: 'swiss',
          pointsToWin: 13,
          time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
          roundCount: 4,
          advanceCount: 8,
        },
        divisionId: 'div-1',
        status: 'active',
      },
      {
        id: 'stage-2',
        stageOrder: 2,
        name: '決賽',
        format: 'single_elim',
        config: {
          format: 'single_elim',
          pointsToWin: 13,
          time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
          advanceCount: null,
        },
        divisionId: 'div-1',
        status: 'draft',
      },
    ];
    const placeholders = derivePlaceholderLabels(stages);
    const target = match({ matchKey: 'se:r1:m1', stageId: 'stage-2' });
    const slots = placeholders.get(matchRef('stage-2', 'se:r1:m1'));
    const remaining = Array.from({ length: 6 }, (_, index) =>
      match({
        matchKey: `sw:r4:m${index + 1}`,
        stageId: 'stage-1',
        roundNo: 4,
        teamAId: `t${index * 2 + 1}`,
        teamBId: `t${index * 2 + 2}`,
      }),
    );

    const availability = availabilityOf({
      match: target,
      stageMatches: [target],
      placeholders,
      priorStage: priorStageFor(stages, remaining, stages[1]),
      stages,
    });

    const ranks = [slots?.a, slots?.b].map((label) => /第 (\d+) 名/.exec(label ?? '')?.[1]);
    expect(availability.kind).toBe('waiting');
    expect(availability.kind === 'waiting' && availability.reason).toBe(
      `等待「瑞士制四輪」結束（第 ${ranks.join('、')} 名）`,
    );
    // #48: one entry for the whole stage, pointing at its first remaining match.
    expect(availability.kind === 'waiting' && availability.dependencies).toEqual([{
      matchRef: matchRef('stage-1', 'sw:r4:m1'),
      stageId: 'stage-1',
      matchKey: 'sw:r4:m1',
      label: '「瑞士制四輪」其餘場次',
      remaining: 6,
    }]);
  });

  it('keeps the plain qualifier wording once a Swiss stage has finished', () => {
    const stages: StageRecord[] = [
      {
        id: 'stage-1',
        stageOrder: 1,
        name: '瑞士制',
        format: 'swiss',
        config: {
          format: 'swiss',
          pointsToWin: 13,
          time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
          roundCount: 3,
          advanceCount: 4,
        },
        divisionId: 'div-1',
        status: 'active',
      },
      {
        id: 'stage-2',
        stageOrder: 2,
        name: '決賽',
        format: 'single_elim',
        config: {
          format: 'single_elim',
          pointsToWin: 13,
          time: { mode: 'open', minutes: 45, bufferMinutes: 10 },
          advanceCount: null,
        },
        divisionId: 'div-1',
        status: 'draft',
      },
    ];
    const target = match({ matchKey: 'se:r1:m1', stageId: 'stage-2' });
    const finished = match({
      matchKey: 'sw:r3:m1',
      stageId: 'stage-1',
      teamAId: 't1',
      teamBId: 't2',
      scoreA: 13,
      scoreB: 5,
      status: 'done',
    });

    const availability = availabilityOf({
      match: target,
      stageMatches: [target],
      placeholders: derivePlaceholderLabels(stages),
      priorStage: priorStageFor(stages, [finished], stages[1]),
      stages,
    });

    expect(availability.kind === 'waiting' && availability.reason).toMatch(
      /^等待 「瑞士制」第 \d+ 名、「瑞士制」第 \d+ 名$/,
    );
  });

  it('treats a bye feeder as decided, since it will never carry a result', () => {
    const bye = match({ matchKey: 'se:r1:m1', teamAId: 't1', courtNo: null, scheduledAt: null });
    const pending = match({ matchKey: 'se:r1:m2', teamAId: 't3', teamBId: 't4' });
    const target = match({ matchKey: 'se:r2:m1', roundNo: 2 });

    const availability = availabilityOf({
      match: target,
      stageMatches: [bye, pending, target],
      placeholders: empty,
    });

    expect(availability.kind === 'waiting' && availability.reason).toContain('第 1 輪 第 2 場');
    expect(availability.kind === 'waiting' && availability.reason).not.toContain('第 1 輪 第 1 場');
    expect(availability.kind === 'waiting' && availability.dependencies).toEqual([
      {
        matchRef: 'stage-1\u0000se:r1:m2',
        stageId: 'stage-1',
        matchKey: 'se:r1:m2',
        label: '第 1 輪 第 2 場 勝隊',
      },
    ]);
  });

  it('says the qualifiers are not filled in when every feeder is settled', () => {
    const bye = match({ matchKey: 'se:r1:m1', teamAId: 't1', courtNo: null, scheduledAt: null });
    const played = match({
      matchKey: 'se:r1:m2',
      teamAId: 't3',
      teamBId: 't4',
      scoreA: 13,
      scoreB: 2,
      status: 'done',
    });
    const target = match({ matchKey: 'se:r2:m1', roundNo: 2 });

    const availability = availabilityOf({
      match: target,
      stageMatches: [bye, played, target],
      placeholders: empty,
    });

    expect(availability.kind === 'waiting' && availability.reason).toBe(
      '前面幾場的晉級隊伍還沒有填進這場比賽。',
    );
    expect(availability.kind === 'waiting' && availability.dependencies).toEqual([]);
  });

  it('falls back to a plain sentence when nothing can be named', () => {
    const target = match({ matchKey: 'se:r1:m1' });

    const availability = availabilityOf({
      match: target,
      stageMatches: [target],
      placeholders: empty,
    });

    expect(availability.kind === 'waiting' && availability.reason).toContain('前一個階段');
  });
});

describe('positionLabel', () => {
  it('names a round-robin match by its group and round', () => {
    expect(positionLabel({ matchKey: 'rr:g2:r3:m1', groupNo: 2, roundNo: 3 })).toBe(
      'B 組 · 第 3 輪',
    );
  });

  it('names a bracket match by its key', () => {
    expect(positionLabel({ matchKey: 'de:lb:r2:m1', groupNo: null, roundNo: 3 })).toBe(
      '敗部 · 第 2 輪 第 1 場',
    );
  });

  it.each([
    ['double_elim', '3–4名賽'],
    ['single_elim', '季軍賽'],
  ] as const)('names a legacy placement match in %s when its stage is known', (format, label) => {
    const stage: StageRecord = {
      id: 'final', divisionId: 'div-1', name: '決賽', stageOrder: 1, status: 'active', format, config: defaultStageConfig(format),
    };
    expect(positionLabel({ matchKey: 'pl:p3-4', groupNo: null, roundNo: 1, stageId: stage.id }, [stage])).toBe(label);
  });

  it.each([
    ['double_elim', '3–4名賽'],
    ['single_elim', '季軍賽'],
  ] as const)('names a legacy placement match with only %s elimination context', (format, label) => {
    const stage: StageRecord = {
      id: 'final', divisionId: 'div-1', name: '決賽', stageOrder: 1, status: 'active', format, config: defaultStageConfig(format),
    };
    expect(positionLabel({ matchKey: 'pl:p3-4', groupNo: null, roundNo: 1 }, [stage])).toBe(label);
  });

  it('keeps the placement label when the stage is unknown', () => {
    expect(positionLabel({ matchKey: 'pl:p3-4', groupNo: null, roundNo: 1 })).toBe('季軍賽');
  });
});

describe('compareByStart', () => {
  it('sorts by time, then by court', () => {
    const rows = [
      { minute: 600, court: 2 },
      { minute: 540, court: 3 },
      { minute: 600, court: 1 },
    ];

    expect([...rows].sort(compareByStart)).toEqual([
      { minute: 540, court: 3 },
      { minute: 600, court: 1 },
      { minute: 600, court: 2 },
    ]);
  });

  it('sorts a match with no time to the bottom', () => {
    const rows = [{ minute: null, court: null }, { minute: 900, court: 1 }];

    expect([...rows].sort(compareByStart)[0]).toEqual({ minute: 900, court: 1 });
  });
});
