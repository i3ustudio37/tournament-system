import { fixtureSchedule } from '@/lib/divisions/fixtures';
import { drawGroups } from '@/lib/engine';
import { fixtureBoard, FIXTURE_STAGES } from '@/lib/public/contract-fixture';
import { fixtureSwissBoard } from '@/lib/public/contract-fixture-swiss';
import { planNextStageDraw } from '@/lib/stages/advance';
import { generateTournamentSchedule } from '@/lib/stages/generate';

import { organizerFixture } from './ops-fixture';
import { toBoardPublicSnapshot } from './public-shape';

export function w8PendingFixture() {
  const base = fixtureBoard();
  const schedule = fixtureSchedule({ courtCount: 4 });
  schedule.days[0].date = '2026-12-15';
  const teams = Array.from({ length: 8 }, (_, i) => ({
    ...base.teams[0],
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    name: `第 ${i + 1} 隊`,
    teamNo: i + 1,
    seed: i + 1,
  }));
  const source = { ...FIXTURE_STAGES[0], config: {
    ...FIXTURE_STAGES[0].config, groupCount: 2, advanceCount: 5, groupAdvanceCounts: [2, 3],
    groupMethod: 'random' as const, sameUnit: 'separate' as const,
  } };
  const swiss = { ...fixtureSwissBoard().stages[0], name: '瑞士複賽', stageOrder: 2 };
  swiss.config = { ...swiss.config, pairingRule: 'avoid-v1', tiebreakRule: 'swiss-v2:ow.oow.pd;self=zero;opp=full' };
  const stages = [source, swiss];
  const tournamentId = base.tournament.id;
  const draw = drawGroups(teams, { groupCount: 2, method: 'random', sameUnit: 'separate' }, () => 0.5);
  const generated = generateTournamentSchedule({
    tournamentId, resources: schedule, divisions: [{ division: schedule.divisions[0], stages, roster: teams }],
    drawSnapshots: { [source.id]: draw },
  });
  if (!generated.ok) throw new Error(generated.error);

  const matches = generated.stages.flatMap(({ rows }) => rows.map((row) => ({
    id: `w8-${row.match_key}`, stageId: row.stage_id, matchKey: row.match_key, roundNo: row.round_no,
    groupNo: row.group_no ?? null, teamAId: row.team_a_id ?? null, teamBId: row.team_b_id ?? null,
    matchNo: row.match_no ?? null, courtNo: row.court_no ?? null, scheduledAt: row.scheduled_at ?? null,
    scoreA: null, scoreB: null, actualStartedAt: null, status: 'pending' as const,
    exactTime: row.exact_time ?? true, conditional: row.conditional ?? false,
  })));
  const asEntry = (row: (typeof generated.stages)[number]['entryRows'][number]) => ({
    stageId: row.stage_id, teamId: row.team_id, groupNo: row.group_no ?? null, seedInStage: row.seed_in_stage ?? null,
  });
  const entries = generated.stages.flatMap(({ entryRows }) => entryRows.map(asEntry));
  const { snapshot, ops } = organizerFixture({ ...base, stages, schedule, teams, matches, entries });
  snapshot.tournament = { ...snapshot.tournament, isPublic: true, publishedAt: base.readAt };
  const before = toBoardPublicSnapshot(snapshot, ops);
  const groups = draw.groups;
  const qualifiers = [groups[0][0], groups[1][0], groups[0][1], groups[1][1], groups[1][2]];
  const advanced = planNextStageDraw({
    tournamentId, stage: swiss, matches, order: qualifiers, sourceGroupCount: 2, sourceGroupAdvanceCounts: [2, 3],
    teamNames: new Map(teams.map((team) => [team.id, team.name])),
  });
  if (!advanced.ok) throw new Error(advanced.error);
  const { fills, entryRows } = advanced.value;
  const afterSnapshot = {
    ...snapshot, revision: snapshot.revision + 1,
    matches: snapshot.matches.map((match) => {
      if (match.stageId === source.id) {
        const group = groups[(match.groupNo ?? 1) - 1];
        const aWon = group.indexOf(match.teamAId!) < group.indexOf(match.teamBId!);
        return { ...match, status: 'done' as const, scoreA: aWon ? 13 : 5, scoreB: aWon ? 5 : 13 };
      }
      const fill = fills.find(({ matchKey }) => match.matchKey === matchKey);
      return fill ? { ...match, teamAId: fill.teamAId, teamBId: fill.teamBId } : match;
    }),
  };
  const afterOps = { ...ops, entries: [...entries, ...entryRows.map(asEntry)] };
  const after = toBoardPublicSnapshot(afterSnapshot, afterOps);
  return { swiss, snapshot, ops, before, afterSnapshot, afterOps, after };
}
