'use server';

import { readEventSchedule, readSchedulePolicy } from '@/lib/divisions/repository';
import { parseDivisionId } from '@/lib/divisions/routing';
import { cryptoRng } from '@/lib/stages/draw.server';
import { hasRecordedPlay } from '@/lib/stages/division-batch';
import type { BatchMode } from '@/lib/stages/generation-status';
import { LOCKED_GENERATION_ERROR, lockedMatchSource, planLockedDivisionBatch, projectedMatch, projectStageByes, type BlockingLockedMatch } from '@/lib/stages/locked-placement';
import { listCurrentDrawSnapshots, listStages, readScheduleRevision } from '@/lib/stages/repository';
import {
  authoriseScheduleAction,
  isScheduleRevision,
  listScheduleEditMatches,
  persistDivisionSchedulesV2,
  revalidateEditedSchedule,
  SCHEDULE_DRIFT_ERROR,
  SCHEDULE_NOT_FOUND_ERROR,
  SCHEDULE_SAVE_ERROR,
} from '@/lib/stages/schedule-edit-repository';
import { listTeams } from '@/lib/teams/repository';
import { describeActiveCourtOverlap, describeScheduleOverlap, matchRef } from '@/lib/stages/schedule';

import type { GenerateDivisionsState } from './stages/actions';

export interface GenerateDivisionsV2State extends GenerateDivisionsState {
  blockedLockedMatches: BlockingLockedMatch[];
  conflictMessages?: string[];
}

function failure(error: string, warnings: string[] = []): GenerateDivisionsV2State {
  return {
    error, warnings, savedAt: null, matchCount: 0, generatedDivisionIds: [],
    renumbered: false, unplaced: [], blockedLockedMatches: [],
  };
}

async function generate(form: FormData, mode: BatchMode, single: boolean): Promise<GenerateDivisionsV2State> {
  const auth = await authoriseScheduleAction(form);
  if (!auth.ok) return failure(auth.error);

  const onlyDivisionId = single ? parseDivisionId(form.get('divisionId'))?.toLowerCase() : undefined;
  if (single && onlyDivisionId === undefined) return failure(SCHEDULE_NOT_FOUND_ERROR);

  const rawRevision = form.get('expectedRevision');
  const expectedRevision = typeof rawRevision === 'string' && /^\d+$/.test(rawRevision) ? Number(rawRevision) : null;
  if (!isScheduleRevision(expectedRevision)) return failure(SCHEDULE_DRIFT_ERROR);

  const id = auth.detail.id;
  try {
    const before = await readScheduleRevision(id);
    const [stages, teams, schedule, drawSnapshots, matches, courtSharing] = await Promise.all([
      listStages(id), listTeams(id), readEventSchedule(id),
      listCurrentDrawSnapshots(id), listScheduleEditMatches(id), readSchedulePolicy(id),
    ]);
    const after = await readScheduleRevision(id);
    if (before !== after) return failure(SCHEDULE_DRIFT_ERROR);
    if (!isScheduleRevision(after)) return failure(SCHEDULE_SAVE_ERROR);
    if (after !== expectedRevision) return failure(SCHEDULE_DRIFT_ERROR);

    if (onlyDivisionId !== undefined && !schedule.divisions.some((division) => division.id === onlyDivisionId)) {
      return failure(SCHEDULE_NOT_FOUND_ERROR);
    }
    const plan = planLockedDivisionBatch({
      mode, onlyDivisionId, tournamentId: id, schedule: { ...schedule, courtSharing },
      teams, stages, matches, drawSnapshots, rng: cryptoRng,
    });
    if (!plan.ok) {
      if (plan.error === 'budget_exhausted') {
        return failure('無法在限定次數內排出賽程。請調整場地與時間後再產生。');
      }
      return {
        ...failure(plan.error), unplaced: plan.diagnostics?.unplaced ?? [],
        blockedLockedMatches: plan.blockedLockedMatches ?? [],
        ...(plan.conflictMessages && { conflictMessages: plan.conflictMessages }),
      };
    }

    const result = await persistDivisionSchedulesV2(id, after, plan.targetDivisionIds, plan.generated);
    if (!result.ok) {
      if (result.activeOverlap) {
        const storedByRef = new Map(matches.map((match) => [matchRef(match.stageId, match.matchKey), match]));
        const projectedByRef = new Map<string, ReturnType<typeof projectedMatch>>(storedByRef);
        for (const entry of plan.generated) {
          const byes = projectStageByes(entry, matches);
          for (const row of entry.rows) {
            const ref = matchRef(entry.stage.id, row.match_key);
            projectedByRef.set(ref, projectedMatch(entry, row, storedByRef.get(ref), 'v2', byes));
          }
        }
        const message = describeActiveCourtOverlap(result.activeOverlap, {
          stages, matches: [...projectedByRef.values()], resources: schedule, divisions: schedule.divisions,
          eventDate: schedule.days[0]?.date ?? null, teamNames: new Map(teams.map(({ id, name }) => [id, name])),
        });
        return { ...failure(message, plan.warnings), conflictMessages: [message] };
      }
      const overlap = result.overlap;
      if (overlap !== undefined) {
        const resolve = ({ stageId, matchKey, matchId }: typeof overlap.target) => {
          const stored = matches.find((match) => match.stageId === stageId && match.matchKey === matchKey
            && (matchId === undefined || match.id === matchId));
          const generated = plan.generated.find(({ stage }) => stage.id === stageId);
          const row = generated?.rows.find(({ match_key }) => match_key === matchKey);
          return row !== undefined && generated !== undefined
            ? projectedMatch(generated, row, stored, 'v2', projectStageByes(generated, matches)) : stored;
        };
        const first = resolve(overlap.target);
        const second = resolve(overlap.other);
        if (first !== undefined && second !== undefined) {
          const conflict = describeScheduleOverlap('court_overlap', first, second, {
            stages, resources: schedule, divisions: schedule.divisions,
            teamNames: new Map(teams.map(({ id, name }) => [id, name])),
          });
          const blockedLockedMatches = [first, second].flatMap((match): BlockingLockedMatch[] => {
            const stored = matches.find(({ id }) => id === match.id);
            const stage = stages.find(({ id }) => id === stored?.stageId);
            const division = schedule.divisions.find(({ id }) => id === stage?.divisionId);
            if (!stored || !division) return [];
            const inTarget = plan.targetDivisionIds.includes(division.id);
            if (inTarget && !stored.scheduleLocked && !hasRecordedPlay(stored)) return [];
            return [{ matchId: match.id, matchNo: match.matchNo, divisionId: division.id,
              divisionName: division.name, reason: '衝突', source: lockedMatchSource(stored, inTarget) }];
          });
          return { ...failure(conflict, plan.warnings), blockedLockedMatches, conflictMessages: [conflict] };
        }
      }
      const match = matches.find(match =>
        match.id === result.lockedMatchId && (match.scheduleLocked || hasRecordedPlay(match)));
      const stage = match === undefined ? undefined : stages.find(({ id }) => id === match.stageId);
      const division = schedule.divisions.find(({ id }) =>
        id === stage?.divisionId && plan.targetDivisionIds.includes(id));
      if (match !== undefined && division !== undefined) {
        return {
          ...failure(LOCKED_GENERATION_ERROR, plan.warnings),
          blockedLockedMatches: [{
            matchId: match.id, matchNo: match.matchNo, divisionId: division.id,
            divisionName: division.name, reason: '衝突', source: lockedMatchSource(match, true),
          }],
        };
      }
      return failure(result.error, plan.warnings);
    }

    revalidateEditedSchedule(id, schedule.divisions);
    return {
      error: null, savedAt: Date.now(), warnings: plan.warnings,
      matchCount: plan.generated.reduce((count, { rows }) => count + rows.length, 0),
      generatedDivisionIds: plan.targetDivisionIds, renumbered: false, unplaced: [], blockedLockedMatches: [],
    };
  } catch {
    return failure(SCHEDULE_SAVE_ERROR);
  }
}

export async function generateAllDivisionsV2(_previous: GenerateDivisionsV2State, form: FormData) {
  return generate(form, 'ready', false);
}

export async function regenerateAllDivisionsV2(_previous: GenerateDivisionsV2State, form: FormData) {
  return generate(form, 'all', false);
}

export async function generateOneDivisionV2(_previous: GenerateDivisionsV2State, form: FormData) {
  return generate(form, 'ready', true);
}
