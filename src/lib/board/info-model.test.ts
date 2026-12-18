import { generateGroupDoubleElimination } from '@/lib/engine';
import { describe, expect, it } from 'vitest';
import { fixtureBoard } from '@/lib/public/contract-fixture';
import { fixtureBracketBoard } from '@/lib/public/contract-fixture-bracket';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { classifyMatch } from '@/lib/stages/results';
import { matchRef } from '@/lib/stages/schedule';
import { placementSeedsForStageData, planStagePropagation } from '@/lib/stages/propagate';
import { organizerFixture } from './ops-fixture';
import { buildBoardData } from './model';
import { buildAwards, buildTeamList, buildTeamPage } from './info-model';
import { buildStandingsView } from './ops-model';

function finish(f: ReturnType<typeof organizerFixture>) {
  for (const stage of f.snapshot.stages) for (let pass = 0; pass < 100; pass++) {
    const plan = planStagePropagation(stage, f.snapshot.matches.filter((match) => match.stageId === stage.id), placementSeedsForStageData(f.ops.entries, f.snapshot.teams).get(stage.id));
    for (const update of plan.updates) Object.assign(f.snapshot.matches.find((match) => match.id === update.matchId)!, { teamAId: update.teamAId, teamBId: update.teamBId });
    const next = f.snapshot.matches.find((match) => match.stageId === stage.id && !plan.voided.includes(matchRef(stage.id, match.matchKey)) && classifyMatch(match).kind === 'playable' && match.status !== 'done');
    if (!next) break;
    Object.assign(next, { status: 'done', scoreA: 13, scoreB: 6 });
  }
  return f;
}
function bracket() {
  const f = organizerFixture(structuredClone(fixtureBracketBoard()));
  f.ops.awardSettings = f.snapshot.schedule.divisions.map((division) => ({ divisionId: division.id, awardPlaces: 4 }));
  const stage = f.snapshot.stages.find(stage => stage.id === 'stage-gde')!;
  const roster = f.snapshot.teams.filter(team => team.divisionId === stage.divisionId).slice(0, 8);
  stage.config.placementScope = 4;
  const generated = generateGroupDoubleElimination(roster, stage.config);
  const base = f.snapshot.matches.find(match => match.stageId === stage.id)!;
  f.snapshot.matches = [...f.snapshot.matches.filter(match => match.stageId !== stage.id), ...generated.matches.map((match, i) => ({ ...base, id: `gde-${i}`, matchKey: match.key, roundNo: match.round, groupNo: match.group ?? null, teamAId: match.a.kind === 'team' ? match.a.teamId : null, teamBId: match.b.kind === 'team' ? match.b.teamId : null, scoreA: null, scoreB: null, status: 'pending' as const }))];
  f.ops.entries = [...f.ops.entries.filter(entry => entry.stageId !== stage.id), ...roster.map(team => ({ teamId: team.id, stageId: stage.id, seedInStage: team.seed, groupNo: f.snapshot.matches.find(match => match.stageId === stage.id && (match.teamAId === team.id || match.teamBId === team.id))?.groupNo ?? null }))];
  return f;
}
function rr() {
  const f = organizerFixture(fixtureBoard());
  const stage = f.snapshot.stages.find((stage) => stage.format === 'round_robin')!;
  f.snapshot.stages = [stage]; stage.config.groupCount = 1; stage.config.finalRankingRule = 'scope-only';
  f.snapshot.matches = f.snapshot.matches.filter((match) => match.stageId === stage.id);
  f.snapshot.schedule.divisions = f.snapshot.schedule.divisions.filter((division) => division.id === stage.divisionId);
  f.ops.awardSettings = [{ divisionId: stage.divisionId, awardPlaces: 3 }];
  return f;
}
const awards = (f: ReturnType<typeof organizerFixture>) => buildAwards(f.snapshot, f.ops)[0];
describe('team information', () => {
  it('sorts by division and team number without mutating the snapshot', () => {
    const f = rr(); f.snapshot.teams.reverse();
    const before = structuredClone(f.snapshot);
    const list = buildTeamList(f.snapshot);
    expect(list[0].teams.map((team) => team.id)).toEqual([...f.snapshot.teams].filter((team) => team.divisionId === list[0].divisionId).sort((a, b) => a.teamNo - b.teamNo).map((team) => team.id));
    expect(f.snapshot).toEqual(before);
  });
  it('aggregates actual matches across stages, orients away scores, counts draws and preserves unknown opponents', () => {
    const f = rr(); const stage = f.snapshot.stages[0]; const base = f.snapshot.matches[0];
    const teamId = base.teamAId!;
    f.snapshot.stages.push({ ...stage, id: 'final', stageOrder: 2, name: '決賽' });
    f.ops.entries.push({ teamId, stageId: 'final', groupNo: null, seedInStage: 1 });
    stage.config.allowDraws = true;
    f.snapshot.matches = [
      { ...base, id: 'win', matchNo: 3, scoreA: 13, scoreB: 6, status: 'done' },
      { ...base, id: 'loss', stageId: 'final', matchNo: 4, teamAId: base.teamBId, teamBId: teamId, scoreA: 13, scoreB: 5, status: 'done' },
      { ...base, id: 'draw', matchNo: 5, scoreA: 7, scoreB: 7, status: 'done' },
      { ...base, id: 'pending', matchNo: 6, teamBId: null, scoreA: null, scoreB: null, status: 'pending' },
    ];
    const page = buildTeamPage(teamId, f.snapshot, f.ops, buildBoardData(f.snapshot, [], 0).matches)!;
    expect(page.record).toEqual({ won: 1, drawn: 1, lost: 1 });
    expect([page.pointsFor, page.pointsAgainst]).toEqual([25, 26]);
    expect(page.label).toContain('決賽'); expect(page.matches.at(-1)?.opponentName).toBe('待定'); expect(page.next).toBeNull();
    expect(page.matches.map((match) => match.result)).toEqual(['勝', '負', '和', null]);
  });
  it('selects playing before called, then scheduled and numbered confirmed fixtures', () => {
    const f = rr(); const data = buildBoardData(f.snapshot, [], 0); const base = data.matches.find((match) => match.teamAId && match.teamBId)!;
    const matches = [
      { ...base, id: 'late', boardStatus: 'no' as const, scheduledAt: '2026-01-02', matchNo: 2 },
      { ...base, id: 'early', boardStatus: 'no' as const, scheduledAt: '2026-01-01', matchNo: 9 },
      { ...base, id: 'called', boardStatus: 'wt' as const }, { ...base, id: 'playing', boardStatus: 'lv' as const },
    ];
    const page = (rows: typeof matches) => buildTeamPage(base.teamAId!, f.snapshot, f.ops, rows)!;
    expect(page(matches).next?.matchId).toBe('playing'); expect(page(matches.slice(0, 3)).next?.matchId).toBe('called'); expect(page(matches.slice(0, 2)).next?.matchId).toBe('early');
  });
  it('excludes elimination/Swiss byes from matches and record', () => {
    for (const f of [finish(bracket()), organizerFixture(fixtureSwissBoard())]) {
      const base = f.snapshot.matches.find((match) => match.teamAId)!;
      f.snapshot.matches.push({ ...base, id: 'bye-fixture', matchKey: f.snapshot.stages.find((stage) => stage.id === base.stageId)?.format === 'swiss' ? 'sw:r1:m99' : 'se:r1:m99', teamBId: null, status: 'pending', scoreA: null, scoreB: null, courtNo: null, scheduledAt: null });
      const data = buildBoardData(f.snapshot, [], 0);
      expect(data.matches.some((match) => match.id === 'bye-fixture')).toBe(false);
      const page = buildTeamPage(base.teamAId!, f.snapshot, f.ops, data.matches)!;
      expect(page.matches.some((match) => match.matchId === 'bye-fixture')).toBe(false);
      expect(page.record.won + page.record.drawn + page.record.lost).toBe(page.matches.filter((match) => match.score).length);
    }
  });
  it('excludes the void reset final for both double-elimination finalists', () => {
    const f = finish(bracket());
    const final = f.snapshot.matches.find((match) => match.matchKey === 'de:gf:1')!;
    const reset = f.snapshot.matches.find((match) => match.stageId === final.stageId && match.matchKey === 'de:gf:2')!;
    // Persisted participants must not make a void reset final visible.
    Object.assign(reset, { teamAId: final.teamAId, teamBId: final.teamBId });
    expect(final.status).toBe('done');
    expect(reset).toBeDefined();
    expect(final.teamAId).toBeTruthy(); expect(final.teamBId).toBeTruthy();
    const data = buildBoardData(f.snapshot, [], 0);
    for (const teamId of [final.teamAId!, final.teamBId!]) {
      const page = buildTeamPage(teamId, f.snapshot, f.ops, data.matches)!;
      expect(page.matches.some((match) => match.matchId === final.id)).toBe(true);
      expect(page.matches.some((match) => match.matchId === reset.id)).toBe(false);
    }
  });
});
describe('awards A–E', () => {
  it('B single elimination with bronze, double elimination, D grouped double; scope caps award count', () => {
    const f = finish(bracket()); const cards = buildAwards(f.snapshot, f.ops);
    expect(cards[0]).toMatchObject({ state: 'done', rows: [{ place: 1 }, { place: 2 }, { place: 3 }, { place: 4 }] });
    expect(cards[0].rows.every((row) => row.teamName !== '—')).toBe(true);
    expect(cards[1].state).toBe('done'); expect(cards[1].rows).toHaveLength(2);
    expect(cards[2]).toMatchObject({ state: 'done', rows: [] });
    f.snapshot.stages[0].config.placementScope = 2;
    expect(awards(f)).toMatchObject({ state: 'done' }); expect(awards(f).rows).toHaveLength(2);
  });
  it('B tie mode preserves every repeated place crossing the award line', () => {
    const f = bracket(); const stage = f.snapshot.stages[0]; stage.config.tieMode = 'tie'; stage.config.placementScope = 4;
    f.snapshot.matches = f.snapshot.matches.filter((match) => !match.matchKey.startsWith('pl:'));
    finish(f); f.ops.awardSettings[0].awardPlaces = 3;
    expect(awards(f).rows.map((row) => row.place)).toEqual([1, 2, 3, 3]);
  });
  it('C round robin hides provisional ranks until completion and uses recorded tie ordering', () => {
    const f = rr(); expect(awards(f).rows.every((row) => row.teamName === '—')).toBe(true);
    finish(f); const stage = f.snapshot.stages[0];
    const expected = buildStandingsView(f.snapshot, f.ops, stage.id).tables[0].rows.filter((row) => row.rank <= 3).map((row) => ({ place: row.rank, teamName: row.name }));
    expect(awards(f)).toMatchObject({ state: 'done', rows: expected });
  });
  it('C Swiss requires the full stage; D multi-group RR has no division-wide rows', () => {
    const f = organizerFixture(fixtureSwissBoard()); f.ops.awardSettings = f.snapshot.schedule.divisions.map((division) => ({ divisionId: division.id, awardPlaces: 2 }));
    f.snapshot.matches = f.snapshot.matches.map((match) => match.teamBId ? { ...match, status: 'pending', scoreA: null, scoreB: null } : match);
    expect(awards(f)).toMatchObject({ state: 'playing' }); expect(awards(f).rows.every((row) => row.teamName === '—')).toBe(true);
    finish(f); expect(awards(f).state).toBe('done');
    const r = finish(rr()); r.snapshot.stages[0].config.groupCount = 2; expect(awards(r).rows).toEqual([]);
  });
  it('shows all decided final-stage elimination places when the award count is unset', () => {
    const f = bracket();
    f.snapshot.stages[0].config.finalRankingRule = 'scope-only';
    const setting = f.ops.awardSettings.shift()!;
    expect(awards(f)).toMatchObject({ state: 'playing', rows: [] });
    finish(f);
    const all = awards(f);
    expect(all.state).toBe('done');
    expect(all.rows.map((row) => row.place)).toEqual([1, 2, 3, 4]);
    expect(all.rows.every((row) => row.teamName !== '—')).toBe(true);

    f.ops.awardSettings.push({ ...setting, awardPlaces: 2 });
    expect(awards(f).rows).toEqual(all.rows.slice(0, 2));
  });
  it('shows the full finished standings when the award count is unset', () => {
    const f = rr();
    f.ops.awardSettings = [];
    expect(awards(f)).toMatchObject({ state: 'playing', rows: [] });
    finish(f);
    const rows = buildStandingsView(f.snapshot, f.ops, f.snapshot.stages[0].id).tables[0].rows;
    expect(awards(f)).toMatchObject({ state: 'done', rows: rows.map((row) => ({ place: row.rank, teamName: row.name })) });
  });
  it('uses overall places without an award count when the division has an overall ranking', () => {
    const f = finish(bracket());
    f.snapshot.stages[0].config.finalRankingRule = 'bands-v1';
    f.ops.awardSettings[0].awardPlaces = 1;
    const winner = awards(f).rows;
    f.ops.awardSettings.shift();
    const all = awards(f).rows;
    expect(winner).toHaveLength(1);
    expect(all.slice(0, 1)).toEqual(winner);
    expect(all).toHaveLength(4);
  });
  it('A complete, partial, tie across place 3 and disqualified teams use overall results', () => {
    const f = finish(bracket()); const stage = f.snapshot.stages[0]; stage.config.finalRankingRule = 'bands-v1';
    expect(awards(f).state).toBe('done'); expect(awards(f).rows).toHaveLength(4);
    stage.config.tieMode = 'tie'; f.snapshot.matches = f.snapshot.matches.filter((match) => !match.matchKey.startsWith('pl:')); f.ops.awardSettings[0].awardPlaces = 3;
    expect(awards(f).rows.map((row) => row.place)).toEqual([1, 2, 3, 3]);
    const id = f.snapshot.teams.find((team) => team.name === awards(f).rows[0].teamName)!.id;
    f.ops.overrides.push({ stageId: stage.id, teamId: id, kind: 'disqualified', replacementTeamId: '', createdAt: f.ops.readAt });
    expect(awards(f).rows.some((row) => row.teamName === f.snapshot.teams.find((team) => team.id === id)!.name)).toBe(false);
    expect(awards(f).rows).toHaveLength(3);
    for (const match of f.snapshot.matches.filter((match) => match.stageId === stage.id)) Object.assign(match, { status: 'pending', scoreA: null, scoreB: null });
    expect(awards(f)).toMatchObject({ state: 'playing', rows: [{ place: 1, teamName: '—' }, { place: 2, teamName: '—' }, { place: 3, teamName: '—' }] });
  });
});

it('A keeps known places 5–8 while the final four are undecided', () => {
  const f = bracket(); const final = f.snapshot.stages[0];
  const originalTeams = f.snapshot.teams.filter(team => team.divisionId === final.divisionId);
  const teams = Array.from({ length: 8 }, (_, i) => ({ ...originalTeams[i % 4], id: `partial-${i}`, name: `隊伍${i + 1}`, teamNo: i + 1 }));
  const source = { ...final, id: 'source', stageOrder: 0, name: '預賽', format: 'round_robin' as const, config: { ...final.config, format: 'round_robin' as const, groupCount: 1, advanceCount: 4 } };
  final.config.finalRankingRule = 'bands-v1';
  f.snapshot.stages = [source, final]; f.snapshot.teams = teams; f.snapshot.schedule.divisions = [f.snapshot.schedule.divisions[0]];
  const base = f.snapshot.matches[0];
  f.snapshot.matches = teams.flatMap((team, i) => teams.slice(i + 1).map((other, j) => ({ ...base, id: `source-${i}-${j}`, stageId: source.id, matchKey: `rr:g1:r${i + 1}:m${j + 1}`, teamAId: team.id, teamBId: other.id, status: 'done' as const, scoreA: 13, scoreB: 5 })));
  f.snapshot.matches.push({ ...base, id: 'pending-final', stageId: final.id, matchKey: 'se:r1:m1', teamAId: teams[0].id, teamBId: teams[3].id, status: 'pending', scoreA: null, scoreB: null });
  f.ops.entries = teams.map(team => ({ teamId: team.id, stageId: source.id, groupNo: 1, seedInStage: team.teamNo }));
  f.ops.entries.push(...teams.slice(0, 4).map(team => ({ teamId: team.id, stageId: final.id, groupNo: 1, seedInStage: team.teamNo })));
  f.ops.awardSettings[0].awardPlaces = 8;
  expect(awards(f)).toMatchObject({ state: 'playing', rows: Array.from({ length: 8 }, (_, i) => ({ place: i + 1, teamName: i < 4 ? '—' : teams[i].name })) });
});
it('C uses the recorded tie resolution order', () => {
  const f = rr(); const stage = f.snapshot.stages[0]; const base = f.snapshot.matches[0];
  const teams = f.snapshot.teams.filter(team => team.divisionId === stage.divisionId).slice(0, 3);
  f.snapshot.teams = teams;
  f.ops.entries = teams.map(team => ({ teamId: team.id, stageId: stage.id, groupNo: null, seedInStage: team.teamNo }));
  f.snapshot.matches = teams.map((team, i) => ({ ...base, id: `cycle-${i}`, matchKey: `rr:g1:r${i + 1}:m1`, teamAId: team.id, teamBId: teams[(i + 1) % 3].id, status: 'done', scoreA: 13, scoreB: 5 }));
  const ordered = [...teams].reverse();
  f.ops.tieResolutions.push({ id: 'resolved', stageId: stage.id, groupNo: null, scope: 'group', teamIds: ordered.map(team => team.id), method: 'playoff', note: null, createdAt: f.ops.readAt });
  expect(awards(f).rows).toEqual(ordered.map((team, i) => ({ place: i + 1, teamName: team.name })));
});

it('Swiss bye adds one win in standings per stage but no team-page match or win', () => {
  const f = organizerFixture(fixtureSwissBoard());
  const page = buildTeamPage('team-5', f.snapshot, f.ops, buildBoardData(f.snapshot, [], 0).matches)!;
  const rankedWins = f.snapshot.stages.reduce((sum, stage) => sum + buildStandingsView(f.snapshot, f.ops, stage.id).tables[0].rows.find(row => row.teamId === 'team-5')!.won, 0);
  expect(page.matches).toHaveLength(4);
  expect(page.record).toEqual({ won: 2, drawn: 0, lost: 2 });
  expect(rankedWins - page.record.won).toBe(2);
});
it('single-stage RR record and points agree with actual scores and the ranking table', () => {
  const f = finish(rr()); const teamId = f.snapshot.matches[0].teamAId!;
  const page = buildTeamPage(teamId, f.snapshot, f.ops, buildBoardData(f.snapshot, [], 0).matches)!;
  const row = buildStandingsView(f.snapshot, f.ops, f.snapshot.stages[0].id).tables[0].rows.find(row => row.teamId === teamId)!;
  expect(page.record).toEqual({ won: row.won, drawn: row.drawn, lost: row.lost });
  expect(page.pointsFor - page.pointsAgainst).toBe(row.pointsDiff);
});
