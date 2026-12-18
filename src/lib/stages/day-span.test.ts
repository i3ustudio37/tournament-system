import { describe, expect, it } from 'vitest';

import type { MatchRecord, StageRecord } from './types';

import { divisionDaySpans } from './day-span';

const DIVISION_A = 'division-a';
const DIVISION_B = 'division-b';

const DAY_ONE = '2026-09-05';
const DAY_TWO = '2026-09-06';

/**
 * A match row reduced to what a span depends on.
 *
 * Everything else on `MatchRecord` — scores, teams, court, status — is
 * deliberately irrelevant here: a fixture at 09:00 bounds the day whether or
 * not anyone has played it yet, which is the point of showing the span before
 * the tournament starts.
 */
function match(
  stageId: string,
  scheduledAt: string | null,
  exactTime: boolean,
): MatchRecord {
  return {
    id: `match-${stageId}-${scheduledAt ?? 'walkover'}-${String(exactTime)}`,
    stageId,
    matchKey: 'r1m1',
    roundNo: 1,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    matchNo: null,
    courtNo: 1,
    scheduledAt,
    exactTime,
    conditional: false,
    status: 'pending',
  };
}

function stage(id: string, divisionId: string): Pick<StageRecord, 'id' | 'divisionId'> {
  return { id, divisionId };
}

describe('divisionDaySpans', () => {
  it('bounds a day by its earliest and latest match', () => {
    const spans = divisionDaySpans({
      stages: [stage('stage-1', DIVISION_A)],
      matches: [
        match('stage-1', `${DAY_ONE}T11:00:00+08:00`, true),
        match('stage-1', `${DAY_ONE}T09:00:00+08:00`, true),
        match('stage-1', `${DAY_ONE}T15:30:00+08:00`, true),
      ],
    });

    // Three matches at 09:00, 11:00 and 15:30. The span is the outer two, so
    // the 11:00 in the middle must not move either end.
    expect(spans.get(`${DIVISION_A}:${DAY_ONE}`)).toEqual({
      first: '09:00',
      last: '15:30',
      exact: true,
    });
  });

  it('keeps each division and each day in its own span', () => {
    const spans = divisionDaySpans({
      stages: [stage('stage-a', DIVISION_A), stage('stage-b', DIVISION_B)],
      matches: [
        match('stage-a', `${DAY_ONE}T09:00:00+08:00`, true),
        match('stage-a', `${DAY_TWO}T13:00:00+08:00`, true),
        match('stage-b', `${DAY_ONE}T08:00:00+08:00`, true),
      ],
    });

    // B starts an hour before A on day one. If the grouping key dropped the
    // division, A's day-one span would start at 08:00 — which is exactly the
    // cross-division bleed the overview exists to make visible, so it must not
    // be introduced by the grouping itself.
    expect(spans.get(`${DIVISION_A}:${DAY_ONE}`)).toEqual({
      first: '09:00',
      last: '09:00',
      exact: true,
    });
    expect(spans.get(`${DIVISION_B}:${DAY_ONE}`)).toEqual({
      first: '08:00',
      last: '08:00',
      exact: true,
    });
    expect(spans.get(`${DIVISION_A}:${DAY_TWO}`)).toEqual({
      first: '13:00',
      last: '13:00',
      exact: true,
    });
  });

  it('reads the whole span as an estimate when any match in it is one', () => {
    const spans = divisionDaySpans({
      stages: [stage('stage-1', DIVISION_A)],
      matches: [
        match('stage-1', `${DAY_ONE}T09:00:00+08:00`, true),
        match('stage-1', `${DAY_ONE}T14:00:00+08:00`, false),
      ],
    });

    // The 09:00 is a court call and the 14:00 is a guess. Reporting the span
    // as exact would round the guess up to a promise: the day is only
    // guaranteed to *start* at 09:00, and when it ends is unknown. The same
    // rule governs a schedule row — see `buildScheduleGrid`.
    expect(spans.get(`${DIVISION_A}:${DAY_ONE}`)).toEqual({
      first: '09:00',
      last: '14:00',
      exact: false,
    });
  });

  it('ignores walkovers, which are never played', () => {
    const spans = divisionDaySpans({
      stages: [stage('stage-1', DIVISION_A)],
      matches: [
        match('stage-1', `${DAY_ONE}T10:00:00+08:00`, true),
        match('stage-1', null, true),
      ],
    });

    // A bye has no court and no time on purpose. Letting it through would
    // need a fabricated timestamp, and that would put a fixture on the
    // programme that no team turns up for.
    expect(spans.get(`${DIVISION_A}:${DAY_ONE}`)).toEqual({
      first: '10:00',
      last: '10:00',
      exact: true,
    });
  });

  it('has no entry for a day a division does not play', () => {
    const spans = divisionDaySpans({
      stages: [stage('stage-1', DIVISION_A)],
      matches: [match('stage-1', `${DAY_ONE}T10:00:00+08:00`, true)],
    });

    // Absent rather than a zero span: the caller has to be able to tell
    // "nothing scheduled" from "one match at midnight", and a `00:00–00:00`
    // cannot.
    expect(spans.has(`${DIVISION_A}:${DAY_TWO}`)).toBe(false);
  });

  it('drops a match whose stage belongs to no known division', () => {
    const spans = divisionDaySpans({
      stages: [stage('stage-1', DIVISION_A)],
      matches: [
        match('stage-1', `${DAY_ONE}T10:00:00+08:00`, true),
        match('stage-orphan', `${DAY_ONE}T07:00:00+08:00`, true),
      ],
    });

    // An unresolvable stage cannot be attributed to a division, and guessing
    // would pull a 07:00 into a division that never plays then.
    expect(spans.get(`${DIVISION_A}:${DAY_ONE}`)).toEqual({
      first: '10:00',
      last: '10:00',
      exact: true,
    });
    expect(spans.size).toBe(1);
  });

  it('splits a match past midnight onto the calendar day it lands on', () => {
    const spans = divisionDaySpans({
      stages: [stage('stage-1', DIVISION_A)],
      matches: [
        match('stage-1', `${DAY_ONE}T23:30:00+08:00`, true),
        match('stage-1', `${DAY_TWO}T00:30:00+08:00`, true),
      ],
    });

    // The engine counts minutes from the first day's midnight, so a late
    // fixture can carry into the next date. It belongs to the day it is
    // actually played on, not the day the count started.
    expect(spans.get(`${DIVISION_A}:${DAY_ONE}`)).toEqual({
      first: '23:30',
      last: '23:30',
      exact: true,
    });
    expect(spans.get(`${DIVISION_A}:${DAY_TWO}`)).toEqual({
      first: '00:30',
      last: '00:30',
      exact: true,
    });
  });
});
