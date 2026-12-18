/** Authorised resolution shared by division-scoped owner pages. */

import 'server-only';

import { notFound } from 'next/navigation';

import {
  legacyDivisionSectionTarget,
  parseDivisionId,
  type DivisionSection,
} from '@/lib/divisions/routing';
import {
  loadTournamentRenderSnapshot,
  type TournamentRenderSnapshot,
} from '@/lib/organizer-flow-data';
import { requireUser } from '@/lib/supabase/auth';
import {
  type DivisionRosterTarget,
  type TournamentDetail,
} from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

export interface DivisionRouteContext {
  tournament: TournamentDetail;
  division: DivisionRosterTarget;
  divisions: DivisionRosterTarget[];
  snapshot: TournamentRenderSnapshot;
}

/**
 * Resolve an owner-only nested route without distinguishing invalid, absent,
 * cross-tournament, or non-owned identifiers.
 */
export async function resolveDivisionRoute(
  params: Promise<{ id: string; divisionId: string }>,
): Promise<DivisionRouteContext> {
  const user = await requireUser();
  const { id: rawTournamentId, divisionId: rawDivisionId } = await params;
  const tournamentId = parseTournamentId(rawTournamentId);
  const divisionId = parseDivisionId(rawDivisionId);

  if (tournamentId === null || divisionId === null) notFound();

  const snapshot = await loadTournamentRenderSnapshot(tournamentId, user.id);

  if (snapshot === null) notFound();

  const { tournament } = snapshot;
  const divisions = snapshot.schedule.divisions.map((entry) => ({
    id: entry.id,
    name: entry.name,
    divisionOrder: entry.divisionOrder,
    stageCount: snapshot.stages.filter((stage) => stage.divisionId === entry.id).length,
  }));
  const division = divisions.find((entry) => entry.id === divisionId);

  if (division === undefined) notFound();

  return { tournament, division, divisions, snapshot };
}

/** Read-only destination for the legacy owner roster URL. */
export async function resolveLegacyTeamsTarget(
  params: Promise<{ id: string }>,
): Promise<string> {
  return resolveLegacyDivisionSectionTarget(params, 'teams');
}

/** Read-only destination for the legacy owner bracket URL. */
export async function resolveLegacyBracketTarget(
  params: Promise<{ id: string }>,
): Promise<string> {
  return resolveLegacyDivisionSectionTarget(params, 'bracket');
}

/** Read-only destination for the legacy owner standings URL. */
export async function resolveLegacyStandingsTarget(
  params: Promise<{ id: string }>,
): Promise<string> {
  return resolveLegacyDivisionSectionTarget(params, 'standings');
}

/** Read-only destination for a legacy owner section URL. */
export async function resolveLegacyDivisionSectionTarget(
  params: Promise<{ id: string }>,
  section: DivisionSection,
): Promise<string> {
  const user = await requireUser();
  const { id: rawTournamentId } = await params;
  const tournamentId = parseTournamentId(rawTournamentId);

  if (tournamentId === null) notFound();

  const snapshot = await loadTournamentRenderSnapshot(tournamentId, user.id);

  if (snapshot === null) notFound();

  const { tournament } = snapshot;
  const divisions = snapshot.schedule.divisions.map((entry) => ({
    id: entry.id,
    name: entry.name,
    divisionOrder: entry.divisionOrder,
    stageCount: snapshot.stages.filter((stage) => stage.divisionId === entry.id).length,
  }));

  return legacyDivisionSectionTarget(tournament.id, divisions, section);
}
