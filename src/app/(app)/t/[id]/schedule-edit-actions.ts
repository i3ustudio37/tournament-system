'use server';

import { readEventSchedule, readSchedulePolicy } from '@/lib/divisions/repository';
import { listMatchCalls } from '@/lib/calls/repository';
import { eventTimestamp } from '@/lib/stages/mapping';
import { canReceivePlacement, inputOf, integer, RETRY_ERRORS, type EditKind } from '@/lib/stages/schedule-edit-input';
import type { ScheduleDraftConflictDisplay } from '@/lib/stages/schedule-draft-model';
import { listStages, readScheduleRevision } from '@/lib/stages/repository';
import { isRenumberableMatch } from '@/lib/stages/retained-matches';
import { assessManualSchedule, describeActiveCourtOverlap, describeScheduleOverlap, findScheduleConflicts, matchRef,
  type ConflictContext, type ScheduleConfirmation } from '@/lib/stages/schedule';
import {
  authoriseScheduleAction,
  callScheduleRpc,
  isScheduleRevision,
  listScheduleEditMatches,
  readScheduleEditReply,
  requireWarningConfirmation,
  revalidateEditedSchedule,
  SCHEDULE_NOT_FOUND_ERROR,
} from '@/lib/stages/schedule-edit-repository';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';

export interface ScheduleEditState extends Partial<ScheduleConfirmation> {
  error: string | null;
  conflicts: string[];
  savedAt: number | null;
  revision?: number;
  changedCount?: number;
  draftVersion?: number;
  ready?: true;
  refresh?: true;
  draftConflicts?: ScheduleDraftConflictDisplay[];
}

const DRIFT_ERROR = '無法編輯賽程，資料已更新，請重新整理後再試一次。';
const PUBLISHED_ERROR = '無法編輯賽程，這場賽事已發布。';
const LOCKED_MOVE_ERROR = '無法移動已鎖定的場次。';
const LOCKED_SWAP_ERROR = '無法對調已鎖定的場次。';
const DISABLED_COURT_ERROR = '無法移動場次，所選場地已停用。';

function failure(error: string): ScheduleEditState {
  return { error, conflicts: [], savedAt: null };
}

function errorFor(kind: EditKind, code: string): string {
  switch (code) {
    case 'not_found':
    case 'not_owner': return SCHEDULE_NOT_FOUND_ERROR;
    case 'stale_revision': return DRIFT_ERROR;
    case 'tournament_published': return PUBLISHED_ERROR;
    case 'schedule_locked': return kind === 'swap' ? LOCKED_SWAP_ERROR : LOCKED_MOVE_ERROR;
    case 'court_disabled': return DISABLED_COURT_ERROR;
    default: return RETRY_ERRORS[kind];
  }
}

async function edit(kind: EditKind, rawForm: FormData): Promise<ScheduleEditState> {
  const auth = await authoriseScheduleAction(rawForm);
  if (!auth.ok) return failure(auth.error);
  const { detail: { id }, ownerId, form } = auth;
  const input = inputOf(kind, form);
  const expected = integer(form.get('expectedRevision'));
  if (input === null || !isScheduleRevision(expected)) return failure(RETRY_ERRORS[kind]);

  try {
    const before = await readScheduleRevision(id);
    const needsMatchNames = input.kind !== 'renumber';
    const [detail, schedule, matches, stages, teams, courtSharing, calls] = await Promise.all([
      getTournamentDetail(id, ownerId), readEventSchedule(id),
      input.kind === 'renumber' ? [] : listScheduleEditMatches(id),
      needsMatchNames ? listStages(id) : [], needsMatchNames ? listTeams(id) : [], readSchedulePolicy(id),
      input.kind === 'move' || input.kind === 'swap' ? listMatchCalls(id) : [],
    ]);
    const after = await readScheduleRevision(id);
    if (before !== after || after !== expected) return failure(DRIFT_ERROR);
    if (detail === null) return failure(SCHEDULE_NOT_FOUND_ERROR);
    if (detail.publishedAt !== null) return failure(PUBLISHED_ERROR);
    const common = { p_tournament_id: id, p_expected_revision: after };

    const matchById = new Map(matches.map((match) => [match.id, match]));
    const teamNames = new Map(teams.map((team) => [team.id, team.name]));
    let context: ConflictContext = {
      stages, matches, resources: { ...schedule, courtSharing }, divisions: schedule.divisions,
      eventDate: schedule.days[0]?.date ?? null, teamNames,
    };
    const write = async () => {
      if (input.kind === 'renumber') {
        const name = 'renumber_matches_by_time_v1';
        return readScheduleEditReply(await callScheduleRpc(name, common), name, after);
      }
      if (input.kind === 'locks') {
        const chosen = input.matchIds.map((id) => matchById.get(id));
        if (chosen.some((match) => match === undefined)) return { ok: false, code: 'not_found' } as const;
        if (input.locked && chosen.some((match) => match?.courtNo == null || match.scheduledAt === null)) {
          return { ok: false, code: 'invalid_payload' } as const;
        }
        const locking = new Set(chosen.flatMap((match) => match && !match.scheduleLocked && input.locked
          ? [matchRef(match.stageId, match.matchKey)] : []));
        if (locking.size !== 0) {
          const { warnings } = assessManualSchedule(context, { refs: locking, teamBufferOnly: true });
          const conflicts = findScheduleConflicts(context, { includeCourtBuffer: true })
            .filter(({ kind, refs }) => (kind === 'court_double_booked' || kind === 'team_double_booked')
              && refs.some((ref) => locking.has(ref)));
          if (conflicts.length) return { hard: '無法鎖定所選場次', warnings, conflicts: conflicts.map(({ message }) => message) };
          const confirmation = requireWarningConfirmation(id, after, input, warnings, form.get('warningKey'));
          if (confirmation) return { confirmation };
        }
        const name = 'set_match_locks_v1';
        return readScheduleEditReply(await callScheduleRpc(name, {
          ...common, p_match_ids: chosen.map((match) => match!.id), p_locked: input.locked,
        }), name, after);
      }

      const a = matchById.get(input.kind === 'move' ? input.matchId : input.matchA);
      const b = input.kind === 'swap' ? matchById.get(input.matchB) : undefined;
      const stage = stages.find(({ id }) => id === a?.stageId);
      const otherStage = stages.find(({ id }) => id === b?.stageId);
      if (a === undefined || stage === undefined
        || (input.kind === 'swap' && (b === undefined || otherStage === undefined))) {
        return { ok: false, code: 'not_found' } as const;
      }
      if (a.scheduleLocked || b?.scheduleLocked) return { ok: false, code: 'schedule_locked' } as const;
      if (!isRenumberableMatch(a) || (b !== undefined && !isRenumberableMatch(b))) {
        return { ok: false, code: 'invalid_payload' } as const;
      }

      const day = input.kind === 'move' ? schedule.days.find(({ id }) => id === input.dayId) : undefined;
      if (input.kind === 'move' && day === undefined) return { ok: false, code: 'not_found' } as const;
      const destination = input.kind === 'move'
        ? { courtNo: input.courtNo, scheduledAt: eventTimestamp(day!.date, input.minute) }
        : { courtNo: b!.courtNo, scheduledAt: b!.scheduledAt };
      if (destination.courtNo === null || destination.scheduledAt === null
        || !canReceivePlacement(schedule, stage.divisionId, destination.courtNo, destination.scheduledAt)
        || (otherStage !== undefined && !canReceivePlacement(schedule, otherStage.divisionId, a.courtNo, a.scheduledAt))) {
        return { ok: false, code: 'invalid_payload' } as const;
      }

      const refs = new Set<string>();
      if (a.courtNo !== destination.courtNo || Date.parse(a.scheduledAt ?? '') !== Date.parse(destination.scheduledAt)) {
        refs.add(matchRef(a.stageId, a.matchKey));
        if (b !== undefined) refs.add(matchRef(b.stageId, b.matchKey));
      }
      context = { ...context, matches: matches.map((match) => match.id === a.id ? { ...match, ...destination }
        : match.id === b?.id ? { ...match, courtNo: a.courtNo, scheduledAt: a.scheduledAt } : match) };
      if (refs.size !== 0) {
        const { warnings, hard } = assessManualSchedule(context, { refs, calledIds: new Set(calls.map(({ matchId }) => matchId)) });
        if (hard.length) return { hard: hard[0].message, warnings };
        const confirmation = requireWarningConfirmation(id, after, input, warnings, form.get('warningKey'));
        if (confirmation) return { confirmation };
      }

      if (input.kind === 'swap') {
        const name = 'swap_matches_v1';
        return readScheduleEditReply(await callScheduleRpc(name, {
          ...common, p_match_a: a.id, p_match_b: b!.id,
        }), name, after);
      }

      const name = 'adjust_match_v1';
      return readScheduleEditReply(await callScheduleRpc(name, {
        ...common, p_match_id: a.id, p_division_id: stage.divisionId,
        p_court_no: destination.courtNo, p_scheduled_at: destination.scheduledAt, p_exact_time: a.exactTime,
      }), name, after);
    };
    const result = await write();
    if ('hard' in result && result.hard !== undefined) {
      return { ...failure(result.hard), conflicts: result.conflicts ?? [], warnings: result.warnings };
    }
    if ('confirmation' in result && result.confirmation !== undefined) {
      return { ...result.confirmation, error: null, conflicts: result.confirmation.warnings.map(({ message }) => message), savedAt: null };
    }
    if (!result.ok) {
      if ('activeOverlap' in result && result.activeOverlap !== undefined) {
        return failure(describeActiveCourtOverlap(result.activeOverlap, context));
      }
      if ('overlap' in result && result.overlap !== undefined) {
        const { matchId, otherMatchId, kind: collision, teamId } = result.overlap;
        const first = matchById.get(matchId);
        const second = matchById.get(otherMatchId);
        if (first !== undefined && second !== undefined) {
          const message = describeScheduleOverlap(
            collision, first, second, { stages, divisions: schedule.divisions, resources: schedule, teamNames }, teamId,
          );
          return { ...failure('無法鎖定所選場次'), conflicts: [message] };
        }
      }
      return failure(errorFor(kind, result.code));
    }

    revalidateEditedSchedule(id, schedule.divisions);
    return { error: null, conflicts: [], savedAt: Date.now(), revision: result.revision, changedCount: result.changedCount };
  } catch {
    return failure(RETRY_ERRORS[kind]);
  }
}

export async function moveMatch(_previous: ScheduleEditState, form: FormData) {
  return edit('move', form);
}

export async function swapMatches(_previous: ScheduleEditState, form: FormData) {
  return edit('swap', form);
}

export async function setMatchLocks(_previous: ScheduleEditState, form: FormData) {
  return edit('locks', form);
}

export async function renumberByTime(_previous: ScheduleEditState, form: FormData) {
  return edit('renumber', form);
}
