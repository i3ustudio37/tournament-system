'use server';

import { revalidatePath } from 'next/cache';

import { readEventSchedule, readSchedulePolicy } from '@/lib/divisions/repository';
import {
  divisionBracketPath,
  divisionStagesPath,
  divisionStandingsPath,
  parseDivisionId,
} from '@/lib/divisions/routing';
import { planDivisionBatch } from '@/lib/stages/division-batch';
import { cryptoRng } from '@/lib/stages/draw.server';
import {
  listCurrentDrawSnapshots,
  listScoredMatches,
  listStages,
  persistDivisionSchedulesAtomically,
  readScheduleRevision,
} from '@/lib/stages/repository';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listTeams, type TournamentDetail } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

import type { GenerateDivisionsState } from './stages/actions';
export type { GenerateDivisionsState } from './stages/actions';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '儲存失敗，請稍後再試一次。';
const SCHEDULE_DRIFT_ERROR = '賽程資源剛被其他分頁更新，請重新整理後再產生。';

async function authoriseTournamentForGeneration(
  formData: FormData,
): Promise<{ ok: true; detail: TournamentDetail } | { ok: false; error: string }> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  if (tournamentId === null) return { ok: false, error: NOT_FOUND_ERROR };

  let detail: TournamentDetail | null;
  try {
    detail = await getTournamentDetail(tournamentId, user.id);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
  return detail === null ? { ok: false, error: NOT_FOUND_ERROR } : { ok: true, detail };
}

function divisionsFailure(error: string, warnings: string[] = []): GenerateDivisionsState {
  return {
    error,
    savedAt: null,
    warnings,
    matchCount: 0,
    generatedDivisionIds: [],
    renumbered: false,
    unplaced: [],
  };
}

/** Every division's match numbers can change. */
function revalidateGeneratedSchedule(
  id: string,
  divisions: readonly { id: string }[],
): void {
  for (const division of divisions) {
    revalidatePath(divisionStagesPath(id, division.id));
    revalidatePath(divisionBracketPath(id, division.id));
    revalidatePath(divisionStandingsPath(id, division.id));
  }

  revalidatePath(`/t/${id}/stages`);
  revalidatePath(`/t/${id}`);
  revalidatePath('/');
  revalidatePath(`/t/${id}/schedule`);
  revalidatePath(`/t/${id}/bracket`);
  revalidatePath(`/t/${id}/standings`);
  revalidatePath(`/t/${id}/summary`);
}

export async function generateOneDivisionSchedule(
  _previousState: GenerateDivisionsState,
  formData: FormData,
): Promise<GenerateDivisionsState> {
  const auth = await authoriseTournamentForGeneration(formData);

  if (!auth.ok) return divisionsFailure(auth.error);

  const onlyDivisionId = parseDivisionId(formData.get('divisionId'))?.toLowerCase();
  if (onlyDivisionId === undefined) return divisionsFailure(NOT_FOUND_ERROR);

  let revisionBefore: number;
  let revisionAfter: number;
  let stages: Awaited<ReturnType<typeof listStages>>;
  let teams: Awaited<ReturnType<typeof listTeams>>;
  let schedule: Awaited<ReturnType<typeof readEventSchedule>>;
  let drawSnapshots: Awaited<ReturnType<typeof listCurrentDrawSnapshots>>;
  let existingMatches: Awaited<ReturnType<typeof listScoredMatches>>;
  try {
    revisionBefore = await readScheduleRevision(auth.detail.id);
    let courtSharing: Awaited<ReturnType<typeof readSchedulePolicy>>;
    [stages, teams, schedule, drawSnapshots, existingMatches, courtSharing] = await Promise.all([
      listStages(auth.detail.id),
      listTeams(auth.detail.id),
      readEventSchedule(auth.detail.id),
      listCurrentDrawSnapshots(auth.detail.id),
      listScoredMatches(auth.detail.id),
      readSchedulePolicy(auth.detail.id),
    ]);
    schedule = { ...schedule, courtSharing };
    revisionAfter = await readScheduleRevision(auth.detail.id);
  } catch {
    return divisionsFailure(GENERIC_ERROR);
  }

  if (revisionBefore !== revisionAfter) return divisionsFailure(SCHEDULE_DRIFT_ERROR);

  let plan: ReturnType<typeof planDivisionBatch>;
  try {
    plan = planDivisionBatch({
      mode: 'ready',
      onlyDivisionId,
      tournamentId: auth.detail.id,
      schedule,
      teams,
      stages,
      matches: existingMatches,
      drawSnapshots,
      rng: cryptoRng,
    });
  } catch {
    return divisionsFailure(GENERIC_ERROR);
  }

  if (!plan.ok) {
    return {
      ...divisionsFailure(plan.error),
      unplaced: plan.diagnostics?.unplaced
        .map(({ divisionId, divisionName, unplaced, reasons, rounds }) =>
          ({ divisionId, divisionName, unplaced, reasons, rounds })) ?? [],
    };
  }

  const result = await persistDivisionSchedulesAtomically(
    auth.detail.id,
    revisionAfter,
    plan.targetDivisionIds,
    plan.generated,
    plan.renumber,
  );

  if (!result.ok) return divisionsFailure(result.error, plan.warnings);

  revalidateGeneratedSchedule(auth.detail.id, schedule.divisions);

  return {
    error: null,
    savedAt: Date.now(),
    warnings: plan.warnings,
    matchCount: plan.matchCount,
    generatedDivisionIds: plan.targetDivisionIds,
    renumbered: plan.retained.length > 0 || plan.renumber.length > 0,
    unplaced: [],
  };
}
