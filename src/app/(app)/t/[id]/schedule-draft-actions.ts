'use server';

import { revalidatePath } from 'next/cache';
import { listMatchCalls } from '@/lib/calls/repository';
import { readEventSchedule, readSchedulePolicy } from '@/lib/divisions/repository';
import { LIMITS, formatClock, parseClock } from '@/lib/stages/config';
import {
  effectiveScheduleMatch, hasDraftNumberChange, type DraftPlacement, type ScheduleDraftConflict, type ScheduleDraftRow,
} from '@/lib/stages/schedule-draft-model';
import {
  callScheduleDraftRpc, listScheduleDraftRows, readScheduleDraftVersion,
  type DraftFailure, type ScheduleDraftChange,
} from '@/lib/stages/schedule-draft-repository';
import { canReceivePlacement, inputOf, integer, MATCH_LOCK_LIMIT, RETRY_ERRORS, uuid } from '@/lib/stages/schedule-edit-input';
import type { ScheduleEditMatch } from '@/lib/stages/locked-placement';
import { calendarDateFromTimestamp, eventTimestamp } from '@/lib/stages/mapping';
import { listStages, readScheduleRevision } from '@/lib/stages/repository';
import { isRenumberableMatch } from '@/lib/stages/retained-matches';
import {
  assessManualSchedule, describeActiveCourtOverlap, eventMinute, findScheduleConflicts, matchRef,
  type ConflictContext, type ScheduleConfirmation,
} from '@/lib/stages/schedule';
import {
  authoriseScheduleAction, isScheduleRevision, listScheduleEditMatches,
  requireWarningConfirmation, revalidateEditedSchedule, SCHEDULE_NOT_FOUND_ERROR,
} from '@/lib/stages/schedule-edit-repository';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import { hasPublishedAdjustmentStatus } from './schedule/placement';
import type { ScheduleEditState } from './schedule-edit-actions';

const draftRetryErrors = {
  move: RETRY_ERRORS.move,
  swap: RETRY_ERRORS.swap,
  locks: RETRY_ERRORS.locks,
  renumber: RETRY_ERRORS.renumber,
  apply: '無法套用草稿，請重新整理後再試一次。',
  discard: '無法捨棄草稿，請重新整理後再試一次。',
  remove: '無法從草稿移除，請重新整理後再試一次。',
};
type DraftKind = keyof typeof draftRetryErrors;
type SaveKind = 'move' | 'swap' | 'locks';

const notMovable = '無法調整已叫場、已開始或已有比分的比賽。';

function failure(error: string | null, refresh = false): ScheduleEditState {
  return { error, conflicts: [], savedAt: null, ...(refresh && { refresh: true }) };
}

function errorFor(kind: DraftKind, code: DraftFailure['code']): ScheduleEditState {
  switch (code) {
    case 'stale_revision': return failure('賽程已更新，請再按一次套用。', true);
    case 'stale_draft': return failure('草稿已在其他視窗變更，請再操作一次。', true);
    case 'stale_match': return failure('賽程已更新，請再操作一次。', true);
    case 'schedule_locked': return failure('無法移動已鎖定的場次。');
    case 'tournament_not_published': return failure('無法調整尚未發布的賽事。', true);
    case 'not_found': return failure(SCHEDULE_NOT_FOUND_ERROR, true);
    case 'empty_draft': return failure(null, true);
    default: return failure(draftRetryErrors[kind], true);
  }
}

function confirmedState(confirmation: ScheduleConfirmation): ScheduleEditState {
  return { ...confirmation, error: null, conflicts: confirmation.warnings.map(({ message }) => message), savedAt: null };
}

function draftSaved(tournamentId: string, version: number): ScheduleEditState {
  revalidatePath(`/t/${tournamentId}`);
  return { error: null, conflicts: [], savedAt: Date.now(), draftVersion: version };
}

function readExpectation(form: FormData, prefix: string) {
  const dayId = uuid(form.get(`${prefix}DayId`));
  const courtNo = integer(form.get(`${prefix}CourtNo`));
  const startTime = form.get(`${prefix}StartTime`);
  const minute = parseClock(startTime);
  const locked = form.get(`${prefix}Locked`);
  if (dayId === undefined || courtNo === undefined || courtNo < LIMITS.courts.min || courtNo > LIMITS.courts.max
    || minute === null || minute < 0 || minute >= 1440 || startTime !== formatClock(minute)
    || (locked !== 'true' && locked !== 'false')) return null;
  return { dayId, courtNo, minute, locked: locked === 'true' };
}

function matchesExpectation(
  match: ScheduleEditMatch,
  days: ConflictContext['resources']['days'],
  expected: NonNullable<ReturnType<typeof readExpectation>>,
) {
  if (match.courtNo !== expected.courtNo || match.scheduleLocked !== expected.locked
    || match.scheduledAt === null || !Number.isFinite(Date.parse(match.scheduledAt))) return false;
  const date = calendarDateFromTimestamp(match.scheduledAt);
  return days.find((day) => day.date === date)?.id === expected.dayId && eventMinute(match.scheduledAt, date) === expected.minute;
}

function placementOf(match: ScheduleEditMatch): DraftPlacement | null {
  return match.courtNo === null || match.scheduledAt === null ? null
    : { courtNo: match.courtNo, scheduledAt: match.scheduledAt, scheduleLocked: match.scheduleLocked };
}

function change(matchId: string, expected: DraftPlacement, target: DraftPlacement): ScheduleDraftChange {
  return {
    match_id: matchId, court_no: target.courtNo, scheduled_at: target.scheduledAt, schedule_locked: target.scheduleLocked,
    expected_court_no: expected.courtNo, expected_scheduled_at: expected.scheduledAt, expected_schedule_locked: expected.scheduleLocked,
  };
}

function placementChanged(a: DraftPlacement, b: DraftPlacement) {
  return a.courtNo !== b.courtNo || Date.parse(a.scheduledAt) !== Date.parse(b.scheduledAt);
}

async function loadDraftSnapshot(id: string, ownerId: string, includeCalls: boolean) {
  const before = await readScheduleDraftVersion(id);
  const [detail, schedule, matches, stages, teams, courtSharing, calls, rows] = await Promise.all([
    getTournamentDetail(id, ownerId), readEventSchedule(id), listScheduleEditMatches(id),
    listStages(id), listTeams(id), readSchedulePolicy(id), includeCalls ? listMatchCalls(id) : [], listScheduleDraftRows(id),
  ]);
  const after = await readScheduleDraftVersion(id);
  const byId = new Map(rows.map((row) => [row.match_id, row]));
  const calledIds = new Set(calls.map(({ matchId }) => matchId));
  const effective = matches.map((match) => effectiveScheduleMatch(match, byId.get(match.id), calledIds.has(match.id)));
  const context: ConflictContext = {
    stages, matches: effective, resources: { ...schedule, courtSharing }, divisions: schedule.divisions,
    eventDate: schedule.days[0]?.date ?? null, teamNames: new Map(teams.map((team) => [team.id, team.name])),
  };
  return { before, after, detail, schedule, live: matches, rows, effective, context, calledIds };
}

function canMove(match: ScheduleEditMatch, calledIds: ReadonlySet<string>) {
  return isRenumberableMatch(match) && hasPublishedAdjustmentStatus(match, calledIds.has(match.id));
}

async function save(kind: SaveKind, rawForm: FormData): Promise<ScheduleEditState> {
  const auth = await authoriseScheduleAction(rawForm);
  if (!auth.ok) return auth.error === SCHEDULE_NOT_FOUND_ERROR ? errorFor(kind, 'not_found') : errorFor(kind, 'unknown');
  const { detail: { id }, ownerId, form } = auth;
  const input = inputOf(kind, form);
  const version = integer(form.get('expectedDraftVersion'));
  if (input === null || input.kind === 'renumber' || !isScheduleRevision(version)) return errorFor(kind, 'invalid_payload');
  const expectedA = input.kind === 'locks' ? null : readExpectation(form, input.kind === 'move' ? 'expected' : 'expectedA');
  const expectedB = input.kind === 'swap' ? readExpectation(form, 'expectedB') : null;
  if ((input.kind !== 'locks' && expectedA === null) || (input.kind === 'swap' && expectedB === null)) {
    return errorFor(kind, 'invalid_payload');
  }

  try {
    const snapshot = await loadDraftSnapshot(id, ownerId, input.kind !== 'locks');
    const { before, after, detail, schedule, effective, context, calledIds } = snapshot;
    if (detail === null) return errorFor(kind, 'not_found');
    if (detail.publishedAt === null && !detail.isPublic) return errorFor(kind, 'tournament_not_published');
    if (before !== after || after !== version) return errorFor(kind, 'stale_draft');
    const matchById = new Map(effective.map((match) => [match.id, match]));
    const warningKey = form.get('warningKey');
    const confirm = (warnings: ScheduleConfirmation['warnings']) =>
      requireWarningConfirmation(id, version, ['draft', input], warnings, warningKey);
    let changes: ScheduleDraftChange[];

    if (input.kind === 'locks') {
      changes = [];
      const locking = new Set<string>();
      for (const matchId of input.matchIds) {
        const match = matchById.get(matchId);
        if (!match) return errorFor(kind, 'not_found');
        const placement = placementOf(match);
        if (!placement) return errorFor(kind, 'invalid_payload');
        if (input.locked && !match.scheduleLocked) locking.add(matchRef(match.stageId, match.matchKey));
        changes.push(change(matchId, placement, { ...placement, scheduleLocked: input.locked }));
      }
      if (locking.size > 0) {
        const { warnings } = assessManualSchedule(context, { refs: locking, teamBufferOnly: true });
        const conflicts = findScheduleConflicts(context, { includeCourtBuffer: true })
          .filter(({ kind, refs }) => (kind === 'court_double_booked' || kind === 'team_double_booked')
            && refs.some((ref) => locking.has(ref)));
        if (conflicts.length) return {
          ...failure('無法鎖定所選場次'), warnings, conflicts: conflicts.map(({ message }) => message),
        };
        const confirmation = confirm(warnings);
        if (confirmation) return confirmedState(confirmation);
      }
    } else {
      const a = matchById.get(input.kind === 'move' ? input.matchId : input.matchA);
      const b = input.kind === 'swap' ? matchById.get(input.matchB) : undefined;
      const stageA = context.stages.find(({ id }) => id === a?.stageId);
      const stageB = context.stages.find(({ id }) => id === b?.stageId);
      if (!a || !stageA || (input.kind === 'swap' && (!b || !stageB))) return errorFor(kind, 'not_found');
      if (!expectedA || !matchesExpectation(a, schedule.days, expectedA)
        || (b && (!expectedB || !matchesExpectation(b, schedule.days, expectedB)))) return errorFor(kind, 'stale_match');
      if (a.scheduleLocked || b?.scheduleLocked) return errorFor(kind, 'schedule_locked');
      if (!canMove(a, calledIds) || (b && !canMove(b, calledIds))) return failure(notMovable);
      const positionA = placementOf(a)!;
      const day = input.kind === 'move' ? schedule.days.find(({ id }) => id === input.dayId) : undefined;
      if (input.kind === 'move' && !day) return errorFor(kind, 'not_found');
      const positionB = b ? placementOf(b)! : null;
      const target = positionB ?? (input.kind === 'move' && day
        ? { ...positionA, courtNo: input.courtNo, scheduledAt: eventTimestamp(day.date, input.minute) } : null);
      if (!target || !canReceivePlacement(schedule, stageA.divisionId, target.courtNo, target.scheduledAt)
        || (stageB && !canReceivePlacement(schedule, stageB.divisionId, positionA.courtNo, positionA.scheduledAt))) {
        return errorFor(kind, 'invalid_payload');
      }
      if (placementChanged(positionA, target)) {
        const refs = new Set([matchRef(a.stageId, a.matchKey)]);
        if (b) refs.add(matchRef(b.stageId, b.matchKey));
        const matches = effective.map((match) => match.id === a.id ? { ...match, ...target }
          : match.id === b?.id ? { ...match, ...positionA } : match);
        const { warnings, hard } = assessManualSchedule({ ...context, matches }, { refs, calledIds });
        if (hard.length) return { ...failure(hard[0].message), warnings };
        const confirmation = confirm(warnings);
        if (confirmation) return confirmedState(confirmation);
      }
      changes = [change(a.id, positionA, target)];
      if (b && positionB) changes.push(change(b.id, positionB, positionA));
    }

    const result = await callScheduleDraftRpc('save_schedule_draft_v1', {
      p_tournament_id: id, p_expected_version: version, p_changes: changes,
    });
    if (!result.ok) return result.code === 'court_overlap_active'
      ? failure(describeActiveCourtOverlap(result.activeOverlap, context)) : errorFor(kind, result.code);
    return draftSaved(id, result.version);
  } catch {
    return errorFor(kind, 'unknown');
  }
}

export async function saveDraftMove(_previous: ScheduleEditState, form: FormData) {
  return save('move', form);
}

export async function saveDraftSwap(_previous: ScheduleEditState, form: FormData) {
  return save('swap', form);
}

export async function saveDraftLocks(_previous: ScheduleEditState, form: FormData) {
  return save('locks', form);
}

async function writeDraft(kind: 'remove' | 'discard' | 'renumber', rawForm: FormData): Promise<ScheduleEditState> {
  const auth = await authoriseScheduleAction(rawForm);
  if (!auth.ok) return auth.error === SCHEDULE_NOT_FOUND_ERROR ? errorFor(kind, 'not_found') : errorFor(kind, 'unknown');
  const { detail: { id }, form } = auth;
  const version = integer(form.get('expectedDraftVersion'));
  if (!isScheduleRevision(version)) return errorFor(kind, 'invalid_payload');
  const common = { p_tournament_id: id, p_expected_version: version };
  try {
    if (kind !== 'remove') {
      const rpc = kind === 'discard' ? 'discard_schedule_draft_v1' : 'renumber_schedule_draft_v1';
      const result = await callScheduleDraftRpc(rpc, common);
      return result.ok ? draftSaved(id, result.version) : errorFor(kind, result.code);
    }

    const rawIds = form.getAll('matchIds');
    if (rawIds.length < 1 || rawIds.length > MATCH_LOCK_LIMIT) return errorFor(kind, 'invalid_payload');
    const ids = rawIds.map(uuid);
    if (!ids.every((id) => id !== undefined) || new Set(ids).size !== ids.length) return errorFor(kind, 'invalid_payload');
    const result = await callScheduleDraftRpc('remove_schedule_draft_matches_v1', { ...common, p_match_ids: ids });
    return result.ok ? draftSaved(id, result.version) : errorFor(kind, result.code);
  } catch {
    return errorFor(kind, 'unknown');
  }
}

export async function removeDraftMatches(_previous: ScheduleEditState, form: FormData) {
  return writeDraft('remove', form);
}

export async function discardScheduleDraft(_previous: ScheduleEditState, form: FormData) {
  return writeDraft('discard', form);
}

export async function saveDraftRenumber(_previous: ScheduleEditState, form: FormData) {
  return writeDraft('renumber', form);
}

function conflictState(
  conflicts: ScheduleDraftConflict[],
  live: ReadonlyMap<string, ScheduleEditMatch>,
  drafts: ReadonlyMap<string, ScheduleDraftRow>,
  teamNames: ConflictContext['teamNames'],
): ScheduleEditState {
  const nameOf = (id: string | null | undefined) => id == null ? '待定' : teamNames.get(id) ?? '（已刪除的隊伍）';
  return {
    ...failure(null),
    draftConflicts: conflicts.map((conflict) => {
      const match = live.get(conflict.matchId);
      const draft = drafts.get(conflict.matchId);
      return {
        ...conflict, matchNo: match?.matchNo ?? null, teamA: nameOf(match?.teamAId), teamB: nameOf(match?.teamBId),
        numberChanged: draft !== undefined && hasDraftNumberChange(draft),
      };
    }),
  };
}

export async function applyScheduleDraft(_previous: ScheduleEditState, rawForm: FormData): Promise<ScheduleEditState> {
  const kind = 'apply';
  const auth = await authoriseScheduleAction(rawForm);
  if (!auth.ok) return auth.error === SCHEDULE_NOT_FOUND_ERROR ? errorFor(kind, 'not_found') : errorFor(kind, 'unknown');
  const { detail: { id }, ownerId, form } = auth;
  const version = integer(form.get('expectedDraftVersion'));
  if (!isScheduleRevision(version)) return errorFor(kind, 'invalid_payload');
  const preview = form.get('preview') === '1';

  try {
    // A revision read can fail if the tournament disappears after authorization.
    // Keep both reads around the snapshot and evaluate its existence first.
    const revision = await readScheduleRevision(id).catch(() => null);
    const snapshot = await loadDraftSnapshot(id, ownerId, true);
    const afterRevision = await readScheduleRevision(id).catch(() => null);
    const { before, after, detail, schedule, live, context, rows, calledIds } = snapshot;
    if (detail === null) return errorFor(kind, 'not_found');
    if (detail.publishedAt === null && !detail.isPublic) return errorFor(kind, 'tournament_not_published');
    if (revision === null || afterRevision === null) return errorFor(kind, 'unknown');
    if (revision !== afterRevision) return errorFor(kind, 'stale_revision');
    if (before !== after || after !== version) return errorFor(kind, 'stale_draft');
    if (rows.length === 0) return errorFor(kind, 'empty_draft');

    const byId = new Map(live.map((match) => [match.id, match]));
    const draftById = new Map(rows.map(row => [row.match_id, row]));
    const numberCounts = new Map<number, number>();
    for (const match of live) {
      const draft = draftById.get(match.id);
      const number = draft === undefined ? match.matchNo : draft.match_no;
      if (number !== null) numberCounts.set(number, (numberCounts.get(number) ?? 0) + 1);
    }
    const stages = new Map(context.stages.map((stage) => [stage.id, stage]));
    const conflicts: ScheduleDraftConflict[] = [];
    const moved = new Set<string>();
    for (const row of rows) {
      const match = byId.get(row.match_id);
      if (match === undefined) return errorFor(kind, 'not_found');
      const placement = placementOf(match);
      const source = {
        courtNo: row.source_court_no, scheduledAt: row.source_scheduled_at, scheduleLocked: row.source_schedule_locked,
      };
      const target = { courtNo: row.court_no, scheduledAt: row.scheduled_at, scheduleLocked: row.schedule_locked };
      const numberChanged = hasDraftNumberChange(row);
      if (!placement || placementChanged(placement, source) || placement.scheduleLocked !== source.scheduleLocked
        || match.matchNo !== row.source_match_no) {
        conflicts.push({ matchId: match.id, reason: 'source_changed' });
        continue;
      }
      const placementMoves = placementChanged(placement, target);
      if ((placementMoves || numberChanged) && !canMove(match, calledIds)) {
        conflicts.push({ matchId: match.id, reason: 'not_movable' });
        continue;
      }
      if (placementMoves) {
        const stage = stages.get(match.stageId);
        if (!stage || !canReceivePlacement(schedule, stage.divisionId, target.courtNo, target.scheduledAt)) {
          conflicts.push({ matchId: match.id, reason: 'invalid_placement' });
          continue;
        }
        moved.add(matchRef(match.stageId, match.matchKey));
      }
      if (numberChanged && row.match_no !== null && (numberCounts.get(row.match_no) ?? 0) > 1) {
        conflicts.push({ matchId: match.id, reason: 'number_taken' });
      }
    }
    if (conflicts.length) return conflictState(conflicts, byId, draftById, context.teamNames);
    if (moved.size) {
      const { warnings, hard } = assessManualSchedule(context, { refs: moved, calledIds });
      if (hard.length) return { ...failure(hard[0].message), warnings };
      const confirmation = requireWarningConfirmation(id, version, ['apply'], warnings, preview ? null : form.get('warningKey'));
      if (confirmation) return confirmedState(confirmation);
    }
    if (preview) return { error: null, conflicts: [], savedAt: null, revision: version, ready: true };

    const result = await callScheduleDraftRpc('apply_schedule_draft_v1', {
      p_tournament_id: id, p_expected_revision: revision, p_expected_version: version,
    });
    if (!result.ok) {
      if (result.code === 'draft_conflicts') return conflictState(result.conflicts, byId, draftById, context.teamNames);
      if (result.code === 'court_overlap_active') return failure(describeActiveCourtOverlap(result.activeOverlap, context));
      return errorFor(kind, result.code);
    }
    revalidateEditedSchedule(id, schedule.divisions);
    return {
      error: null, conflicts: [], savedAt: Date.now(),
      revision: result.revision, draftVersion: result.version, changedCount: result.applied,
    };
  } catch {
    return errorFor(kind, 'unknown');
  }
}
