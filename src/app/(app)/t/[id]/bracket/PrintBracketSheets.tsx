import { Fragment, type ReactNode } from 'react';
import type { MatchRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { formatEventDate } from '@/lib/tournaments/format';
import type { StageSection } from './model';
import { renderEliminationSheet } from './print/EliminationSheet';
import { renderGroupDoubleElimSheet } from './print/GroupDoubleElimSheet';
import { LegacyBracketSheets, PendingSheet } from './print/LegacySheet';
import { RRDiagramSheet } from './print/RRDiagramSheet';
import { renderRoundRobinSheet } from './print/RoundRobinSheet';
import { renderSwissSheet } from './print/SwissSheet';
import type { RoundRobinPrintDocument } from './print/print-documents';
import type { PrintSheetOutput, PrintSheetProps } from './print/types';

export { placementRankLabel, printedPlacementRanks } from './print/EliminationSheet';

export interface PrintBracketSheetsProps {
  sections: readonly StageSection[];
  matches: readonly MatchRecord[];
  teams: readonly Pick<TeamRecord, 'id' | 'name'>[];
  tournamentName: string;
  divisionName: string;
  venue: string | null;
  eventDates: readonly string[];
  roundRobinDocument?: RoundRobinPrintDocument;
}

type SheetContext = Omit<PrintSheetProps<StageSection['kind']>, 'section'>
  & Pick<PrintBracketSheetsProps, 'eventDates' | 'venue'>;

function renderSheet(
  section: StageSection, { eventDates, venue, ...context }: SheetContext, roundRobinDocument: RoundRobinPrintDocument,
): PrintSheetOutput {
  switch (section.kind) {
    case 'elimination': return renderEliminationSheet({ ...context, section, eventDates, venue });
    case 'group_double_elim': return renderGroupDoubleElimSheet({ ...context, section });
    case 'round_robin': return roundRobinDocument === 'blankDiagram'
      ? { legacy: false, content: <RRDiagramSheet key={section.stage.id} {...context} section={section} /> }
      : renderRoundRobinSheet({ ...context, section });
    case 'swiss': return renderSwissSheet({ ...context, section });
    case 'empty': return { legacy: true, content: <PendingSheet key={section.stage.id} {...context} section={section} /> };
  }
}

export function PrintBracketSheets({
  sections, matches, teams, tournamentName, divisionName, venue, eventDates, roundRobinDocument = 'crossTable',
}: PrintBracketSheetsProps) {
  const teamNames = new Map(teams.map(team => [team.id, team.name]));
  const eventMeta = [...new Set(eventDates.map(formatEventDate).filter((date): date is string => date !== null)), venue]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(' · ');

  // Preserve the shared legacy wrapper across adjacent sheets. New documents
  // sit outside it so they can measure content on screen.
  const runs: { key: string; legacy: boolean; contents: ReactNode[] }[] = [];
  for (const section of sections) {
    const { legacy, content } = renderSheet(section, {
      tournamentName, divisionName, eventMeta, eventDates, venue, teamNames,
      stageMatches: matches.filter(match => match.stageId === section.stage.id),
    }, roundRobinDocument);
    const previous = runs.at(-1);
    if (legacy && previous?.legacy) previous.contents.push(content);
    else runs.push({ key: section.stage.id, legacy, contents: [content] });
  }

  if (runs.length === 0) return <LegacyBracketSheets>{null}</LegacyBracketSheets>;

  return <>{runs.map(({ key, legacy, contents }) => legacy
    ? <LegacyBracketSheets key={key}>{contents}</LegacyBracketSheets>
    : <Fragment key={key}>{contents}</Fragment>)}</>;
}
