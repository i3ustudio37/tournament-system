import { buildStageSections } from '@/app/(app)/t/[id]/bracket/model';
import { BracketInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { ScheduleInspection } from '@/app/(app)/t/[id]/schedule-step/ScheduleInspection';
import { buildOrganizerStageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/organizer-stage-chart';
import { StageChart } from '@/app/(app)/t/[id]/schedule-step/bracket/StageChart';
import { parseScheduleView } from '@/lib/stages/schedule-view-model';
import { cyclePhases, roundRobinCycleFixture } from './fixture';
import styles from './specimen.module.css';

export default async function RoundRobinCycleSpecimen({ searchParams }: {
  searchParams: Promise<{ cycles?: string; teams?: string; mode?: string; phase?: string }>;
}) {
  const query = await searchParams;
  const count = [1, 2, 3, 4].find(value => String(value) === query.cycles) ?? 2;
  const teamCount = query.teams === '6' || query.teams === '18' ? Number(query.teams) : Math.max(3, count + 1);
  const phase = cyclePhases.find(value => value === query.phase) ?? 'second-live';
  const { snapshot, stage, ops: input } = roundRobinCycleFixture(teamCount, count, phase);
  const { chart, ops, multiCycle } = buildOrganizerStageChart(snapshot, input, stage.id);
  const { teams, stages, matches, schedule, tournament } = snapshot;
  const [division] = schedule.divisions;
  const selection = parseScheduleView({ view: 'bracket', d: String(division.divisionOrder) }, schedule.divisions, schedule.days, stages);
  const sections = buildStageSections({ stages, matches, teamNames: new Map(teams.map(team => [team.id, team.name])),
    teamOrder: teams.map(team => team.id) }, null, { includeRoundRobinCycles: true });

  return <main className={styles.specimen}>
    <ScheduleInspection tournamentId={tournament.id} name={division.name} count={matches.length}
      query={{ ...selection, view: 'bracket' }} days={schedule.days} generated empty="尚未產生"
      chart={<StageChart chart={chart} multiCycle={multiCycle} rankGroups={ops.rankGroups?.[stage.id]}
        standings={ops.standings[stage.id]} nextRound={null} initialUi={{ mode: query.mode === 'table' ? 'table' : 'diagram' }} />}
      print={<BracketInspectionPrint sections={sections} matches={matches} teams={teams}
        tournamentName={tournament.name} divisionName={division.name} venue={null}
        eventDates={schedule.days.map(day => day.date)} />} />
  </main>;
}
