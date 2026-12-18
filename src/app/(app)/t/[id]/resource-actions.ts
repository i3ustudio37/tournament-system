'use server';

/**
 * Resource writes for the tournament overview.
 *
 * These actions deliberately return only a small serialisable state.  The
 * browser supplies ids and form fields as requests, while ownership, the
 * tournament date anchor and existing resource rows are re-read on the
 * server before the repository is called.
 */

import { revalidatePath } from 'next/cache';

import {
  copyDivisionAtomically,
  deleteCourtAtomically,
  deleteDivisionAtomically,
  deleteEventDayAtomically,
  editEventDayAtomically,
  insertDivision,
  insertCourt,
  insertCourts,
  insertEventDay,
  readEventSchedule,
  replaceDivisionResourcesAtomically,
  reorderDivisionAtomically,
  updateDivision,
  updateDivisionDetails,
  updateCourtName,
} from '@/lib/divisions/repository';
import {
  eventDayDateError,
  parseDivisionReorderDirection,
  parseResourceId,
  parseScheduleRevision,
  validateCourtBatchInput,
  validateExpectedCourtName,
  collectDayWindowFields,
  validateDivisionResourceSelection,
  validateCourtName,
  validateDivisionDeleteConfirmation,
  validateDivisionName,
  validateDivisionRulesDetails,
  validateEventDayInput,
  validateExistingEventDayInput,
} from '@/lib/divisions/validate';
import { requireUser } from '@/lib/supabase/auth';
import { readScheduleRevision } from '@/lib/stages/repository';
import { applyAllResourceFields } from '@/lib/schedule-prerequisites';
import { getTournamentDetail } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '無法儲存，請稍後再試。';
const STALE_ERROR = '資料剛被其他分頁更新，請重新整理後再試。';
const RESOURCE_NOT_FOUND_ERROR = '找不到指定的賽事資源，請重新整理後再試。';

export interface ResourceWriteState {
  error: string | null;
  savedAt: number | null;
  notice?: string | null;
  revision?: number;
  createdDivisionId?: string;
  savedName?: string | null;
  conflict?: true;
  locked?: true;
  outcomeUnknown?: true;
}

type StableScheduleAuthorisation =
  | {
      ok: true;
      tournamentId: string;
      ownerId: string;
      revision: number;
      schedule: Awaited<ReturnType<typeof readEventSchedule>>;
    }
  | { ok: false; error: string; conflict?: true };

/**
 * Authenticate, prove ownership, and close a submitted revision over one
 * stable trusted schedule snapshot.  Every CAS resource action uses this
 * helper before it inspects a child id supplied by the browser.
 */
async function authoriseStableSchedule(
  formData: FormData,
): Promise<StableScheduleAuthorisation> {
  const auth = await authoriseTournament(formData);
  if (!auth.ok) return auth;

  const submittedRevision = parseScheduleRevision(formData.get('revision'));
  if (submittedRevision === null) return { ok: false, error: STALE_ERROR };

  let revisionBefore: number;
  let revisionAfter: number;
  let schedule: Awaited<ReturnType<typeof readEventSchedule>>;

  try {
    revisionBefore = await readScheduleRevision(auth.tournamentId);
    schedule = await readEventSchedule(auth.tournamentId);
    revisionAfter = await readScheduleRevision(auth.tournamentId);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }

  if (
    submittedRevision !== revisionBefore ||
    revisionBefore !== revisionAfter
  ) {
    return { ok: false, error: STALE_ERROR, conflict: true };
  }

  return {
    ok: true,
    tournamentId: auth.tournamentId,
    ownerId: auth.ownerId,
    revision: revisionAfter,
    schedule,
  };
}

function clearedScheduleNotice(message: string, clearedMatchCount: number): string {
  return clearedMatchCount > 0
    ? `${message} 已清除 ${clearedMatchCount} 場尚未開始的賽程，請重新產生。`
    : message;
}

/** Atomically replace one division's allocations from a trusted snapshot. */
export async function replaceDivisionResources(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) {
    return { error: auth.error, savedAt: null, ...(auth.conflict && { conflict: true }) };
  }

  const divisionId = parseResourceId(formData.get('divisionId'));
  if (divisionId === null) return { error: NOT_FOUND_ERROR, savedAt: null };

  const submittedDayIds = formData.getAll('dayIds');
  const submittedDayIdStrings = submittedDayIds.filter(
    (value): value is string => typeof value === 'string',
  );
  const selected = new Set(submittedDayIdStrings);
  const dayOverrides = collectDayWindowFields(
    auth.schedule.days.filter((day) => selected.has(day.id)).map((day) => day.id),
    formData,
  );

  const validated = validateDivisionResourceSelection(
    {
      revision: formData.get('revision'),
      courtIds: formData.getAll('courtIds'),
      dayIds: submittedDayIds,
      dayOverrides,
    },
    auth.schedule,
    divisionId,
  );

  if (!validated.ok) return { error: validated.error, savedAt: null };
  if (validated.value.revision !== auth.revision) {
    return { error: STALE_ERROR, savedAt: null, conflict: true };
  }

  let result: Awaited<ReturnType<typeof replaceDivisionResourcesAtomically>>;
  try {
    result = await replaceDivisionResourcesAtomically(
      auth.tournamentId,
      divisionId,
      auth.revision,
      validated.value.courtIds,
      validated.value.dayWindows,
    );
  } catch {
    return { error: GENERIC_ERROR, savedAt: null, outcomeUnknown: true };
  }

  if (!result.ok) {
    const failure = { error: result.error, savedAt: null };
    if (result.conflict) return { ...failure, conflict: true };
    if (result.locked) return { ...failure, locked: true };
    if (result.outcomeUnknown) return { ...failure, outcomeUnknown: true };
    return failure;
  }

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    revision: result.revision,
    notice:
      result.clearedMatchCount > 0
        ? `已儲存；已清除 ${result.clearedMatchCount} 場尚未開始的賽程，請重新產生。`
        : '已儲存組別資源。',
  };
}

/** Edit the calendar date, venue hours and break list of one trusted day. */
export async function editEventDay(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null, ...(auth.conflict && { conflict: true }) };

  const eventDayId = parseResourceId(formData.get('eventDayId'));
  if (
    eventDayId === null ||
    !auth.schedule.days.some((day) => day.id === eventDayId)
  ) {
    return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  }

  const date = String(formData.get('date') ?? '');
  const dateError = eventDayDateError(date, auth.schedule.days, eventDayId);
  if (dateError !== null) return { error: dateError, savedAt: null };

  const validated = validateExistingEventDayInput({
    start: formData.get('start'),
    end: formData.get('end'),
    breakStarts: formData.getAll('breakStart'),
    breakMinutes: formData.getAll('breakMinutes'),
    breakLabels: formData.getAll('breakLabel'),
  });
  if (!validated.ok) return { error: validated.error, savedAt: null };

  let result: Awaited<ReturnType<typeof editEventDayAtomically>>;
  try {
    result = await editEventDayAtomically(
      auth.tournamentId,
      eventDayId,
      auth.revision,
      { ...validated.value, date },
    );
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null, ...(result.conflict && { conflict: true }) };

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    revision: result.revision,
    notice:
      result.revision === auth.revision
        ? '設定沒有變更。'
        : clearedScheduleNotice('已儲存比賽日。', result.clearedMatchCount),
  };
}

/** Delete one day in the trusted sequence. */
export async function deleteEventDay(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null, ...(auth.conflict && { conflict: true }) };

  const eventDayId = parseResourceId(formData.get('eventDayId'));
  const trustedDay = auth.schedule.days.find((day) => day.id === eventDayId);
  if (eventDayId === null || trustedDay === undefined) {
    return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  }

  let result: Awaited<ReturnType<typeof deleteEventDayAtomically>>;
  try {
    result = await deleteEventDayAtomically(
      auth.tournamentId,
      eventDayId,
      auth.revision,
    );
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null, ...(result.conflict && { conflict: true }) };

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    revision: result.revision,
    notice: clearedScheduleNotice(
      `已刪除第 ${result.deletedDayOrder} 天。`,
      result.clearedMatchCount,
    ),
  };
}

/** Delete one trusted court; renumbering and match clearing stay in the RPC. */
export async function deleteCourt(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const courtId = parseResourceId(formData.get('courtId'));
  if (
    courtId === null ||
    !auth.schedule.courts.some((court) => court.id === courtId)
  ) {
    return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  }

  let result: Awaited<ReturnType<typeof deleteCourtAtomically>>;
  try {
    result = await deleteCourtAtomically(auth.tournamentId, courtId, auth.revision);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    revision: result.revision,
    notice: clearedScheduleNotice(
      `已刪除場地 ${result.deletedCourtNo}。`,
      result.clearedMatchCount,
    ),
  };
}

/** Move one trusted division by exactly one adjacent position. */
export async function reorderDivision(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const divisionId = parseResourceId(formData.get('divisionId'));
  if (
    divisionId === null ||
    !auth.schedule.divisions.some((division) => division.id === divisionId)
  ) {
    return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  }

  const direction = parseDivisionReorderDirection(formData.get('direction'));
  if (direction === null) return { error: GENERIC_ERROR, savedAt: null };

  let result: Awaited<ReturnType<typeof reorderDivisionAtomically>>;
  try {
    result = await reorderDivisionAtomically(
      auth.tournamentId,
      divisionId,
      auth.revision,
      direction,
    );
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    notice: clearedScheduleNotice(
      `已將組別移至第 ${result.newOrder} 順位。`,
      result.clearedMatchCount,
    ),
  };
}

/**
 * Move a trusted division to a 1-based position, for drag-and-drop ordering.
 *
 * The database only swaps adjacent divisions, so this chains those atomic
 * swaps, each guarded by the revision the previous one returned.  A failure
 * part-way leaves a valid order (the swaps already made) and reports it.
 */
export async function moveDivision(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const divisionId = parseResourceId(formData.get('divisionId'));
  const ordered = [...auth.schedule.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const from = ordered.findIndex((division) => division.id === divisionId);
  if (divisionId === null || from < 0) {
    return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  }

  const rawTarget = formData.get('targetOrder');
  const target = typeof rawTarget === 'string' && /^\d+$/.test(rawTarget) ? Number(rawTarget) - 1 : -1;
  if (target < 0 || target >= ordered.length) return { error: GENERIC_ERROR, savedAt: null };
  if (target === from) return { error: null, savedAt: Date.now(), revision: auth.revision };

  const direction = target < from ? 'up' : 'down';
  let revision = auth.revision;
  let cleared = 0;
  let newOrder = from + 1;

  for (let step = 0; step < Math.abs(target - from); step += 1) {
    let result: Awaited<ReturnType<typeof reorderDivisionAtomically>>;
    try {
      result = await reorderDivisionAtomically(auth.tournamentId, divisionId, revision, direction);
    } catch {
      result = { ok: false, error: GENERIC_ERROR };
    }
    if (!result.ok) {
      if (step > 0) revalidatePath(`/t/${auth.tournamentId}`);
      return { error: step > 0 ? `只移到第 ${newOrder} 順位：${result.error}` : result.error, savedAt: null };
    }
    revision = result.revision;
    cleared += result.clearedMatchCount;
    newOrder = result.newOrder;
  }

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    revision,
    notice: clearedScheduleNotice(`已將組別移至第 ${newOrder} 順位。`, cleared),
  };
}

/** Delete a trusted division after exact-name confirmation. */
export async function deleteDivision(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const divisionId = parseResourceId(formData.get('divisionId'));
  const trustedDivision = auth.schedule.divisions.find(
    (division) => division.id === divisionId,
  );
  if (divisionId === null || trustedDivision === undefined) {
    return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  }

  const confirmation = validateDivisionDeleteConfirmation(
    formData.get('confirmationName'),
    trustedDivision.name,
  );
  if (!confirmation.ok) return { error: confirmation.error, savedAt: null };

  let result: Awaited<ReturnType<typeof deleteDivisionAtomically>>;
  try {
    result = await deleteDivisionAtomically(
      auth.tournamentId,
      divisionId,
      auth.revision,
      confirmation.value,
    );
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    notice:
      `已刪除第 ${result.deletedOrder} 個組別，以及 ` +
      `${result.deletedTeamCount} 隊、${result.deletedStageCount} 個階段、` +
      `${result.deletedMatchCount} 場比賽。`,
  };
}

/**
 * Copy one trusted division (days and windows, courts, rules details) in one
 * database transaction.  Only the source id is read from the form: the name
 * and the order are generated by `copy_division_v1`, so any submitted `name`
 * or order field is ignored.
 */
export async function copyDivision(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const sourceDivisionId = parseResourceId(formData.get('sourceDivisionId'));
  if (
    sourceDivisionId === null ||
    !auth.schedule.divisions.some((division) => division.id === sourceDivisionId)
  ) {
    return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  }

  let result: Awaited<ReturnType<typeof copyDivisionAtomically>>;
  try {
    result = await copyDivisionAtomically(auth.tournamentId, sourceDivisionId, auth.revision);
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidatePath(`/t/${auth.tournamentId}`);

  return {
    error: null,
    savedAt: Date.now(),
    createdDivisionId: result.divisionId,
    revision: result.revision,
  };
}

type AuthorisedTournament =
  | { ok: true; tournamentId: string; ownerId: string }
  | { ok: false; error: string };

/** Re-derive the owner/tournament relationship from trusted rows. */
async function authoriseTournament(formData: FormData): Promise<AuthorisedTournament> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));

  if (tournamentId === null) return { ok: false, error: NOT_FOUND_ERROR };

  let detail: Awaited<ReturnType<typeof getTournamentDetail>>;

  try {
    detail = await getTournamentDetail(tournamentId, user.id);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }

  if (detail === null) return { ok: false, error: NOT_FOUND_ERROR };

  return { ok: true, tournamentId: detail.id, ownerId: user.id };
}

/** Add an explicitly selected date at its calendar position. */
export async function addEventDay(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseStableSchedule(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null, ...(auth.conflict && { conflict: true }) };
  const date = String(formData.get('date') ?? '');
  const dateError = eventDayDateError(date, auth.schedule.days);
  if (dateError !== null) return { error: dateError, savedAt: null };

  const validated = validateEventDayInput({
    date,
    start: formData.get('start'),
    end: formData.get('end'),
    breakEnabled: formData.get('breakEnabled'),
    breakStart: formData.get('breakStart'),
    breakMinutes: formData.get('breakMinutes'),
    breakLabel: formData.get('breakLabel'),
  }, { requireDate: true });
  if (!validated.ok) return { error: validated.error, savedAt: null };

  let result: Awaited<ReturnType<typeof insertEventDay>>;
  try {
    result = await insertEventDay(auth.tournamentId, auth.revision, { ...validated.value, date });
  } catch {
    return { error: GENERIC_ERROR, savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null, ...(result.conflict && { conflict: true }) };

  revalidatePath(`/t/${auth.tournamentId}`);
  return { error: null, savedAt: Date.now(), revision: result.revision };
}

/** Add one next-numbered court with an optional trimmed name. */
export async function addCourt(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseTournament(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const validated = validateCourtName(formData.get('name'));

  if (!validated.ok) return { error: validated.error, savedAt: null };

  const result = await insertCourt(auth.tournamentId, auth.ownerId, validated.value);

  if (!result.ok) return { error: result.error, savedAt: null };

  revalidatePath(`/t/${auth.tournamentId}`);

  return { error: null, savedAt: Date.now() };
}

/** Add a numbered batch with one database INSERT. */
export async function addCourts(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseTournament(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null };

  const validated = validateCourtBatchInput({
    count: formData.get('count'),
    name: formData.get('name'),
  });
  if (!validated.ok) return { error: validated.error, savedAt: null };

  const result = await insertCourts(
    auth.tournamentId,
    auth.ownerId,
    validated.value.count,
    validated.value.name,
  );
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidatePath(`/t/${auth.tournamentId}`);
  return {
    error: null,
    savedAt: Date.now(),
    notice: `已新增 ${validated.value.count} 面場地。`,
  };
}

type AllocationAttempt =
  | { ok: true; revision?: number; notice: string }
  | { ok: false; error: string };

/** Read one stable schedule, then let the existing RPC CAS close the write window. */
async function allocateAllExistingResources(
  tournamentId: string,
  divisionId: string,
): Promise<AllocationAttempt> {
  try {
    const revisionBefore = await readScheduleRevision(tournamentId);
    const schedule = await readEventSchedule(tournamentId);
    const revisionAfter = await readScheduleRevision(tournamentId);
    if (revisionBefore !== revisionAfter) return { ok: false, error: STALE_ERROR };
    if (!schedule.divisions.some((division) => division.id === divisionId)) {
      return { ok: false, error: RESOURCE_NOT_FOUND_ERROR };
    }
    if (schedule.courts.length === 0 && schedule.days.length === 0) {
      return {
        ok: true,
        notice: '目前尚無場地或比賽日，待新增資源後再配給。',
      };
    }

    const fields = new FormData();
    for (const [name, value] of applyAllResourceFields(
      tournamentId, divisionId, revisionAfter, schedule,
    )) {
      fields.append(name, value);
    }
    const selected = new Set(fields.getAll('dayIds'));
    const dayOverrides = collectDayWindowFields(
      schedule.days.filter((day) => selected.has(day.id)).map((day) => day.id),
      fields,
    );
    const validated = validateDivisionResourceSelection({
      revision: fields.get('revision'),
      courtIds: fields.getAll('courtIds'),
      dayIds: fields.getAll('dayIds'),
      dayOverrides,
    }, schedule, divisionId);
    if (!validated.ok) return { ok: false, error: validated.error };

    const result = await replaceDivisionResourcesAtomically(
      tournamentId,
      divisionId,
      revisionAfter,
      validated.value.courtIds,
      validated.value.dayWindows,
    );
    if (!result.ok) return result;
    return {
      ok: true,
      revision: result.revision,
      notice: clearedScheduleNotice(
        schedule.courts.length === 0 || schedule.days.length === 0
          ? '已配給現有資源；仍缺場地或比賽日，待新增後再配給。'
          : '已配給所有現有場地與比賽日。',
        result.clearedMatchCount,
      ),
    };
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }
}

/** Add one server-derived division at the end of the owner-scoped sequence. */
export async function addDivision(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseTournament(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const validated = validateDivisionName(formData.get('name'));

  if (!validated.ok) return { error: validated.error, savedAt: null };

  const result = await insertDivision(auth.tournamentId, auth.ownerId, validated.value);

  if (!result.ok) return { error: result.error, savedAt: null };

  const allocation = await allocateAllExistingResources(auth.tournamentId, result.id);
  revalidatePath(`/t/${auth.tournamentId}`);

  if (!allocation.ok) {
    return {
      error: `組別已新增，配給尚未完成：${allocation.error}`,
      savedAt: null,
      createdDivisionId: result.id,
    };
  }
  return {
    error: null,
    savedAt: Date.now(),
    createdDivisionId: result.id,
    revision: allocation.revision,
    notice: allocation.notice,
  };
}

/** Retry allocation for an existing division; never insert another division. */
export async function retryDivisionAllocation(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const divisionId = parseResourceId(formData.get('divisionId'));
  if (divisionId === null) return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };
  const auth = await authoriseTournament(formData);
  if (!auth.ok) return { error: auth.error, savedAt: null, createdDivisionId: divisionId };

  const allocation = await allocateAllExistingResources(auth.tournamentId, divisionId);
  if (!allocation.ok) {
    return {
      error: `組別已新增，配給尚未完成：${allocation.error}`,
      savedAt: null,
      createdDivisionId: divisionId,
    };
  }

  revalidatePath(`/t/${auth.tournamentId}`);
  return {
    error: null,
    savedAt: Date.now(),
    createdDivisionId: divisionId,
    revision: allocation.revision,
    notice: allocation.notice,
  };
}

/** Rename only the label of an existing owner-scoped court. */
export async function renameCourt(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseTournament(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const courtId = parseResourceId(formData.get('courtId'));

  if (courtId === null) return { error: GENERIC_ERROR, savedAt: null };

  const validated = validateCourtName(formData.get('name'));

  if (!validated.ok) return { error: validated.error, savedAt: null };

  let expectedName: string | null | undefined;
  if (formData.has('expectedName')) {
    const expected = validateExpectedCourtName(formData.get('expectedName'));
    if (!expected.ok) return { error: expected.error, savedAt: null };
    expectedName = expected.value;
  }

  const result = await updateCourtName(
    auth.tournamentId,
    auth.ownerId,
    courtId,
    validated.value,
    expectedName,
  );

  if (!result.ok) return { error: result.error, savedAt: null, ...(result.conflict && { conflict: true }) };

  revalidatePath(`/t/${auth.tournamentId}`);

  return { error: null, savedAt: Date.now(), savedName: validated.value };
}

async function divisionMetadataSaved(tournamentId: string): Promise<ResourceWriteState> {
  const revision = await readScheduleRevision(tournamentId).catch(() => undefined);
  revalidatePath(`/t/${tournamentId}`);
  return {
    error: null,
    savedAt: Date.now(),
    ...(revision === undefined ? {} : { revision }),
  };
}

/** Rename only an existing owner-scoped division. */
export async function renameDivision(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseTournament(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const divisionId = parseResourceId(formData.get('divisionId'));

  if (divisionId === null) return { error: GENERIC_ERROR, savedAt: null };

  const validated = validateDivisionName(formData.get('name'));

  if (!validated.ok) return { error: validated.error, savedAt: null };

  const result = await updateDivision(
    auth.tournamentId,
    auth.ownerId,
    divisionId,
    validated.value,
  );

  if (!result.ok) return { error: result.error, savedAt: null };

  return divisionMetadataSaved(auth.tournamentId);
}

/**
 * Save one division's 規程資訊 (team cap, play format, target distance; #14
 * plan §2.2). Editable after publication: the publish lock lets these columns
 * through. The write bumps `schedule_revision`, so the dialog calls this after
 * any revision-guarded allocation write, and only when the details changed.
 */
export async function updateDivisionRulesDetails(
  _previousState: ResourceWriteState,
  formData: FormData,
): Promise<ResourceWriteState> {
  const auth = await authoriseTournament(formData);

  if (!auth.ok) return { error: auth.error, savedAt: null };

  const divisionId = parseResourceId(formData.get('divisionId'));

  if (divisionId === null) return { error: RESOURCE_NOT_FOUND_ERROR, savedAt: null };

  const validated = validateDivisionRulesDetails({
    teamCap: formData.get('teamCap'),
    playFormat: formData.get('playFormat'),
    playFormatCustom: formData.get('playFormatCustom'),
    targetDistanceMin: formData.get('targetDistanceMin'),
    targetDistanceMax: formData.get('targetDistanceMax'),
  });

  if (!validated.ok) return { error: validated.message, savedAt: null };

  const result = await updateDivisionDetails(auth.tournamentId, auth.ownerId, divisionId, validated.value);

  if (!result.ok) return { error: result.error, savedAt: null };

  return divisionMetadataSaved(auth.tournamentId);
}
