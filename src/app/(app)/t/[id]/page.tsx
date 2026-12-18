import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { loadOpsData } from '@/lib/board/ops-data';
import { listMatchCalls } from '@/lib/calls/repository';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { loadPreparationData } from '@/lib/preparation-data';
import { buildOrganizerRulesSource } from '@/lib/rules/organizer-input';
import { readRules } from '@/lib/rules/repository';
import type { RulesRecord } from '@/lib/rules/records';
import { readOwnerIntro } from '@/lib/intro/owner-read';
import {
  isBasicComplete,
  isCourtsComplete,
  isDaysComplete,
  resolveSettingsSubStep,
} from '@/lib/settings-steps';
import { requireUser } from '@/lib/supabase/auth';
import { resolveSelectedDivisionId } from '@/lib/divisions/board';
import { divisionStagesPath } from '@/lib/divisions/routing';
import { resolveOrganizerDivision } from '@/lib/organizer-flow';
import { loadScheduleEditFields } from '@/lib/organizer-flow-data';
import { buildScheduleEditModel, scheduleEditCounts } from '@/lib/stages/schedule-edit-model';
import { effectiveScheduleMatch, hasDraftNumberChange } from '@/lib/stages/schedule-draft-model';
import { readScheduleDraft } from '@/lib/stages/schedule-draft-repository';
import { validateEventDaySequence } from '@/lib/divisions/validate';
import { stageFormatLabel } from '@/lib/stages/labels';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { divisionsShareCourts, LEGACY_COURT_SHARING } from '@/lib/tournaments/court-sharing';
import { DivisionBoard } from './DivisionBoard';
import { GeneratePanel } from './GeneratePanel';
import { SchedulePolicyForm } from './SchedulePolicyForm';
import { buildBracketPrint } from './bracket/print/build-bracket-print';
import { StageChart } from './schedule-step/bracket/StageChart';
import { buildOrganizerStageChart } from './schedule-step/bracket/organizer-stage-chart';
import { BracketInspectionPrint, ScheduleInspectionPrint } from './schedule-step/InspectionPrint';
import { loadScheduleOverview } from './schedule-step/overview-data';
import { SettingsWorkspace } from './settings/SettingsWorkspace';

export const metadata: Metadata = { title: '賽事籌備 · 賽事資訊' };
export const dynamic = 'force-dynamic';

export default async function TournamentDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ step?: string | string[]; sub?: string | string[]; d?: string | string[]; view?: string | string[]; stage?: string | string[]; day?: string | string[] }>;
}) {
  const [user, { id: rawId }, query] = await Promise.all([requireUser(), params, searchParams]);
  const id = parseTournamentId(rawId);
  if (id === null) notFound();
  const preparation = await loadPreparationData(id, user.id);
  if (!preparation) notFound();
  if (query.step === 'publish') redirect(`/t/${id}/publish`);
  const step = query.step === 'divisions' || query.step === 'generate' ? query.step : 'resources';
  const { tournament, teams, stages, matches, schedule, revision } = preparation.snapshot;
  const selectedOrder = Array.isArray(query.d) ? query.d[0] : query.d;
  const selectedId = resolveOrganizerDivision(`/t/${id}`, selectedOrder ?? null, schedule.divisions);
  // Schedule advice uses step URLs; stages still live in their existing division route.
  if (query.step === 'stages' && selectedId !== null) redirect(divisionStagesPath(id, selectedId));
  if (step === 'generate') {
    const isPublished = tournament.isPublic || tournament.publishedAt !== null;
    const view = parseScheduleView(query, schedule.divisions, schedule.days, stages);
    const division = schedule.divisions.find(entry => entry.id === view.divisionId);
    const inspectPlacements = view.view === 'table' || view.view === 'list';
    const [overview, fields, draft, calls] = await Promise.all([
      loadScheduleOverview(preparation), loadScheduleEditFields(preparation.snapshot),
      isPublished && inspectPlacements ? readScheduleDraft(id) : undefined,
      isPublished && inspectPlacements ? listMatchCalls(id) : undefined,
    ]);
    const draftByMatch = new Map(draft?.rows.map((row) => [row.match_id, row]));
    const calledMatchIds = calls && new Set(calls.map(({ matchId }) => matchId));
    const effective = draftByMatch.size
      ? matches.map((match) => effectiveScheduleMatch(match, draftByMatch.get(match.id), calledMatchIds?.has(match.id)))
      : matches;
    const effectiveFields = draftByMatch.size ? fields?.map((field) => ({
      ...field, schedule_locked: draftByMatch.get(field.id)?.schedule_locked ?? field.schedule_locked,
    })) : fields;
    const editModel = effectiveFields ? buildScheduleEditModel(schedule, stages, effective, effectiveFields, calledMatchIds) : undefined;
    const editMatches = Object.values(editModel?.byId ?? {});
    const counts = {
      all: scheduleEditCounts(editMatches),
      byDivision: Object.fromEntries(schedule.divisions.map(division => [division.id, scheduleEditCounts(editMatches, division.id)])),
    };
    let inspection: React.ComponentProps<typeof GeneratePanel>['inspection'];
    if (inspectPlacements) {
      const input = { stages, resources: schedule, teamNames: new Map(teams.map(team => [team.id, team.name])) };
      const data = buildScheduleInspection({ ...input, matches }, view.selection);
      const draftData = draft && (effective === matches ? data : buildScheduleInspection({ ...input, matches: effective }, view.selection));
      inspection = { query: view, data, draftData, draftVersion: draft?.version, draftCount: draft?.rows.length,
        draftNumberChanges: draft?.rows.filter(hasDraftNumberChange).length,
        print: data.hasMatches && schedule.days.length > 0
          ? <ScheduleInspectionPrint schedule={schedule} eventName={tournament.name} venue={tournament.venue}
            query={view} data={data} /> : undefined };
    }
    if (view.view === 'bracket' && division) {
      inspection = { query: view };
      const stageId = view.stage?.id;
      const stageIds = new Set(view.stageOptions.map(stage => stage.id));
      if (stageId && matches.some(match => stageIds.has(match.stageId))) {
        const opsData = await loadOpsData(id, user.id, preparation.snapshot);
        const { ops, chart, multiCycle } = buildOrganizerStageChart(preparation.snapshot, opsData, stageId);
        const print = buildBracketPrint({
          division, stageId, stages, matches, teams, entries: opsData.entries, now: new Date(),
          tournamentName: tournament.name, venue: tournament.venue, eventDates: schedule.days.map(day => day.date),
        });
        inspection = {
          query: view,
          chart: chart && matches.some(match => match.stageId === stageId) && <StageChart key={stageId} chart={chart} multiCycle={multiCycle} bronzeId={ops.bronzeIds?.[stageId]}
            rankGroups={ops.rankGroups?.[stageId]} standings={ops.standings[stageId]} nextRound={null} />,
          print: <BracketInspectionPrint {...print} />,
        };
      }
    }
    return <GeneratePanel tournamentId={id} overview={overview} selectedId={view.divisionId} revision={revision} inspection={inspection}
      readiness={preparation.readiness} blockedReason={preparation.blockedReason} totalMatchCount={matches.length}
      isPublished={isPublished} editModel={editModel} editCounts={counts}
      schedulePolicy={<SchedulePolicyForm tournamentId={id} policy={schedule.courtSharing ?? LEGACY_COURT_SHARING}
        sharesCourts={divisionsShareCourts(schedule.divisions)} isPublished={isPublished} />} />;
  }
  const rules: { ok: true; record: RulesRecord | null } | { ok: false } | null = step === 'resources'
    ? await readRules(id, user.id).then((record) => ({ ok: true as const, record }), () => ({ ok: false as const }))
    : null;
  const daySequence = validateEventDaySequence(schedule.days);
  const nextDayDate = daySequence.ok ? daySequence.nextDate : null;

  if (step === 'resources') {
    const intro = await readOwnerIntro(id).catch(() => null);
    const activeSub = resolveSettingsSubStep(query.sub, {
      basic: isBasicComplete(tournament.name),
      days: isDaysComplete(schedule.days.length),
      courts: isCourtsComplete(schedule.courts.length),
    });
    const rulesRecord = rules?.ok ? rules.record : null;
    const rulesSource = buildOrganizerRulesSource({
      tournament: { name: tournament.name, venue: tournament.venue, units: tournament.units },
      schedule,
      stages,
      teams,
      registration: rulesRecord?.registration ?? null,
      awardRule: rulesRecord?.awardRule ?? null,
    });
    const totalUnstartedMatches = matches.filter(
      (match) => match.status === 'pending' && match.scoreA === null && match.scoreB === null,
    ).length;

    const lockedMatchCount = activeSub === 'days' || activeSub === 'courts'
      ? (await loadScheduleEditFields(preparation.snapshot))?.filter(match => match.schedule_locked).length ?? 0
      : 0;

    return (
      <SettingsWorkspace
        tournamentId={id}
        activeSub={activeSub}
        revision={revision}
        tournamentName={tournament.name}
        tournamentVenue={tournament.venue}
        units={tournament.units}
        isPublished={tournament.isPublic || tournament.publishedAt !== null}
        publicSlug={tournament.publicSlug}
        days={schedule.days}
        nextDayDate={nextDayDate}
        courts={schedule.courts}
        unstartedMatchCount={totalUnstartedMatches}
        lockedMatchCount={lockedMatchCount}
        rulesState={rules ?? { ok: false }}
        intro={intro}
        rulesSource={rulesSource}
      />
    );
  }

  const divisionTeamCounts = Object.fromEntries(
    schedule.divisions.map((division) => [division.id, teams.filter((team) => team.divisionId === division.id).length]),
  );
  const formatSummaries = Object.fromEntries(schedule.divisions.flatMap((division) => {
    const formats = stages.filter((stage) => stage.divisionId === division.id)
      .sort((a, b) => a.stageOrder - b.stageOrder).map((stage) => stageFormatLabel(stage.format, stage.config.groupCount));
    return formats.length > 0 ? [[division.id, formats.join(' → ')]] : [];
  }));
  const stageDivision = new Map(stages.map((stage) => [stage.id, stage.divisionId]));
  const unstartedMatchCounts: Record<string, number> = {};
  const lockedMatchCounts: Record<string, number> = {};
  const lockedIds = new Set((await loadScheduleEditFields(preparation.snapshot))?.filter(row => row.schedule_locked).map(row => row.id));
  for (const match of matches) {
    const divisionId = stageDivision.get(match.stageId);
    if (divisionId && lockedIds.has(match.id)) lockedMatchCounts[divisionId] = (lockedMatchCounts[divisionId] ?? 0) + 1;
    if (divisionId && match.status === 'pending' && match.scoreA === null && match.scoreB === null) {
      unstartedMatchCounts[divisionId] = (unstartedMatchCounts[divisionId] ?? 0) + 1;
    }
  }

  return (
    <DivisionBoard
      tournamentId={id}
      revision={revision}
      courts={schedule.courts}
      days={schedule.days}
      divisions={schedule.divisions}
      teamCounts={divisionTeamCounts}
      formatSummaries={formatSummaries}
      unstartedMatchCounts={unstartedMatchCounts}
      lockedMatchCounts={lockedMatchCounts}
      selectedDivisionId={resolveSelectedDivisionId(schedule.divisions, query.d)}
      isPublished={tournament.isPublic}
    />
  );
}
