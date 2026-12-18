import { describe, expect, it } from 'vitest';
import * as schedule from './schedule';

import { FIXTURE_EVENT_DATE, fixtureDivisionWith, fixtureSchedule } from '@/lib/divisions/fixtures';
import { retryPublicationReadiness, buildGenerateReadiness } from './generate-readiness';
import { eventTimestamp } from './mapping';
import { parseActiveCourtOverlap } from './match-write-response';
import { assessManualSchedule, describeActiveCourtOverlap, findScheduleConflicts, matchRef, type ConflictContext } from './schedule';
import { stageOf, teamsOf } from './trial-fixtures';
import type { MatchRecord } from './types';

const resources = fixtureSchedule({ courtCount: 2, dayStartMinute: 0, extraDays: [
  { date: '2026-08-16', dayOrder: 2, startMinute: 0, endMinute: 1440, breaks: [] },
] });
const firstDivision = resources.divisions[0];
const secondDivision = fixtureDivisionWith(resources.days, { id: 'second', name: '乙組', divisionOrder: 2, courtNos: [1, 2] });
const long = stageOf('long', 1, '長場', 'round_robin', {
  time: { mode: 'timed', minutes: 40, bufferMinutes: 10 }, groupCount: 1, pointsToWin: 13,
}, firstDivision.id);
const short = stageOf('short', 1, '短場', 'round_robin', {
  time: { mode: 'timed', minutes: 25, bufferMinutes: 0 }, groupCount: 1, pointsToWin: 13,
}, secondDivision.id);

describe('release a finished court for an active match', () => {
  const moving = match(long.id, 1, 540, 1, { status: 'playing' });
  const done = match(short.id, 2, 540, 1, { status: 'done' });
  const movingRef = matchRef(moving.stageId, moving.matchKey);
  const doneRef = matchRef(done.stageId, done.matchKey);

  it.each([
    ['playing', moving, done, [], true],
    ['called pending', { ...moving, status: 'pending' }, done, [moving.id], true],
    ['pending with an actual start', { ...moving, status: 'pending', actualStartedAt: moving.scheduledAt }, done, [], true],
    ['uncalled pending', { ...moving, status: 'pending' }, done, [], false],
    ['own finished state', { ...moving, status: 'done', actualStartedAt: moving.scheduledAt }, done, [], false],
    ['uncalled pending neighbor', moving, { ...done, status: 'pending' }, [], false],
    ['playing neighbor', moving, { ...done, status: 'playing' }, [], false],
    ['finished neighbor with residual call', moving, done, [done.id], false],
    ['reversed direction', done, moving, [], false],
  ] as const)('checks %s', (_case, target, neighbor, calls, expected) => {
    expect(schedule.releasedCourtPair(target, neighbor, new Set<string>(calls))).toBe(expected);
  });

  it.each([[540, false], [580, false], [540, true], [580, true]] as const)(
    'checks release at %s with publishing=%s', (minute, publishing) => {
      const result = assessManualSchedule(context([moving, { ...done, scheduledAt: eventTimestamp(FIXTURE_EVENT_DATE, minute) }]),
        { courtRefs: new Set([movingRef]), publishing });
      expect(result.hard).toHaveLength(publishing && minute === 540 ? 1 : 0);
      expect(result.warnings).toHaveLength(publishing && minute === 580 ? 1 : 0);
    },
  );

  it.each([[[doneRef]], [[movingRef, doneRef]]])('keeps conflicting changes to the finished row (%s)', (refs) => {
    expect(assessManualSchedule(context([moving, done]), { courtRefs: new Set(refs) }).hard).toHaveLength(1);
  });

  it('keeps the conflict with a residual call on the unmoved finished row', () => {
    expect(assessManualSchedule(context([moving, done]), {
      courtRefs: new Set([movingRef]), calledIds: new Set([done.id]),
    }).hard).toHaveLength(1);
  });
});

function match(stageId: string, number: number, minute: number, courtNo: number, extra: Partial<MatchRecord> = {}): MatchRecord {
  return {
    id: `match-${number}`, matchKey: `rr:g1:r1:m${number}`, stageId, roundNo: 1, groupNo: 1,
    teamAId: null, teamBId: null, scoreA: null, scoreB: null, matchNo: number, courtNo,
    scheduledAt: eventTimestamp(FIXTURE_EVENT_DATE, minute), exactTime: true, conditional: false, status: 'pending', ...extra,
  };
}

function context(matches: MatchRecord[]): ConflictContext {
  return { stages: [long, short], resources, divisions: [firstDivision, secondDivision],
    eventDate: FIXTURE_EVENT_DATE, teamNames: new Map([['shared', '松隊']]), matches };
}

describe('manual scheduling', () => {
  const a = match(long.id, 1, 540, 2);
  const b = match(short.id, 2, 540, 1);
  const c = match(short.id, 3, 565, 1);
  const swappedContext = (following: MatchRecord) => context([{ ...a, courtNo: 1 }, { ...b, courtNo: 2 }, following]);

  it('gains one play overlap only after the two slots are swapped, including across divisions', () => {
    expect(assessManualSchedule(context([a, b, c]))).toEqual({ hard: [], warnings: [] });
    expect(assessManualSchedule(swappedContext(c))).toEqual({ hard: [], warnings: [{ kind: 'court_double_booked',
      refs: [matchRef(a.stageId, a.matchKey), matchRef(c.stageId, c.matchKey)], message: '第 1 場與第 3 場在場地 1 時間重疊' }] });
    expect(assessManualSchedule(context([c, { ...b, courtNo: 2 }, { ...a, courtNo: 1 }])).warnings).toHaveLength(1);
  });

  it.each([a.id, c.id])('refuses play overlap when %s was called', (called) => {
    const result = assessManualSchedule(swappedContext(c), { calledIds: new Set([called]) });
    expect(result.warnings).toEqual([]);
    expect(result.hard).toEqual([expect.objectContaining({ message: expect.stringMatching(/第 [13] 場已叫場，與第 [13] 場.*取消叫場/) })]);
  });

  it('protects the playing neighbor with no start timestamp', () => {
    expect(assessManualSchedule(swappedContext({ ...c, status: 'playing' })).hard[0].message).toBe(
      '第 3 場已開打，與第 1 場在場地 1 的比賽時間重疊。請改排其他時間或場地。',
    );
  });

  describe.each(['moved match', 'neighbor'] as const)('%s', (side) => {
    const moved = { ...a, courtNo: 1 };
    const otherCourt: MatchRecord = { ...b, courtNo: 2, status: 'playing' };
    const actualStartedAt = side === 'moved match' ? a.scheduledAt : c.scheduledAt;
    const assess = (state: Partial<MatchRecord>) => assessManualSchedule(
      context([side === 'moved match' ? { ...moved, ...state } : moved, otherCourt,
        side === 'neighbor' ? { ...c, ...state } : c]),
      { refs: new Set([matchRef(a.stageId, a.matchKey)]) },
    );

    it.each([
      ['done with a start timestamp', { status: 'done', actualStartedAt }],
      ['done with no start timestamp', { status: 'done', actualStartedAt: null }],
      ['pending with no start timestamp', { status: 'pending', actualStartedAt: null }],
    ] as const)('reports only a court warning when %s', (_example, state) => {
      expect(assess(state)).toEqual({ hard: [], warnings: [{ kind: 'court_double_booked',
        refs: [matchRef(a.stageId, a.matchKey), matchRef(c.stageId, c.matchKey)],
        message: '第 1 場與第 3 場在場地 1 時間重疊' }] });
    });

    it.each([
      ['playing', { status: 'playing', actualStartedAt }],
      ['pending with a start timestamp', { status: 'pending', actualStartedAt }],
    ] as const)('hard blocks when %s', (_example, state) => {
      const [active, other] = side === 'moved match' ? [1, 3] : [3, 1];
      expect(assess(state).hard).toEqual([{ kind: 'court_double_booked',
        refs: [matchRef(a.stageId, a.matchKey), matchRef(c.stageId, c.matchKey)],
        message: `第 ${active} 場已開打，與第 ${other} 場在場地 1 的比賽時間重疊。請改排其他時間或場地。` }]);
    });
  });

  it.each([580, 589, 590])('distinguishes court buffer from no overlap at %s', (minute) => {
    const next = match(short.id, 3, minute, 1);
    const result = assessManualSchedule(swappedContext(next), { calledIds: new Set([c.id]) });
    expect(result.hard).toEqual([]);
    expect(result.warnings).toEqual(minute === 590 ? [] : [expect.objectContaining({ kind: 'court_buffer' })]);
  });

  it('separates real team overlap from scheduled rest even on different courts', () => {
    const prior = match(long.id, 1, 540, 1, { teamAId: 'shared' });
    expect(assessManualSchedule(context([prior, match(long.id, 2, 579, 2, { teamBId: 'shared' })])).warnings)
      .toEqual([expect.objectContaining({ kind: 'team_double_booked' })]);
    const next = match(long.id, 2, 580, 2, { teamBId: 'shared' });
    expect(assessManualSchedule(context([prior, next])).warnings).toEqual([expect.objectContaining({
      kind: 'team_buffer', teamId: 'shared', refs: [matchRef(prior.stageId, prior.matchKey), matchRef(next.stageId, next.matchKey)],
      playEndsAt: '2026-08-15T01:40:00.000Z', earliestStartAt: '2026-08-15T01:50:00.000Z',
      message: '松隊 在第 1 場後休息不足，最早 09:50 可開始',
    })]);
    expect(findScheduleConflicts(context([prior, next]), { includeTeamBuffer: true }).map(({ kind }) => kind)).toEqual(['team_buffer']);
  });

  it('detects both buffers across midnight and allows the exact boundary', () => {
    const first = match(long.id, 1, 1400, 1, { teamAId: 'shared' });
    const second = match(short.id, 2, 1440, 1, { teamAId: 'shared' });
    expect(assessManualSchedule(context([first, second]), { publishing: true })).toMatchObject({
      hard: [], warnings: [{ kind: 'team_buffer', message: expect.stringContaining('00:10') }, { kind: 'court_buffer' }],
    });
    const boundary = { ...second, scheduledAt: eventTimestamp(FIXTURE_EVENT_DATE, 1450) };
    expect(assessManualSchedule(context([first, boundary]), { publishing: true })).toEqual({ hard: [], warnings: [] });
  });

  it('keeps all-pending play overlaps hard for publication', () => {
    expect(assessManualSchedule(swappedContext(c), { publishing: true })).toMatchObject({
      hard: [{ kind: 'court_double_booked' }], warnings: [],
    });
  });

  it('describes a projected batch row by its stage and match key before it has an ID', () => {
    const stageId = '10000000-0000-4000-8000-000000000001';
    const establishedStageId = '10000000-0000-4000-8000-000000000002';
    const establishedId = '10000000-0000-4000-8000-000000000003';
    const parsed = parseActiveCourtOverlap({
      ok: false, code: 'court_overlap_active', match: { stage_id: stageId, match_key: a.matchKey },
      other_match: { stage_id: establishedStageId, match_key: c.matchKey, match_id: establishedId },
      blocked_matches: [{ match_id: establishedId, called: true, started: false }],
    });
    expect(parsed?.match).toEqual({ stageId, matchKey: a.matchKey, matchId: undefined });
    if (!parsed) throw new Error('expected a structured rejection');
    const message = describeActiveCourtOverlap(parsed, {
      ...context([{ ...a, stageId, matchNo: null, courtNo: 1 }, { ...c, stageId: establishedStageId, id: establishedId }]),
      stages: [{ ...long, id: stageId }, { ...short, id: establishedStageId }],
    });
    expect(message).toMatch(/第 3 場已叫場，與.*長場.*比賽時間重疊/);
  });
});

describe('publication trial counterfactual', () => {
  function input(courts: number, end: number) {
    const schedule = fixtureSchedule({ courtCount: courts, dayStartMinute: 540, dayEndMinute: end });
    return { schedule, teams: teamsOf(3, 1).map((team) => ({ ...team, divisionId: firstDivision.id })),
      stages: [{ ...long, config: { ...long.config, time: { mode: 'timed' as const, minutes: 30, bufferMinutes: 10 } } }] };
  }

  it('restores three shared-team rounds across two courts to the pre-S1a start times', () => {
    const tight = input(2, 630);
    expect(buildGenerateReadiness(tight).fullResult.ok).toBe(false);
    const counterfactual = retryPublicationReadiness(tight)?.fullResult;
    expect(counterfactual?.ok).toBe(true);
    if (!counterfactual?.ok) throw new Error('expected publication retry to place every match');
    expect(counterfactual.stages[0].rows.map(({ scheduled_at }) => scheduled_at)).toEqual([
      eventTimestamp(FIXTURE_EVENT_DATE, 540), eventTimestamp(FIXTURE_EVENT_DATE, 570), eventTimestamp(FIXTURE_EVENT_DATE, 600),
    ]);
    const standard = buildGenerateReadiness(input(2, 650)).fullResult;
    if (!standard.ok) throw new Error(standard.error);
    expect(standard.stages[0].rows.map(({ scheduled_at }) => scheduled_at)).toEqual([
      eventTimestamp(FIXTURE_EVENT_DATE, 540), eventTimestamp(FIXTURE_EVENT_DATE, 580), eventTimestamp(FIXTURE_EVENT_DATE, 620),
    ]);
  });

  it.each([[1, 630], [2, 629]])('retains hard capacity constraints with %s courts, closing at %s', (courts, end) => {
    expect(buildGenerateReadiness(input(courts, end)).fullResult.ok).toBe(false);
    expect(retryPublicationReadiness(input(courts, end))).toBeNull();
  });
});
