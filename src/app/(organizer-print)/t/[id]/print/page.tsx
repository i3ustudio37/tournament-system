import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { loadTournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import { organizerPrintTitle } from '@/lib/print/organizer-print';
import { listStageEntriesForDivision } from '@/lib/stages/repository';
import { buildScheduleInspection, parseScheduleView } from '@/lib/stages/schedule-view-model';
import { requireUser } from '@/lib/supabase/auth';
import { posterSubtitle } from '@/lib/tournaments/publication-stats';
import { parseTournamentId } from '@/lib/tournaments/validate';
import { PrintBracketSheets } from '@/app/(app)/t/[id]/bracket/PrintBracketSheets';
import { buildBracketPrint } from '@/app/(app)/t/[id]/bracket/print/build-bracket-print';
import { ROUND_ROBIN_BLANK_DIAGRAM_ENABLED, roundRobinPrintKinds } from '@/app/(app)/t/[id]/bracket/print/print-documents';
import { PosterSheet } from '@/app/(app)/t/[id]/publish/poster/PosterSheet';
import { ScheduleInspectionPrint } from '@/app/(app)/t/[id]/schedule-step/InspectionPrint';
import { PrintRosterSheet } from '@/app/(app)/t/[id]/teams/PrintRosterSheet';
import { PrintFrameReady } from './PrintFrameReady';
import styles from './BatchPrint.module.css';
import '@/app/(app)/t/[id]/publish/poster/poster.css';

export const metadata: Metadata = { title: '列印', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

function selectedValues(value: string | string[] | undefined) {
  return new Set(Array.isArray(value) ? value : value ? [value] : []);
}

export default async function OrganizerPrintPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Partial<Record<'kind' | 'division' | 'day' | 'stage' | 'crossTable' | 'blankDiagram', string | string[]>>>;
}) {
  const [user, { id: rawId }, query] = await Promise.all([requireUser(), params, searchParams]);
  const id = parseTournamentId(rawId);
  const { kind } = query;
  if (id === null || (kind !== 'schedule' && kind !== 'bracket' && kind !== 'roster' && kind !== 'poster')) notFound();

  const snapshot = await loadTournamentRenderSnapshot(id, user.id);
  if (!snapshot) notFound();
  const { tournament, schedule, teams, stages, matches } = snapshot;
  const eventDates = schedule.days.map(day => day.date);

  if (kind === 'poster') {
    if (!tournament.isPublic) notFound();
    return <PrintFrameReady title={organizerPrintTitle(kind)}><PosterSheet tournamentId={id} name={tournament.name} slug={tournament.publicSlug}
      subtitle={posterSubtitle(eventDates, tournament.venue)} /></PrintFrameReady>;
  }

  const ids = selectedValues(query.division);
  const divisions = schedule.divisions.filter(division => ids.has(division.id));
  if (divisions.length === 0 || divisions.length !== ids.size) notFound();

  const days = selectedValues(query.day);
  if (kind === 'schedule' && (days.size === 0 || [...days].some(date => !eventDates.includes(date)))) notFound();
  const stageNames = selectedValues(query.stage);
  const documentIds = {
    crossTable: selectedValues(query.crossTable),
    blankDiagram: selectedValues(query.blankDiagram),
  };
  const bracketDivisions = kind === 'bracket' ? divisions.flatMap(division => {
    const documents = ROUND_ROBIN_BLANK_DIAGRAM_ENABLED
      ? roundRobinPrintKinds.filter(document => documentIds[document].has(division.id))
      : roundRobinPrintKinds.slice(0, 1);
    const stageIds = new Set(stages.filter(stage => stage.divisionId === division.id && stageNames.has(stage.name)
      && (stage.format !== 'round_robin' || documents.length > 0)).map(({ id }) => id));
    return stageIds.size ? [{ division, documents, stageIds }] : [];
  }) : [];
  if (kind === 'bracket' && bracketDivisions.length === 0) notFound();

  if (kind === 'bracket') {
    const now = new Date();
    const sheets = await Promise.all(bracketDivisions.map(async ({ division, documents, stageIds }) => {
      const entries = await listStageEntriesForDivision(id, division.id);
      const print = buildBracketPrint({
        division, stages, matches, teams, entries, now,
        tournamentName: tournament.name, venue: tournament.venue, eventDates,
      });
      return <div key={division.id} className={styles.division}>
        {print.sections.filter(({ stage }) => stageIds.has(stage.id)).flatMap(section =>
          (section.kind === 'round_robin' ? documents : roundRobinPrintKinds.slice(0, 1)).map(document =>
            <div key={`${section.stage.id}:${document}`} className={styles.stage}>
              <PrintBracketSheets {...print} sections={[section]} roundRobinDocument={document} />
            </div>))}
      </div>;
    }));
    return <PrintFrameReady className={styles.batch} title={organizerPrintTitle(kind, bracketDivisions.map(({ division }) => division))}>
      {sheets}
    </PrintFrameReady>;
  }

  const scheduleInput = { stages, matches, resources: schedule, teamNames: new Map(teams.map(team => [team.id, team.name])) };
  return <PrintFrameReady className={styles.batch} title={organizerPrintTitle(kind, divisions)}>
    {divisions.map(division => {
      let sheets;
      if (kind === 'schedule') {
        const view = parseScheduleView({ view: 'list', d: String(division.divisionOrder) }, schedule.divisions, schedule.days, stages);
        const data = buildScheduleInspection(scheduleInput, view.selection);
        sheets = <ScheduleInspectionPrint schedule={schedule} eventName={tournament.name} venue={tournament.venue}
          query={view} data={data} dates={days.size < eventDates.length ? days : undefined} />;
      } else {
        sheets = <PrintRosterSheet tournamentName={tournament.name} divisionName={division.name}
          teams={teams.filter(team => team.divisionId === division.id)} />;
      }
      return <div key={division.id} className={styles.division}>{sheets}</div>;
    })}
  </PrintFrameReady>;
}
