import { notFound } from 'next/navigation';
import OrganizerLayout from '@/app/(app)/layout';
import { OrganizerFlowShell } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import shell from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { DivisionStandingsView } from '@/app/(app)/t/[id]/d/[divisionId]/standings/DivisionStandingsView';
import { StagePlanEditor } from '@/app/(app)/t/[id]/stages/StagePlanEditor';
import { StagesView } from '@/app/(app)/t/[id]/stages/StagesView';
import { TeamsStepWorkspace } from '@/app/(app)/t/[id]/teams/TeamsStepWorkspace';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Icon } from '@/ds';
import { nextStepForDivisionStep } from '@/lib/organizer-flow';
import { defaultStageConfig } from '@/lib/stages/config';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { sampleData } from '../../../../schedule-view/fixtures';
import { divisions, entries, flow, snapshot, tournament } from '../../../../standings/fixture';
import { Fx2Navigation, Fx2Schedule } from '../../../Fx2Schedule';

const routePrefix = '/style-check/organizer-v2/fx2';
const names = {
  latin: 'UninterruptedLongDivisionNameForOrganizerLayoutMeasurement',
  mixed: '全國城市交流公開賽InternationalMixedDivision代表隊甲組',
  max: 'W'.repeat(80),
};

export default async function Fx2Page({ params, searchParams }: {
  params: Promise<{ id: string; step?: string[] }>;
  searchParams: Promise<{ name?: string; view?: string; d?: string; stage?: string; day?: string; chart?: string }>;
}) {
  const [{ id, step = [] }, query] = await Promise.all([params, searchParams]);
  if (id !== 'fx2') notFound();
  const longName = query.name === 'latin' || query.name === 'mixed' || query.name === 'max' ? names[query.name] : undefined;

  let navigation = { ...flow, tournamentId: id, divisions: flow.divisions.map(division => ({
    ...division, name: longName && division.divisionOrder <= 2 ? longName : division.name,
  })) };
  let content;
  if (step.length === 0) {
    const state = query.chart === 'swiss' ? 'swiss' : query.view === 'bracket' ? 'bracket' : query.view ? 'table' : 'partial';
    const { rail, overview, snapshot: scheduleSnapshot, ops } = sampleData(state);
    const { schedule, stages, matches, teams } = scheduleSnapshot;
    const rename = <T extends { name: string; divisionOrder: number }>(division: T): T => ({
      ...division, name: longName && division.divisionOrder <= 2 ? longName : division.name,
    });
    // Swiss has its own fixture IDs. Align the rail with the schedule model used for selection.
    navigation = { ...rail, tournamentId: id, divisions: schedule.divisions.map(division => ({
      ...(rail.divisions.find(row => row.divisionOrder === division.divisionOrder) ?? rail.divisions[0]),
      ...rename(division),
    })) };
    const selection = parseScheduleView(query, schedule.divisions, schedule.days, stages);
    const inspection = selection.view === 'list' || selection.view === 'table' ? buildScheduleInspection({
      stages, matches, resources: schedule, teamNames: new Map(teams.map(team => [team.id, team.name])),
    }, selection.selection) : undefined;
    content = <Fx2Schedule tournamentId={id} days={schedule.days} ops={ops} selection={selection} inspection={inspection}
      overview={{ ...overview, divisions: overview.divisions.map((division) => {
        const matching = schedule.divisions.find(row => row.divisionOrder === division.divisionOrder);
        return rename({ ...division, id: matching?.id ?? division.id });
      }) }} />;
  } else {
    const division = divisions.find(division => division.id === step[1]);
    const selected = navigation.divisions.find(division => division.id === step[1]);
    if (step.length !== 3 || step[0] !== 'd' || !division || !selected) notFound();
    const name = selected.name;
    const teams = snapshot.teams.filter(team => team.divisionId === division.id);
    if (step[2] === 'teams') {
      content = <TeamsStepWorkspace tournamentId={id} division={{ ...division, name }} teams={teams}
        totalTournamentTeamCount={tournament.teamCount} divisionsWithStages={[]} overCap={null} atLimit={false}
        isPublished={false} rosterConfirmed rosterConfirmationReadable specimenMode
        nextTarget={nextStepForDivisionStep('teams', id, navigation.divisions, division.id)} />;
    } else if (step[2] === 'stages') {
      const stages = snapshot.stages.filter(stage => stage.divisionId === division.id);
      const stage = stages[0];
      content = <StagesView tournament={{ ...tournament, id }} division={selected} divisions={navigation.divisions}
        stages={stages} teams={teams} matches={[]} swissPanels={[]} renderSwissPanel={() => null}
        planner={<StagePlanEditor tournamentId={id} divisionId={division.id} divisionName={name}
          rosterCount={teams.length} rosterConfirmed expectedRevision={1} allocatedCourtCount={2} locked={false}
          initialStages={stage ? [{ clientKey: stage.id, existingStageId: stage.id, name: stage.name,
            config: { ...defaultStageConfig('round_robin'), groupCount: 1, advanceCount: null } }] : []} />} />;
    } else if (step[2] === 'standings') {
      const rankedSnapshot = {
        ...snapshot,
        stages: snapshot.stages.map(stage => ({ ...stage, config: { ...stage.config, finalRankingRule: 'bands-v1' as const } })),
      };
      content = <DivisionStandingsView tournament={tournament} division={{ ...division, name }} tieRevision={rankedSnapshot.revision} snapshot={rankedSnapshot}
        entries={entries.filter(entry => entry.stageId === `${division.id}-rr`)} tieResolutions={[]}
        overrides={[]} overrideAudits={[]} awardSettings={[]} manualRankings={[]} redrawSnapshots={new Map()} />;
    } else {
      notFound();
    }
  }
  return <OrganizerLayout><Fx2Navigation prefix={routePrefix}>
    <OrganizerFlowShell routePrefix={routePrefix} snapshot={navigation} header={
      <header className={shell.orgHeader}>
        <AppIdentity compact className={shell.productLink} />
        <div className={shell.identity}>
          <h1 className={shell.name}>{tournament.name}</h1>
          <div className={shell.meta}>
            <span className={shell.metaItem}><Icon name="calendar" size={14} />12/12（六）</span>
            <span className={shell.metaItem}><Icon name="map-pin" size={14} />{tournament.venue}</span>
            <StatusBadge semanticColor status="lifecycle.gen" />
          </div>
        </div>
        <div className={shell.account}><ThemeToggle /></div>
      </header>
    }>{content}</OrganizerFlowShell>
  </Fx2Navigation></OrganizerLayout>;
}
