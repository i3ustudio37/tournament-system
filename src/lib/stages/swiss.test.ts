import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { StageConfig, Team } from '@/lib/engine';
import { BYE_TEAM_ID, generateSwissNextRound, generateSwissRound1 } from '@/lib/engine';

import { FIXTURE_EVENT_DATE, fixtureSchedule } from '@/lib/divisions/fixtures';
import { SwissNextRoundNotice } from '@/app/(app)/t/[id]/stages/SwissNextRoundNotice';

import { eventMinute } from './schedule';
import {
  isSwissReservation,
  latestNonReservedSwissRound,
  outstandingSwissMatches,
  planSwissNextRound,
  swissNextRoundPrompts,
  swissRoundOf,
  swissStageField,
} from './swiss';
import type { ScoredMatchRecord } from './results';
import type { StageRecord } from './types';

const STAGE_ID = 'stage-1';
// 時間原點是第一個比賽日的午夜，而 `planSwissNextRound` 現在自己從
// `resources.days[0]` 讀它——所以測試裡的日期必須就是素材那一天，不能各說各話。
const EVENT_DATE = FIXTURE_EVENT_DATE;

/** `HH:MM` on the first event day, in the tournament's own zone. */
function at(clock: string): string {
  return `${EVENT_DATE}T${clock}:00+08:00`;
}

const SCHEDULE = fixtureSchedule({
  courtCount: 2,
  dayStartMinute: 9 * 60,
  breaks: [{ startMinute: 12 * 60, durationMinutes: 60, label: '午休' }],
});

function teams(count: number): Team[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `t${index + 1}`,
    name: `隊伍 ${index + 1}`,
    org: null,
    seed: index + 1,
  }));
}

function stage(roundCount = 3): StageRecord {
  const config: StageConfig = {
    format: 'swiss',
    pointsToWin: 13,
    time: { mode: 'timed', minutes: 45, bufferMinutes: 10 },
    roundCount,
    advanceCount: null,
  };

  return {
    id: STAGE_ID,
    stageOrder: 1,
    name: '瑞士制預賽',
    format: 'swiss',
    config,
    divisionId: 'div-1',
    status: 'active',
  };
}

/** Round 1 as generation persists it, optionally already scored. */
function roundOne(field: Team[], record: StageRecord, scored: boolean): ScoredMatchRecord[] {
  const bracket = generateSwissRound1([...field], record.config);
  let court = 0;

  return bracket.matches.map((match, index) => {
    const a = match.a.kind === 'team' ? match.a.teamId : null;
    const b = match.b.kind === 'team' ? match.b.teamId : null;
    const walkover = match.a.kind === 'bye' || match.b.kind === 'bye';

    if (!walkover) court += 1;

    return {
      id: `r1-${index + 1}`,
      stageId: STAGE_ID,
      matchKey: match.key,
      roundNo: match.round,
      groupNo: null,
      teamAId: a,
      teamBId: b,
      // Side A always wins, so the standings after round 1 are deterministic.
      scoreA: scored && !walkover ? 13 : null,
      scoreB: scored && !walkover ? 7 : null,
      endScores: null,
      matchNo: walkover ? null : index + 1,
      courtNo: walkover ? null : ((court - 1) % SCHEDULE.courts.length) + 1,
      scheduledAt: walkover ? null : at('09:00'),
      exactTime: true,
      conditional: false,
      status: scored && !walkover ? 'done' : 'pending',
    } satisfies ScoredMatchRecord;
  });
}

function reservedRound(record: StageRecord, round: number, teamCount: number): ScoredMatchRecord[] {
  return Array.from({ length: Math.floor(teamCount / 2) }, (_unused, index) => ({
    id: `reserved-r${round}-${index + 1}`,
    stageId: record.id,
    matchKey: `swiss:r${round}:m${index + 1}`,
    roundNo: round,
    groupNo: null,
    teamAId: null,
    teamBId: null,
    scoreA: null,
    scoreB: null,
    endScores: null,
    matchNo: 20 + (round - 2) * 10 + index,
    courtNo: (index % 2) + 1,
    scheduledAt: at(index < 2 ? '10:00' : '10:55'),
    exactTime: true,
    conditional: false,
    status: 'pending',
  }));
}

function plan(matches: ScoredMatchRecord[], field: Team[], record = stage(), withdrawn: readonly string[] = []) {
  return planSwissNextRound({
    tournamentId: 'tour-1',
    stage: record,
    stages: [record],
    matches,
    teams: field,
    division: SCHEDULE.divisions[0],
    resources: SCHEDULE,
    withdrawnTeamIds: new Set(withdrawn),
  });
}

describe('W5 Swiss pairing eligibility', () => {
  it.each([[8, ['t1'], 3, 1], [7, ['t1'], 3, 0], [8, ['t1', 't2', 't3'], 2, 1]] as const)(
    'fills the original reservations for %i teams after withdrawals %j',
    (count, withdrawn, games, byes) => {
      const field = teams(count);
      const record = stage();
      const reservations = reservedRound(record, 2, count);
      const matches = [...roundOne(field, record, true), ...reservations, ...reservedRound(record, 3, count)];
      const result = plan(matches, field, record, withdrawn);
      if (!result.ok) throw new Error(result.error);

      expect(result.value.round).toBe(2);
      expect(result.value.rows).toHaveLength(games + byes);
      const excluded = new Set<string>(withdrawn);
      expect(result.value.rows.flatMap((row) => [row.team_a_id, row.team_b_id]).filter(Boolean).sort())
        .toEqual(field.map(({ id }) => id).filter((id) => !excluded.has(id)).sort());
      expect(result.value.rows.slice(0, games)).toEqual(reservations.slice(0, games).map((reserved) => expect.objectContaining({
        match_key: reserved.matchKey, match_no: reserved.matchNo,
        court_no: reserved.courtNo, scheduled_at: reserved.scheduledAt,
      })));
      if (byes) {
        expect(result.value.rows[games]).toMatchObject({
          match_key: `swiss:r2:m${games + 1}`, match_no: null, court_no: null, scheduled_at: null,
        });
      }

      const reinstated = plan(matches, field, record);
      expect(reinstated.ok && reinstated.value.rows.some((row) => row.team_a_id === 't1' || row.team_b_id === 't1')).toBe(true);
    },
  );

  it('retains the full reservation count check when the original eighth team withdrew', () => {
    const field = teams(8);
    const record = stage();
    const matches = [...roundOne(field, record, true), ...reservedRound(record, 2, 8).slice(0, 3)];
    expect(plan([...roundOne(field, record, true), ...reservedRound(record, 2, 8)], field.slice(0, 7), record)).toEqual({
      ok: false, error: '「瑞士制預賽」第 2 輪的預留場次不完整，請重新產生賽程。',
    });
    expect(plan(matches, field, record, ['t8'])).toEqual({
      ok: false, error: '「瑞士制預賽」第 2 輪的預留場次不完整，請重新產生賽程。',
    });
  });

  it('uses the original opening roster for a stage without entries', () => {
    const field = teams(6);
    const record = stage();
    const round1 = roundOne(field.slice(0, 5), record, true);
    const later = { ...round1[0], roundNo: 2, matchKey: 'swiss:r2:m1', teamAId: 't6' };
    expect(swissStageField(record.id, [], [...round1, later], field)).toEqual(field.slice(0, 5));

    const entries = [{ stageId: record.id, teamId: 't6', seedInStage: 1 }];
    expect(swissStageField(record.id, entries, [...round1, later], field))
      .toEqual([{ ...field[5], seed: 1 }]);
  });

  it('keeps wins against withdrawn teams and replays the draw from raw snapshot inputs', () => {
    const field = teams(7);
    const record = stage();
    record.config.tiebreakRule = 'swiss-v2:ow.oow.pd;self=virtual;opp=full';
    const templates = roundOne(field, record, true);
    const history = [
      { ...templates[0], teamAId: 't1', teamBId: 't6' },
      { ...templates[1], teamAId: 't2', teamBId: 't7' },
      { ...templates[2], teamAId: 't3', teamBId: 't4' },
      { ...templates[3], teamAId: 't5', teamBId: null },
    ];
    const result = plan([...history, ...reservedRound(record, 2, 7)], field, record, ['t6', 't7']);
    if (!result.ok) throw new Error(result.error);
    // t1 and t2 each keep their win. t4 lost its game, and t5 has already had a bye.
    expect(result.value.rows.at(-1)).toMatchObject({ team_a_id: 't4', team_b_id: null });
    const snapshot = {
      tiebreak_rule: record.config.tiebreakRule,
      pairing_inputs: history.map((match) => ({
        id: match.id, round_no: match.roundNo, match_key: match.matchKey,
        team_a_id: match.teamAId, team_b_id: match.teamBId,
        score_a: match.scoreA, score_b: match.scoreB, status: match.status,
      })),
    };
    const scoreInputs = snapshot.pairing_inputs.map((row) => ({
      key: row.match_key,
      teamAId: row.team_a_id!, teamBId: row.team_b_id ?? BYE_TEAM_ID,
      scoreA: row.score_a ?? 0, scoreB: row.score_b ?? 0,
    }));
    expect(generateSwissNextRound(field, { ...record.config, tiebreakRule: snapshot.tiebreak_rule }, scoreInputs, new Set(['t6', 't7']))
      .map((match) => ({
        match_key: match.key,
        team_a_id: match.a.kind === 'team' ? match.a.teamId : null,
        team_b_id: match.b.kind === 'team' ? match.b.teamId : null,
      }))).toEqual(result.value.rows.map(({ match_key, team_a_id, team_b_id }) => ({ match_key, team_a_id, team_b_id })));
  });

  it('reports fewer than two eligible teams', () => {
    const field = teams(4);
    const record = stage();
    const matches = [...roundOne(field, record, true), ...reservedRound(record, 2, 4)];
    expect(plan(matches, field, record, ['t1', 't2', 't3'])).toEqual({
      ok: false, error: '「瑞士制預賽」扣除退賽後不足 2 隊，無法配對下一輪。',
    });
  });

  it('refuses a rematch when the only remaining teams already played each other', () => {
    const field = teams(4);
    const record = stage();
    const first = roundOne(field, record, true);
    const withdrawn = field.filter(({ id }) => id !== first[0].teamAId && id !== first[0].teamBId).map(({ id }) => id);
    const result = plan([...first, ...reservedRound(record, 2, 4)], field, record, withdrawn);
    expect(result).toEqual({
      ok: false, error: '「瑞士制預賽」配不出第 2 輪：剩下還沒對戰過的組合，排不出每一隊都有對手的一輪。',
    });
  });
});

it('A4: shows the approved message for a five-team event already stranded after round three', () => {
  const field = teams(5);
  const record = stage(5);
  record.config.tiebreakRule = 'swiss-v2:ow.oow.pd;self=virtual;opp=full';
  const templates = roundOne(field, record, true);
  const history = [
    [['t1', 't3'], ['t2', 't4'], ['t5', null]],
    [['t5', 't3'], ['t4', 't1'], ['t2', null]],
    [['t5', 't4'], ['t2', 't3'], ['t1', null]],
  ].flatMap((pairs, roundIndex) => pairs.map(([teamAId, teamBId], index) => ({
    ...templates[index], id: `r${roundIndex + 1}-${index + 1}`, roundNo: roundIndex + 1,
    matchKey: `swiss:r${roundIndex + 1}:m${index + 1}`, teamAId, teamBId,
  })));
  expect(plan([...history, ...reservedRound(record, 4, 5)], field, record)).toEqual({
    ok: false, error: '「瑞士制預賽」配不出第 4 輪：剩下還沒對戰過的組合，排不出每一隊都有對手的一輪。',
  });
});

it('W1 pairs the next round by 11-point V2 bye scoring', () => {
  const entrants = teams(5);
  const record = stage();
  const rows = roundOne(entrants, record, true);
  const results: ScoredMatchRecord[] = [
    { ...rows[0], teamAId: 't1', teamBId: 't5', scoreA: 8, scoreB: 11 },
    { ...rows[1], teamAId: 't3', teamBId: 't4', scoreA: 9, scoreB: 11 },
    { ...rows[2], teamAId: 't2', teamBId: null },
  ];
  const pairs = (version: 1 | 2) => {
    const result = plan(results, entrants, {
      ...record,
      config: {
        ...record.config, pointsToWin: 11, tiebreakRule: `swiss-v${version}:pf;self=virtual;opp=full`,
      },
    });
    expect(result.ok).toBe(true);
    return result.ok && result.value.rows.filter(row => row.team_b_id !== null)
      .map(row => [row.team_a_id, row.team_b_id].sort().join('/')).sort();
  };
  expect(pairs(1)).toEqual(['t2/t3', 't4/t5']);
  expect(pairs(2)).toEqual(['t2/t4', 't3/t5']);
});

describe('swissRoundOf', () => {
  it('reads the round out of a Swiss key and nothing else', () => {
    expect(swissRoundOf('swiss:r3:m2')).toBe(3);
    expect(swissRoundOf('rr:g1:r3:m2')).toBeNull();
    expect(swissRoundOf('de:wb:r3:m2')).toBeNull();
  });
});

describe('swissNextRoundPrompts (issue 103 X3)', () => {
  const field = teams(5);

  it('prompts once the latest round is over and rounds remain, byes included', () => {
    expect(swissNextRoundPrompts([stage()], roundOne(field, stage(), true))).toEqual([
      { divisionId: 'div-1', stageId: STAGE_ID, stageName: '瑞士制預賽', finishedRound: 1, nextRound: 2 },
    ]);
  });

  it('counts reserved slots as the next round, not as a played one', () => {
    const matches = [...roundOne(field, stage(), true), ...reservedRound(stage(), 2, 5)];
    expect(swissNextRoundPrompts([stage()], matches)).toMatchObject([{ finishedRound: 1, nextRound: 2 }]);
  });

  it('stays quiet while a match is outstanding, after the last round, or for other formats', () => {
    expect(swissNextRoundPrompts([stage()], roundOne(field, stage(), false))).toEqual([]);
    expect(swissNextRoundPrompts([stage(1)], roundOne(field, stage(1), true))).toEqual([]);
    expect(swissNextRoundPrompts([{ ...stage(), format: 'round_robin' }], roundOne(field, stage(), true))).toEqual([]);
    expect(swissNextRoundPrompts([stage()], [])).toEqual([]);
  });

  it('links the prompt to that stage on the stages page instead of drawing there', () => {
    const html = renderToStaticMarkup(createElement(SwissNextRoundNotice, {
      tournamentId: 'tour-1', prompts: swissNextRoundPrompts([stage()], roundOne(field, stage(), true)),
    }));
    expect(html).toContain('瑞士制預賽：第 1 輪已全部結束');
    expect(html).toContain('href="/t/tour-1/d/div-1/stages?stage=stage-1#stage-plan-detail"');
    expect(html).toContain('抽第 2 輪');
    expect(html).not.toContain('<form');
  });
});

describe('planSwissNextRound', () => {
  it('matches the database reservation predicate, including empty per-end scores', () => {
    const reservation = reservedRound(stage(2), 2, 4)[0];

    expect(isSwissReservation(reservation)).toBe(true);
    expect(isSwissReservation({ ...reservation, endScores: [{ a: 13, b: 7 }] })).toBe(false);
    expect(isSwissReservation({ ...reservation, matchKey: 'swiss:r1:m1', roundNo: 1 })).toBe(false);
  });

  it('does not count reserved rows as already paired rounds', () => {
    const record = stage(3);
    const field = teams(4);
    const firstRound = roundOne(field, record, true);
    const reservations = reservedRound(record, 2, field.length);

    expect(latestNonReservedSwissRound([...firstRound, ...reservations])).toBe(1);
    expect(latestNonReservedSwissRound([
      ...firstRound,
      ...reservations.map((match) => ({ ...match, teamAId: 't1', teamBId: 't2' })),
    ])).toBe(2);
  });

  it('refuses while any match of the current round is unscored', () => {
    const field = teams(8);
    const matches = roundOne(field, stage(), true).map((match, index) =>
      index === 1 ? { ...match, scoreA: null, scoreB: null, status: 'pending' as const } : match,
    );

    expect(outstandingSwissMatches(matches)).toHaveLength(1);

    const result = plan(matches, field);

    expect(result.ok).toBe(false);

    if (result.ok) return;

    // Named, not just counted: a director has to know which piste to chase.
    expect(result.error).toContain('第 1 輪 第 2 場');
  });

  it('does not wait for a bye', () => {
    const field = teams(7);
    const matches = roundOne(field, stage(), true);

    expect(matches.some((match) => match.courtNo === null)).toBe(true);
    expect(outstandingSwissMatches(matches)).toHaveLength(0);
    expect(plan(matches, field).ok).toBe(true);
  });

  it('pairs the next round from every result so far', () => {
    const field = teams(8);
    const matches = roundOne(field, stage(), true);
    const result = plan(matches, field);

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.value.round).toBe(2);
    expect(result.value.remaining).toBe(1);
    expect(result.value.rows.map((row) => row.match_key)).toEqual([
      'swiss:r2:m1',
      'swiss:r2:m2',
      'swiss:r2:m3',
      'swiss:r2:m4',
    ]);

    // No repeat of a round-1 pairing.
    const met = new Set(
      matches.map((match) => [match.teamAId, match.teamBId].sort().join('|')),
    );

    for (const row of result.value.rows) {
      expect(met.has([row.team_a_id, row.team_b_id].sort().join('|'))).toBe(false);
    }
  });

  it('fills the earliest reserved even-team round without changing slot number, court, or time', () => {
    const field = teams(4);
    const record = stage(2);
    const firstRound = roundOne(field, record, true).map((row) => ({
      ...row, scheduledAt: row.courtNo === 1 ? at('09:10') : row.scheduledAt,
    }));
    const reservations = reservedRound(record, 2, field.length);
    const inputMatches = [...firstRound, ...reservations];

    expect(reservations.every(isSwissReservation)).toBe(true);
    expect(outstandingSwissMatches(inputMatches)).toHaveLength(0);

    const result = plan(inputMatches, field, record);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.round).toBe(2);
    expect(result.value.rows).toHaveLength(2);
    for (const row of result.value.rows) {
      const reserved = reservations.find((match) => match.matchKey === row.match_key);
      expect(reserved).toBeDefined();
      expect(row).toMatchObject({
        match_no: reserved?.matchNo,
        court_no: reserved?.courtNo,
        scheduled_at: reserved?.scheduledAt,
        exact_time: reserved?.exactTime,
      });
    }
  });

  it('fills eight courts with all seven winners’ matches and the first losers’ match', () => {
    const field = teams(28);
    const record = stage(2);
    const firstRound = roundOne(field, record, true);
    const winners = new Set(firstRound.map(({ teamAId }) => teamAId));
    // This is the published scheduler's lexicographic key order for 14 slots.
    const slotOrder = [1, 10, 11, 12, 13, 14, 2, 3, 4, 5, 6, 7, 8, 9];
    const reservations = reservedRound(record, 2, field.length).map((slot, index) => {
      const placed = slotOrder.indexOf(index + 1);
      return {
        ...slot, matchNo: 15 + placed, courtNo: placed % 8 + 1,
        scheduledAt: at(placed < 8 ? '10:50' : '11:45'), exactTime: placed !== 5,
      };
    });
    const result = plan([...firstRound, ...reservations], field, record);
    if (!result.ok) throw new Error(result.error);

    const assignments = slotOrder.map((number) => {
      const slot = reservations[number - 1];
      const row = result.value.rows.find(({ match_key }) => match_key === slot.matchKey);
      expect(row).toMatchObject({
        match_no: slot.matchNo, court_no: slot.courtNo,
        scheduled_at: slot.scheduledAt, exact_time: slot.exactTime,
      });
      return row!;
    });
    expect(assignments.map(({ team_a_id, team_b_id }) =>
      Number(winners.has(team_a_id ?? null)) + Number(winners.has(team_b_id ?? null)),
    )).toEqual([2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0, 0]);

    const pairs = generateSwissNextRound(field, record.config, firstRound.map((match) => ({
      key: match.matchKey, teamAId: match.teamAId!, teamBId: match.teamBId!, scoreA: 13, scoreB: 7,
    })));
    expect(assignments.map(({ team_a_id, team_b_id }) => [team_a_id, team_b_id]))
      .toEqual(pairs.map(({ a, b }) => [a, b].map((side) => side.kind === 'team' ? side.teamId : null)));
  });

  it('puts the round-three pair with fewer losses first when wins are level', () => {
    const field = teams(12);
    const record = stage(3);
    const firstRound = roundOne(field, record, true).map((match) => ({
      ...match, scoreB: ['t7', 't8'].includes(match.teamBId!) ? 0 : 12,
    }));
    const outcomes = [
      ['t1', 't7', 13], ['t2', 't8', 13], ['t3', 't4', 12],
      ['t5', 't6', 12], ['t9', 't10', 12], ['t11', 't12', 12],
    ] as const;
    // Equal historical scores count as neither a win nor a loss on the diagram.
    const secondRound = reservedRound(record, 2, field.length).map((match, index) => {
      const [teamAId, teamBId, scoreB] = outcomes[index];
      return { ...match, teamAId, teamBId, scoreA: 13, scoreB, status: 'done' as const };
    });
    const reservations = reservedRound(record, 3, field.length).map((slot, index) => ({
      ...slot, scheduledAt: at('13:00'), courtNo: index + 1,
    }));
    const result = plan([...firstRound, ...secondRound, ...reservations], field, record);
    if (!result.ok) throw new Error(result.error);

    expect(result.value.round).toBe(3);
    expect(result.value.rows.slice(-2).map(({ court_no, team_a_id, team_b_id }) =>
      [court_no, [team_a_id, team_b_id].sort()],
    )).toEqual([[5, ['t7', 't8']], [6, ['t10', 't12']]]);
  });

  it('uses the current time and court of hand-adjusted slots for a cross-record pairing', () => {
    const field = teams(6);
    const record = stage(2);
    const firstRound = roundOne(field, record, true);
    const winners = new Set(firstRound.map(({ teamAId }) => teamAId));
    const slots = reservedRound(record, 2, field.length);
    slots[1] = { ...slots[1], scheduledAt: at('11:00') };
    slots[2] = { ...slots[2], scheduledAt: `${EVENT_DATE}T02:00:00Z`, courtNo: 3, exactTime: false };
    const result = plan([...firstRound, ...slots], field, record);
    if (!result.ok) throw new Error(result.error);

    expect(result.value.rows.map(({ team_a_id, team_b_id }) =>
      Number(winners.has(team_a_id ?? null)) + Number(winners.has(team_b_id ?? null)),
    )).toEqual([2, 0, 1]);
    const adjusted = slots[2];
    expect(result.value.rows.find(({ match_key }) => match_key === adjusted.matchKey)).toMatchObject({
      match_no: adjusted.matchNo, court_no: 3, scheduled_at: adjusted.scheduledAt, exact_time: false,
    });
  });

  it('gives both teams their previous round’s buffer on unused courts without reservations', () => {
    const field = teams(4);
    const record = stage(2);
    const resources = fixtureSchedule({ courtCount: 4, dayStartMinute: 540 });
    const result = planSwissNextRound({
      tournamentId: 'tour-1', stage: record, stages: [record], matches: roundOne(field, record, true),
      teams: field, division: resources.divisions[0], resources,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.value.rows.map(({ scheduled_at }) => eventMinute(scheduled_at!, EVENT_DATE))).toEqual([595, 595]);
  });

  it.each([false, true])('writes the actual second-day timestamp when filling reservations is %s', (reserved) => {
    const field = teams(4);
    const record = stage(2);
    const secondDate = '2026-08-23';
    const resources = fixtureSchedule({
      courtCount: 2,
      extraDays: [{ date: secondDate, dayOrder: 2, startMinute: 540, endMinute: 1080, breaks: [] }],
    });
    const division = { ...resources.divisions[0], dayIndexes: [1] };
    const slots = reserved ? reservedRound(record, 2, field.length).map((match, index) => ({
      ...match, scheduledAt: `${secondDate}T10:00:0${index}+08:00`,
    })) : [];
    const result = planSwissNextRound({
      tournamentId: 'tour-1', stage: record, stages: [record],
      matches: [...roundOne(field, record, true), ...slots], teams: field, division, resources,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.value.rows.map((row) => row.scheduled_at)).toEqual(reserved
      ? slots.map((slot) => slot.scheduledAt)
      : [`${secondDate}T09:00:00+08:00`, `${secondDate}T09:00:00+08:00`]);
  });

  it('adds an unnumbered bye beside odd-team reserved matches', () => {
    const field = teams(5);
    const record = stage(2);
    const firstRound = roundOne(field, record, true);
    const reservations = reservedRound(record, 2, field.length);
    const result = plan([...firstRound, ...reservations], field, record);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.rows).toHaveLength(3);
    const bye = result.value.rows.find((row) => row.court_no === null);
    expect(bye).toMatchObject({ match_key: 'swiss:r2:m3', match_no: null, court_no: null, scheduled_at: null });
    expect(result.value.rows.filter((row) => row.match_no !== null)).toHaveLength(2);
  });

  it('starts after the stage, on the tournament court count, clear of breaks', () => {
    const field = teams(8);
    const matches = roundOne(field, stage(), true).map((match) => ({
      ...match,
      // Round 1 ran 11:00 – 11:45, so round 2 cannot start before 11:55 — and
      // 12:00 – 13:00 is lunch, so it cannot start before 13:00 either.
      scheduledAt: at('11:00'),
    }));

    const result = plan(matches, field);

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    const minutes = result.value.rows.map((row) =>
      eventMinute(row.scheduled_at as string, EVENT_DATE),
    );

    expect(Math.min(...minutes)).toBe(13 * 60);
    expect(new Set(result.value.rows.map((row) => row.court_no))).toEqual(new Set([1, 2]));
  });

  it('waits for both shared courts occupied by another division', () => {
    const field = teams(8);
    const targetMatches = roundOne(field, stage(), true);
    const resources = fixtureSchedule({ courtCount: 2 });
    const otherStage: StageRecord = {
      ...stage(),
      id: 'stage-other',
      divisionId: 'div-2',
      name: '另一組別',
      format: 'round_robin',
      config: {
        format: 'round_robin',
        pointsToWin: 13,
        groupCount: 1,
        advanceCount: null,
        time: { mode: 'timed', minutes: 80, bufferMinutes: 20 },
      },
    };
    const otherMatches: ScoredMatchRecord[] = [1, 2].map((courtNo) => ({
      id: `other-${courtNo}`,
      stageId: otherStage.id,
      matchKey: `rr:g1:r1:m${courtNo}`,
      roundNo: 1,
      groupNo: 1,
      teamAId: `other-a-${courtNo}`,
      teamBId: `other-b-${courtNo}`,
      scoreA: 13,
      scoreB: 7,
      endScores: null,
      matchNo: courtNo + 4,
      courtNo,
      // Target round 1 occupies 45 + 10 = 55 minutes, so round 2 would
      // otherwise start at 09:55. These matches start then and occupy
      // 80 + 20 = 100 minutes, making both courts free at 11:35.
      scheduledAt: at('09:55'),
      exactTime: true,
      conditional: false,
      status: 'done',
    }));

    const result = planSwissNextRound({
      tournamentId: 'tour-1',
      stage: stage(),
      stages: [stage(), otherStage],
      matches: [...targetMatches, ...otherMatches],
      teams: field,
      division: resources.divisions[0],
      resources,
    });

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    const starts = result.value.rows.map((row) =>
      eventMinute(row.scheduled_at as string, EVENT_DATE),
    );

    expect(Math.min(...starts)).toBe(11 * 60 + 35);
    expect(
      result.value.rows.every((row) => {
        const start = eventMinute(row.scheduled_at as string, EVENT_DATE);
        return start >= 11 * 60 + 35;
      }),
    ).toBe(true);
  });

  it('refuses once every configured round has been drawn', () => {
    const field = teams(8);
    const matches = roundOne(field, stage(1), true);
    const result = plan(matches, field, stage(1));

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(result.error).toContain('已經全部配對完成');
  });

  it('refuses when no repeat-free pairing is left', () => {
    // Two teams can only ever play each other once.
    const field = teams(2);
    const matches = roundOne(field, stage(3), true);
    const result = plan(matches, field, stage(3));

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(result.error).toBe('「瑞士制預賽」配不出第 2 輪：剩下還沒對戰過的組合，排不出每一隊都有對手的一輪。');
  });

  it('refuses a stage that is not Swiss', () => {
    const field = teams(8);
    const record: StageRecord = { ...stage(), format: 'round_robin' };

    expect(plan(roundOne(field, stage(), true), field, record).ok).toBe(false);
  });
});

describe('planSwissNextRound — #67 pairs by the stage ranking', () => {
  function played(key: string, a: string, scoreA: number, scoreB: number, b: string): ScoredMatchRecord {
    const round = Number(/^swiss:r(\d+):m(\d+)$/.exec(key)?.[1]);
    const no = Number(/^swiss:r(\d+):m(\d+)$/.exec(key)?.[2]);
    return {
      id: key,
      stageId: STAGE_ID,
      matchKey: key,
      roundNo: round,
      groupNo: null,
      teamAId: a,
      teamBId: b,
      scoreA,
      scoreB,
      endScores: null,
      matchNo: round * 10 + no,
      courtNo: no,
      scheduledAt: at(round === 1 ? '09:00' : '10:00'),
      exactTime: true,
      conditional: false,
      status: 'done',
    };
  }

  // The engine test's case: opponent wins order t1, t4, t3, t2, t5, t6; the
  // difference order t1, t3, t5, t2, t4, t6.
  const field = teams(6);
  const history = [
    played('swiss:r1:m1', 't1', 13, 3, 't4'),
    played('swiss:r1:m2', 't2', 13, 9, 't5'),
    played('swiss:r1:m3', 't3', 13, 3, 't6'),
    played('swiss:r2:m1', 't1', 13, 4, 't3'),
    played('swiss:r2:m2', 't2', 6, 13, 't4'),
    played('swiss:r2:m3', 't5', 13, 11, 't6'),
  ];
  const pairs = (rule?: string) => {
    // This checks the ranking order in isolation in the final round.
    // The diff-v1 first choice leaves two triangles for a fourth round.
    const record = stage(3);
    if (rule !== undefined) record.config = { ...record.config, tiebreakRule: rule as never };
    const result = plan(history, field, record);
    if (!result.ok) throw new Error(result.error);
    return result.value.rows
      .map((row) => [row.team_a_id, row.team_b_id].sort().join('-'))
      .sort();
  };

  it('opponent wins', () => {
    expect(pairs('swiss-v1:ow.pd.pf.h2h;self=zero;opp=full')).toEqual(['t1-t2', 't3-t5', 't4-t6']);
  });

  it('includes the withdrawn opponent’s wins in Buchholz before choosing the first pairing', () => {
    const record = stage(4);
    record.config.tiebreakRule = 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full';
    const result = plan([...history, ...reservedRound(record, 3, 6)], field, record, ['t1']);
    if (!result.ok) throw new Error(result.error);
    // t4 has 3 opponent wins including t1’s 2. t3 and t2 each have 2 opponent wins.
    expect(result.value.rows.map((row) => [row.team_a_id, row.team_b_id]))
      .toEqual([['t4', 't5'], ['t3', 't2'], ['t6', null]]);
  });

  it('no key and diff-v1 pair as before', () => {
    expect(pairs()).toEqual(['t1-t5', 't2-t3', 't4-t6']);
    expect(pairs('diff-v1')).toEqual(['t1-t5', 't2-t3', 't4-t6']);
  });
});
