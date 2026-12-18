import { seatMismatchFixture } from '@/lib/stages/advancement-seat-mismatch-fixture';
import { ADVANCEMENT_SEAT_MISMATCH_PENDING, ADVANCEMENT_SEAT_MISMATCH_STARTED } from '@/lib/stages/advancement-seat-mismatch';
import { describe, expect, it } from 'vitest';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { buildStageStandings } from '@/lib/stages/results';
import { swissNextRoundPrompts } from '@/lib/stages/swiss';
import { finalConfirmationFixture, finishFinalConfirmationFixture } from '@/lib/stages/final-confirmation-fixture';
import { confirmedRecords, rrConfirmationFixture } from '@/lib/stages/group-confirmation-fixture';
import { organizerFixture } from './ops-fixture';
import { advancementStep, buildLiveNotices, buildOpsView, buildStageList, buildStandingsView, stageFinishedPrompt, swissRounds, WITHDRAW_UNSUPPORTED, type SwissWithdrawalReads } from './ops-model';
import { w8PendingFixture } from './w8-pending.test-fixture';

function rr() { return organizerFixture(fixtureBoard()); }
describe('ops stage list', () => {
  it('orders by division and stage, moves submitted stages to the bottom, and counts only real fixtures', () => {
    const { snapshot, ops } = rr();
    const list = buildStageList(snapshot, ops);
    const first = snapshot.stages.find((stage) => stage.id === 'stage-rr')!;
    const next = snapshot.stages.filter((stage) => stage.divisionId === first.divisionId && stage.stageOrder > first.stageOrder)[0];
    expect(list.stages.find((row) => row.stageId === first.id)?.total).toBeGreaterThan(0);
    if (!next) throw new Error('fixture needs next stage');
    ops.entries.push({ stageId: next.id, teamId: 'team-1', seedInStage: 1, groupNo: null });
    const sent = buildStageList(snapshot, ops);
    expect(sent.stages.at(-1)?.stageId).toBe(first.id);
    expect(sent.stages.at(-1)?.submitted).toBe(true);
    expect(sent.stages.at(-1)?.pending).toBe(false);
  });
  it('marks finished sources pending while the final stage still lacks actual fixtures', () => {
    const { snapshot, ops } = rr();
    snapshot.matches = snapshot.matches.map((match) => ({ ...match, status: 'done', scoreA: 13, scoreB: 2 }));
    const list = buildStageList(snapshot, ops);
    expect(list.stages.find((row) => row.stageId === 'stage-rr')?.pending).toBe(true);
    expect(list.stages.filter((row) => row.nextStageId === null).every((row) => !row.pending)).toBe(true);
    expect(buildStageList(snapshot, ops, '2000-01-01').today).toEqual({ played: 0, total: 0 });
  });
  it('does not call a completed Swiss round a completed stage', () => {
    const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
    snapshot.matches = snapshot.matches.filter((match) => match.roundNo === 1);
    ops.entries = ops.entries.filter((entry) => entry.stageId === snapshot.stages[0].id);
    const prompts = swissNextRoundPrompts(snapshot.stages, snapshot.matches);
    expect(prompts.length).toBeGreaterThan(0);
    const list = buildStageList(snapshot, ops);
    for (const prompt of prompts) {
      expect(list.stages.find((row) => row.stageId === prompt.stageId)).toMatchObject({ pending: true, state: 'playing', nextRound: prompt.nextRound });
    }
  });
  it('marks a Swiss stage pending only when the latest round can be withdrawn and needs redrawing', () => {
    const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
    const [stage] = snapshot.stages;
    snapshot.stages = [stage];
    snapshot.tournament.publishedAt = ops.readAt;
    const stageMatches = snapshot.matches.filter(({ stageId }) => stageId === stage.id);
    const opening = stageMatches.filter(({ roundNo }) => roundNo === 1);
    const latest = stageMatches.filter(({ roundNo }) => roundNo === 2)
      .map((match) => ({ ...match, status: 'pending' as const, scoreA: null, scoreB: null }));
    const bye = latest.find(({ teamBId }) => teamBId === null)!;
    const reads: SwissWithdrawalReads = { withdrawnTeamIds: new Set(), withdrawalData: {
      advancementStageIds: [],
      snapshots: [{ stageId: stage.id, divisionId: stage.divisionId, round: 2, path: 'reserved',
        filledMatches: latest.filter(({ teamBId }) => teamBId !== null), deletedReservationIds: [],
        byeMatch: { matchKey: bye.matchKey, teamId: bye.teamAId! }, pairingInputs: opening }],
    } };
    function expectView(pairingChanged: boolean, source = reads) {
      const view = buildOpsView(snapshot, ops, undefined, undefined, source);
      expect(view.swissWithdrawals?.[stage.id]).toMatchObject({ pairingChanged });
      expect(view.list.stages.find(({ stageId }) => stageId === stage.id)?.pending).toBe(pairingChanged);
      return view.swissWithdrawals?.[stage.id];
    }
    snapshot.matches = [...opening, ...latest];
    expect(expectView(false)?.reason).toBeNull();

    snapshot.matches = snapshot.matches.map((match) => match.id === opening[0].id ? { ...match, scoreA: 5, scoreB: 13 } : match);
    expect(expectView(true)?.reason).toBeNull();
    expect(expectView(false, { ...reads, withdrawalData: null })?.reason).toBeTruthy();

    snapshot.matches = snapshot.matches.map((match) => match.id === latest[0].id ? { ...match, status: 'playing' } : match);
    expect(expectView(false)?.reason).toBeTruthy();
  });
});

describe('live stage notices', () => {
  it('uses authoritative next rounds, orders stages, and keeps redraw notices ahead of eligible draws', () => {
    const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
    const [first, second] = snapshot.stages;
    snapshot.matches = snapshot.matches.filter((match) => match.roundNo <= (match.stageId === first.id ? 1 : 2));
    const list = buildStageList(snapshot, ops);
    const opsView = {
      list,
      swissWithdrawals: { [second.id]: { round: 2, reason: null, pairingChanged: true } },
    };
    expect(list.stages.map(({ stageId }) => stageId)).toEqual([second.id, first.id]);
    expect(buildLiveNotices(opsView, false)).toEqual([
      expect.objectContaining({ key: `redraw:${second.id}`, stageId: second.id, tone: 'warning', view: 'draw' }),
      expect.objectContaining({ key: `draw:${first.id}:2`, stageId: first.id, tone: 'info', view: 'draw',
        text: `${list.stages[1].divisionName} ${first.name}第 2 輪可以抽排` }),
      expect.objectContaining({ key: `draw:${second.id}:3`, stageId: second.id, tone: 'info', view: 'draw' }),
    ]);
    expect(buildLiveNotices(opsView, true).map(({ tone }) => tone)).toEqual(['warning']);
    const otherDivision = { ...list.stages[0], divisionId: 'other', divisionName: 'U13', divisionOrder: 0 };
    const separate = { ...opsView, list: { ...list, stages: [list.stages[1], otherDivision] } };
    expect(buildLiveNotices(separate, false).slice(1).map(({ text }) => text)).toEqual([
      'U13第 3 輪可以抽排', `${list.stages[1].divisionName}第 2 輪可以抽排`,
    ]);
  });

  it('leaves eligibility to the Swiss model for a reopened match, a reservation, an undrawn stage, and the last round', () => {
    const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
    snapshot.stages = [snapshot.stages[0]];
    const all = snapshot.matches.filter((match) => match.stageId === snapshot.stages[0].id);
    const opening = all.filter(({ roundNo }) => roundNo === 1);
    const reserved = { ...all.find(({ roundNo }) => roundNo === 2)!, teamAId: null, teamBId: null,
      status: 'pending' as const, scoreA: null, scoreB: null };
    const draws = () => buildLiveNotices({ list: buildStageList(snapshot, ops) }, false).filter(({ view }) => view === 'draw');
    snapshot.matches = [...opening, reserved];
    expect(draws()).toHaveLength(1);
    snapshot.matches = [{ ...opening[0], status: 'playing', scoreA: null, scoreB: null }, ...opening.slice(1), reserved];
    expect(draws()).toHaveLength(0);
    snapshot.matches = [reserved];
    expect(draws()).toHaveLength(0);
    snapshot.matches = all;
    expect(draws()).toHaveLength(0);
    const fakeNextRound = { ...buildStageList(snapshot, ops).stages[0], format: 'round_robin' as const, nextRound: 2 };
    expect(buildLiveNotices({ list: { stages: [fakeNextRound], today: { played: 0, total: 0 } } }, false).every(({ view }) => view === 'rank')).toBe(true);
  });

  function finalState(b: ReturnType<typeof fixtureBoard>) {
    const { snapshot, ops } = organizerFixture(b);
    ops.groupConfirmations = b.groupConfirmations;
    const view = buildOpsView(snapshot, ops);
    return { stages: view.list.stages, notices: buildLiveNotices(view, false).filter(({ view }) => view === 'rank') };
  }

  it.each(['single_elim', 'double_elim'] as const)('tracks final confirmation and invalidation in %s', (format) => {
    const board = finalConfirmationFixture(format);
    const [stage] = board.stages;
    expect(finalState(board)).toMatchObject({ stages: [{ pending: true, awaitingFinalConfirmation: true }], notices: [{ stageId: stage.id }] });
    board.groupConfirmations = confirmedRecords(board);
    expect(finalState(board)).toMatchObject({ stages: [{ pending: false }], notices: [] });
    const final = board.matches.find(({ matchKey }) => matchKey === (format === 'single_elim' ? 'se:r2:m1' : 'de:gf:1'))!;
    [final.scoreA, final.scoreB] = [final.scoreB, final.scoreA];
    finishFinalConfirmationFixture(board);
    expect(finalState(board).notices).toHaveLength(1);
    final.status = 'pending'; final.scoreA = null; final.scoreB = null;
    expect(finalState(board).notices).toEqual([]);
  });

  it('waits for the bronze match and never announces a completed nonfinal stage', () => {
    const board = finalConfirmationFixture('single_elim');
    const bronze = board.matches.find(({ matchKey }) => matchKey === 'pl:p3-4')!;
    bronze.status = 'pending'; bronze.scoreA = null; bronze.scoreB = null;
    expect(finalState(board).notices).toEqual([]);
    finishFinalConfirmationFixture(board);
    expect(finalState(board).notices).toHaveLength(1);
    const [stage] = board.stages;
    board.stages.push({ ...stage, id: 'empty-final', stageOrder: stage.stageOrder + 1 });
    expect(finalState(board).notices).toEqual([]);
  });

  it('requires every group in the last stage and supports independent unconfirmed divisions', () => {
    const board = rrConfirmationFixture(2);
    const [stage] = board.stages;
    board.stages = [stage];
    const matches = board.matches;
    board.matches = matches.slice(0, 1);
    expect(finalState(board).notices).toEqual([]);
    board.matches = matches;
    board.groupConfirmations = confirmedRecords(board);
    expect(board.groupConfirmations).toHaveLength(2);
    expect(finalState(board).notices).toEqual([]);
    board.groupConfirmations.pop();
    expect(finalState(board).notices).toHaveLength(1);

    const u13 = rrConfirmationFixture();
    const [rr] = u13.stages;
    const divisionId = 'u13';
    const stageId = 'u13-final';
    board.schedule = { ...board.schedule, divisions: [...board.schedule.divisions, { ...board.schedule.divisions[0], id: divisionId, name: 'U13', divisionOrder: 2 }] };
    board.stages.push({ ...rr, id: stageId, divisionId, config: { ...rr.config, cycleCount: 2 } });
    board.teams.push(...u13.teams.map((team) => ({ ...team, id: `u13-${team.id}`, divisionId })));
    board.entries.push(...u13.entries.map((entry) => ({ ...entry, stageId, teamId: `u13-${entry.teamId}` })));
    board.matches.push(...[1, 2].map((roundNo) => ({ ...u13.matches[0], stageId, roundNo,
      id: `u13-${roundNo}`, matchKey: `rr:g1:r${roundNo}:m1`, teamAId: 'u13-team-1', teamBId: 'u13-team-2' })));
    expect(finalState(board).notices.map(({ stageId }) => stageId)).toEqual([stage.id, 'u13-final']);
  });
});
describe('rankings and advancement', () => {
  it('shows points only when the public round-robin contract includes points', () => {
    const { snapshot, ops } = rr();
    const stage = snapshot.stages.find((stage) => stage.format === 'round_robin')!;
    stage.config.allowDraws = false;
    expect(buildStandingsView(snapshot, ops, stage.id).showPoints).toBe(false);
    stage.config.allowDraws = true;
    expect(buildStandingsView(snapshot, ops, stage.id).showPoints).toBe(true);
    const swiss = organizerFixture(fixtureSwissBoard());
    expect(buildStandingsView(swiss.snapshot, swiss.ops, swiss.snapshot.stages[0].id).showPoints).toBe(false);
  });
  it('uses the standings engine rows and preserves tied ranks, score differences and points', () => {
    const { snapshot, ops } = rr();
    const stage = snapshot.stages.find((stage) => stage.format === 'round_robin')!;
    const expected = buildStageStandings({ manualRankings: [], stage, matches: snapshot.matches.filter((match) => match.stageId === stage.id), teams: snapshot.teams, entries: ops.entries.filter((entry) => entry.stageId === stage.id), tieResolutions: ops.tieResolutions });
    const view = buildStandingsView(snapshot, ops, stage.id);
    expect(view.tables.map((table) => table.rows.map((row) => [row.teamId, row.rank, row.won, row.lost, row.pointsDiff, row.points ?? 0]))).toEqual(expected.tables.map((table) => table.standings.map((row) => [row.teamId, row.rank, row.won, row.lost, row.pointsDiff, row.points ?? 0])));
    expect(advancementStep(snapshot, ops, stage.id).step).toBe('rank');
  });
  it('offers submit after results settle, done after entries exist; locks all actions after the receiving stage starts', () => {
    const { snapshot, ops } = rr();
    snapshot.matches = snapshot.matches.map((match) => match.stageId === 'stage-rr' ? { ...match, status: 'done', scoreA: 13, scoreB: 2 } : match);
    expect(['submit', 'tie']).toContain(advancementStep(snapshot, ops, 'stage-rr').step);
    const next = buildStageList(snapshot, ops).stages.find((row) => row.stageId === 'stage-rr')!.nextStageId!;
    ops.entries.push({ stageId: next, teamId: 'team-1', seedInStage: 1, groupNo: null });
    const target = snapshot.matches.find((match) => match.stageId === next)!;
    target.status = 'playing';
    const state = advancementStep(snapshot, ops, 'stage-rr');
    expect(state.step).toBe('done'); expect(state.withdraw.enabled).toBe(false); expect(state.redraw.enabled).toBe(false); expect(state.adjust.enabled).toBe(false);
  });
  it.each(['single_elim', 'double_elim', 'round_robin', 'swiss', 'group_double_elim'] as const)('withdrawal depends on receiving format %s without a draw', (format) => {
    const { snapshot, ops } = rr();
    snapshot.matches = snapshot.matches.map((match) => match.stageId === 'stage-rr' ? { ...match, status: 'done', scoreA: 13, scoreB: 2 } : match);
    const next = buildStageList(snapshot, ops).stages.find((row) => row.stageId === 'stage-rr')!.nextStageId!;
    const target = snapshot.stages.find((stage) => stage.id === next)!;
    target.format = format;
    target.config = { ...target.config, format };
    ops.entries.push({ stageId: next, teamId: 'team-1', seedInStage: 1, groupNo: null });
    ops.draws = { ...ops.draws, [next]: null };
    const fixed = advancementStep(snapshot, ops, 'stage-rr');
    expect(fixed.step).toBe('done');
    const expected = ['single_elim', 'double_elim'].includes(format) ? { enabled: true, reason: null } : { enabled: false, reason: WITHDRAW_UNSUPPORTED };
    expect(fixed.withdraw).toEqual(expected);
    ops.draws = { ...ops.draws, [next]: { fillers: [] } as never };
    expect(advancementStep(snapshot, ops, 'stage-rr').withdraw).toEqual(expected);
  });
  it('resolves elimination placements with the existing placement engine', () => {
    const { snapshot, ops } = organizerFixture(fixtureBracketBoard());
    for (const stage of snapshot.stages) expect(buildStandingsView(snapshot, ops, stage.id).tables[0].rows.length).toBeGreaterThan(0);
  });
});
describe('Swiss rounds and refresh prompts', () => {
  it('keeps the published W8 opening undrawn until advancement assigns the five teams', () => {
    const { swiss, snapshot, ops, before, afterSnapshot, after } = w8PendingFixture();
    const opening = before.matches.filter((match) => match.stageId === swiss.id && match.roundNo === 1);
    expect(opening.map(({ teamAId, teamBId, bye, reserved }) => [teamAId, teamBId, bye, reserved])).toEqual([
      [null, null, false, false], [null, null, false, false], [null, null, true, false],
    ]);
    expect(opening.slice(0, 2).every((match) => match.courtNo !== null && match.scheduledAt !== null)).toBe(true);
    expect(opening[2]).toMatchObject({ matchNo: null, courtNo: null, scheduledAt: null });
    expect(before.matches.filter((match) => match.stageId === swiss.id && match.reserved)).toHaveLength(4);
    expect(ops.entries.some((entry) => entry.stageId === swiss.id)).toBe(false);
    expect(swissRounds(snapshot, swiss.id)).toEqual([1, 2, 3].map((round) => ({
      round, state: 'undrawn', played: 0, total: 0, canDraw: false,
    })));
    // The stage total still counts the six scheduled slots, including later reservations.
    expect(buildStageList(snapshot, ops).stages.find((stage) => stage.stageId === swiss.id))
      .toMatchObject({ played: 0, total: 6, state: 'idle' });
    const filledBye = after.matches.find((match) => match.id === opening[2].id);
    expect(filledBye).toMatchObject({ teamAId: expect.any(String), teamBId: null, bye: true, byeScore: { a: 13, b: 7 } });
    for (const played of [0, 1, 2]) {
      const scored = new Set(opening.slice(0, played).map((match) => match.id));
      const updated = { ...afterSnapshot, matches: afterSnapshot.matches.map((match) => scored.has(match.id)
        ? { ...match, status: 'done' as const, scoreA: 13, scoreB: 5 } : match) };
      expect(swissRounds(updated, swiss.id)).toEqual([
        { round: 1, state: played === 2 ? 'done' : 'playing', played, total: 2, canDraw: false },
        { round: 2, state: 'undrawn', played: 0, total: 0, canDraw: played === 2 },
        { round: 3, state: 'undrawn', played: 0, total: 0, canDraw: false },
      ]);
    }
  });

  it.each([
    ['A', 'swiss-v1:ow.pd.pf.h2h;self=zero;opp=full'],
    ['B', 'swiss-v2:ow.oow.pd;self=zero;opp=full'],
  ] as const)('counts only played fixtures in a five-team round (%s-side bye)', (side, rule) => {
    const { snapshot } = organizerFixture(structuredClone(fixtureSwissBoard()));
    const stage = snapshot.stages[0];
    stage.config = { ...stage.config, tiebreakRule: rule };
    const [first, second, bye] = snapshot.matches.filter((match) => match.stageId === stage.id && match.roundNo === 1);
    const pending = { ...first, status: 'pending' as const, scoreA: null, scoreB: null };
    const roundBye = side === 'B' ? { ...bye, teamAId: null, teamBId: bye.teamAId } : bye;
    snapshot.matches = [pending, { ...second, status: 'pending', scoreA: null, scoreB: null }, roundBye];
    const rounds = () => swissRounds(snapshot, stage.id);
    expect(rounds()[0]).toEqual({ round: 1, state: 'playing', played: 0, total: 2, canDraw: false });
    expect(rounds()[1].canDraw).toBe(false);
    snapshot.matches[0] = first;
    expect(rounds()[0]).toMatchObject({ played: 1, total: 2, state: 'playing' });
    snapshot.matches[1] = second;
    expect(rounds()[0]).toMatchObject({ played: 2, total: 2, state: 'done' });
    expect(rounds()[1].canDraw).toBe(true);
  });

  it('counts an unfinished scheduled opponent and a decided forfeit, excluding reservations', () => {
    const { snapshot } = organizerFixture(fixtureSwissBoard());
    const stageId = snapshot.stages[0].id;
    const [first, second, , future] = snapshot.matches.filter((match) => match.stageId === stageId);
    snapshot.matches = [
      { ...first, scoreA: 13, scoreB: 0 },
      { ...second, teamBId: null, scoreA: null, scoreB: null, status: 'pending' },
      { ...future, teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending', endScores: null },
    ];
    expect(swissRounds(snapshot, stageId)).toEqual([
      { round: 1, state: 'playing', played: 1, total: 2, canDraw: false },
      { round: 2, state: 'undrawn', played: 0, total: 0, canDraw: false },
      { round: 3, state: 'undrawn', played: 0, total: 0, canDraw: false },
    ]);
    snapshot.matches[1] = second;
    expect(swissRounds(snapshot, stageId)[0]).toMatchObject({ played: 2, total: 2, state: 'done' });
  });

  it('marks the final completed round and a bye-only draw without offering an unconfigured round', () => {
    const { snapshot } = organizerFixture(fixtureSwissBoard());
    const id = snapshot.stages[0].id;
    expect(swissRounds(snapshot, id).at(-1)).toEqual({ round: 3, state: 'done', played: 2, total: 2, canDraw: false });
    expect(swissRounds(snapshot, id).every((round) => !round.canDraw)).toBe(true);
    snapshot.matches = [snapshot.matches.find((match) => match.stageId === id && match.roundNo === 1 && match.teamBId === null)!];
    expect(swissRounds(snapshot, id)[0]).toMatchObject({ played: 0, total: 0, state: 'done' });
  });

  it('canDraw is exactly the backend prompt, including reserved rounds', () => {
    const { snapshot } = organizerFixture(fixtureSwissBoard());
    snapshot.matches = snapshot.matches.filter((match) => match.roundNo === 1);
    for (const stage of snapshot.stages) {
      const rounds = swissRounds(snapshot, stage.id);
      expect(rounds.filter((round) => round.canDraw).map((round) => round.round)).toEqual(swissNextRoundPrompts([stage], snapshot.matches).map((prompt) => prompt.nextRound));
      expect(rounds.some((round) => round.state === 'undrawn')).toBe(true);
    }
    expect(swissRounds(snapshot, 'missing')).toEqual([]);
  });
  it('only prompts transitions observed on this device; final stages, first load and already submitted do not prompt', () => {
    const { snapshot, ops } = rr();
    const before = buildStageList(snapshot, ops);
    snapshot.matches = snapshot.matches.map((match) => ({ ...match, status: 'done', scoreA: 13, scoreB: 2 }));
    const after = buildStageList(snapshot, ops);
    expect(stageFinishedPrompt(before, after).map((prompt) => prompt.stageId)).toContain('stage-rr');
    expect(stageFinishedPrompt(after, after)).toEqual([]);
    expect(stageFinishedPrompt({ stages: [], today: { played: 0, total: 0 } }, after)).toEqual([]);
    expect(stageFinishedPrompt(before, { ...after, stages: after.stages.map((row) => ({ ...row, submitted: true })) })).toEqual([]);
  });
});

it('keeps reserved future Swiss fixtures in the stage total and offers the completed round once', () => {
  const { snapshot, ops } = organizerFixture(fixtureSwissBoard());
  const id = snapshot.stages[0].id;
  ops.entries = ops.entries.filter((entry) => entry.stageId === id);
  snapshot.matches = snapshot.matches.filter((match) => match.stageId === id).map((match) => match.roundNo > 1 ? { ...match, teamAId: null, teamBId: null, scoreA: null, scoreB: null, status: 'pending', courtNo: 1, matchNo: match.roundNo * 10, scheduledAt: '2026-08-01T01:00:00Z' } : match);
  const after = buildStageList(snapshot, ops);
  expect(after.stages[0]).toMatchObject({ played: 2, total: 8, state: 'playing', pending: true, nextRound: 2 });
  const before = { ...after, stages: after.stages.map((row) => ({ ...row, pending: false, nextRound: null, finishedRound: null })) };
  expect(stageFinishedPrompt(before, after)[0]).toMatchObject({ stageId: id, view: 'draw', round: 1 });
  expect(stageFinishedPrompt(after, after)).toEqual([]);
  expect(swissRounds(snapshot, id).map((round) => [round.state, round.canDraw])).toEqual([['done', false], ['undrawn', true], ['undrawn', false]]);
});

it('unresolved ties at the advancement line require tie processing and disappear after a recorded ordering', () => {
  const { snapshot, ops } = rr();
  const stage = snapshot.stages.find((stage) => stage.id === 'stage-rr')!;
  snapshot.teams = snapshot.teams.filter((team) => ['team-1', 'team-2', 'team-3'].includes(team.id));
  ops.entries = ops.entries.filter((entry) => entry.stageId === stage.id && entry.teamId !== 'team-4');
  const base = snapshot.matches[0];
  snapshot.matches = [['team-1', 'team-2'], ['team-2', 'team-3'], ['team-3', 'team-1']].map(([teamAId, teamBId], index) => ({ ...base, id: `tie-${index}`, matchKey: `rr:g1:r${index + 1}:m1`, stageId: stage.id, roundNo: index + 1, teamAId, teamBId, scoreA: 13, scoreB: 5, status: 'done' }));
  const tied = buildStandingsView(snapshot, ops, stage.id);
  expect(tied.tables[0].rows.every((row) => row.tied && row.rank === 1)).toBe(true);
  expect(tied.tables[0].notes).toHaveLength(1);
  expect(advancementStep(snapshot, ops, stage.id).step).toBe('tie');
  ops.tieResolutions.push({ id: 'tie', stageId: stage.id, groupNo: null, scope: 'group', teamIds: ['team-1', 'team-2', 'team-3'], method: 'playoff', note: null, createdAt: ops.readAt });
  expect(buildStandingsView(snapshot, ops, stage.id).tables[0].rows.every((row) => !row.tied)).toBe(true);
  expect(advancementStep(snapshot, ops, stage.id).step).toBe('submit');
});

it.each([false, true])('crossover mismatch uses the shared note, preserves withdrawal gates: started=%s', (started) => {
  const f = seatMismatchFixture();
  expect(advancementStep(f.snapshot, f.ops, f.source.id).seatMismatchNote).toBeNull();
  f.swap();
  if (started) f.snapshot.matches.find((match) => match.stageId === f.target.id)!.status = 'playing';
  const state = advancementStep(f.snapshot, f.ops, f.source.id);
  expect(state.seatMismatch).toBe('mismatch');
  expect(state.seatMismatchNote).toBe(started ? ADVANCEMENT_SEAT_MISMATCH_STARTED : ADVANCEMENT_SEAT_MISMATCH_PENDING);
  expect(state.withdraw.enabled).toBe(!started);
});
