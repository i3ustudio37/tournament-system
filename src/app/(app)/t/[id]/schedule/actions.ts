'use server';

/**
 * Manual court and time adjustment — the only write this page performs.
 *
 * Like every other Server Action in this app it calls `requireUser()` and then
 * re-reads the tournament through `getTournamentDetail(id, user.id)`. A Server
 * Action is a public HTTP endpoint reachable with any payload whatever the page
 * around it renders, and `src/proxy.ts` only refreshes the session — it decides
 * nothing.
 *
 * Recheck the projected placement before every write. Active court overlaps
 * are refused. The warning key ties a confirmed placement to its revision.
 */

import { revalidatePath } from 'next/cache';

import { listMatchCalls } from '@/lib/calls/repository';
import { readEventSchedule } from '@/lib/divisions/repository';
import { LIMITS, parseClock } from '@/lib/stages/config';
import { adjustMatchAtomically, listMatches, listStages, readScheduleRevision } from '@/lib/stages/repository';
import { assessManualSchedule, describeActiveCourtOverlap, matchRef, type ScheduleConfirmation } from '@/lib/stages/schedule';
import { requireWarningConfirmation } from '@/lib/stages/schedule-edit-repository';
import { matchWriteError } from '@/lib/stages/match-write-response';
import type { MatchRecord } from '@/lib/stages/types';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail, listTeams } from '@/lib/teams/repository';
import { parseTournamentId } from '@/lib/tournaments/validate';

import { COURT_DISABLED_ERROR } from '../scoring/messages';
import {
  isConfiguredCourt,
  pendingPlacementOf,
  placementOnTrustedDay,
  selectPendingPlacement,
  type PendingPlacement,
} from './placement';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '無法儲存，請稍後再試。';

/**
 * A type, not a value. Every *value* exported from a `'use server'` module is
 * turned into a server reference, so the initial state lives with the component
 * that needs it — exporting it from here would hand the client a callable stub
 * where it expected `{ conflicts: [] }`.
 */
export interface AdjustState extends Partial<ScheduleConfirmation> {
  error: string | null;
  activeCourtOverlap?: true;
  /**
   * Why this placement cannot be played, in full sentences. Non-empty with
   * `savedAt: null` means nothing was written and the director is being asked
   * whether they meant it.
   */
  conflicts: string[];
  savedAt: number | null;
  revision?: number;
  /** The exact candidate that produced a warning, or `null` otherwise. */
  pendingPlacement: PendingPlacement | null;
}

/**
 * A match id, or `null`.
 *
 * Ids come back through a hidden form field, which whoever holds the page can
 * edit. The explicit `tournament_id` filter in the repository and the RLS
 * policies are what stop another tournament's match being reached through this
 * page; this only keeps a malformed value from arriving as a Postgres syntax
 * error rather than a message.
 */
function parseMatchId(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function readCourt(raw: unknown): number | null {
  const text = typeof raw === 'string' ? raw.trim() : '';

  if (!/^\d+$/.test(text)) return null;

  const parsed = Number(text);

  return parsed >= LIMITS.courts.min && parsed <= LIMITS.courts.max ? parsed : null;
}

export async function adjustMatch(
  _previousState: AdjustState,
  formData: FormData,
): Promise<AdjustState> {
  return adjustMatchPlacement(_previousState, formData);
}

async function adjustMatchPlacement(
  _previousState: AdjustState,
  formData: FormData,
): Promise<AdjustState> {
  const user = await requireUser();
  const tournamentId = parseTournamentId(formData.get('tournamentId'));
  const confirmed = formData.get('confirm') === '1';

  if (tournamentId === null) {
    return { error: NOT_FOUND_ERROR, conflicts: [], savedAt: null, pendingPlacement: null };
  }

  const detail = await getTournamentDetail(tournamentId, user.id);

  if (detail === null) {
    return { error: NOT_FOUND_ERROR, conflicts: [], savedAt: null, pendingPlacement: null };
  }

  const matchId = parseMatchId(formData.get('matchId'));

  if (matchId === null) {
    return { error: GENERIC_ERROR, conflicts: [], savedAt: null, pendingPlacement: null };
  }

  let formPlacement: PendingPlacement | null = null;

  if (!confirmed) {
    const courtNo = readCourt(formData.get('courtNo'));

    if (courtNo === null) {
      return {
        error: `「場地」必須是 ${LIMITS.courts.min} 到 ${LIMITS.courts.max} 之間的整數。`,
        conflicts: [],
        savedAt: null,
        pendingPlacement: null,
      };
    }

    const startMinute = parseClock(formData.get('startTime'));

    if (startMinute === null) {
      return {
        error: '請以 HH:MM 格式輸入「開始時間」，例如 10:30。',
        conflicts: [],
        savedAt: null,
        pendingPlacement: null,
      };
    }

    formPlacement = pendingPlacementOf(courtNo, startMinute);
  }

  // A confirmation is allowed to use only the placement returned by the
  // preceding warning.  Never fall back to the mutable form fields here.
  const pendingPlacement = selectPendingPlacement(
    confirmed,
    formPlacement,
    _previousState && typeof _previousState === 'object'
      ? _previousState.pendingPlacement
      : null,
  );

  if (pendingPlacement === null) {
    return { error: GENERIC_ERROR, conflicts: [], savedAt: null, pendingPlacement: null };
  }

  // Re-parse the selected strings even when they came from the previous state:
  // the action boundary is untrusted, and the existing field checks remain the
  // source of truth for range and clock validation.
  const courtNo = readCourt(pendingPlacement.courtNo);
  const startMinute = parseClock(pendingPlacement.startTime);

  if (courtNo === null) {
    return {
      error: `「場地」必須是 ${LIMITS.courts.min} 到 ${LIMITS.courts.max} 之間的整數。`,
      conflicts: [],
      savedAt: null,
      pendingPlacement: null,
    };
  }

  if (startMinute === null) {
    return {
      error: '請以 HH:MM 格式輸入「開始時間」，例如 10:30。',
      conflicts: [],
      savedAt: null,
      pendingPlacement: null,
    };
  }

  let expectedRevision: number;
  let stages: Awaited<ReturnType<typeof listStages>>;
  let matches: Awaited<ReturnType<typeof listMatches>>;
  let teams: Awaited<ReturnType<typeof listTeams>>;
  let schedule: Awaited<ReturnType<typeof readEventSchedule>>;
  let calls: Awaited<ReturnType<typeof listMatchCalls>>;
  try {
    expectedRevision = await readScheduleRevision(detail.id);
    [stages, matches, teams, schedule, calls] = await Promise.all([
      listStages(detail.id), listMatches(detail.id), listTeams(detail.id), readEventSchedule(detail.id), listMatchCalls(detail.id),
    ]);
    if (await readScheduleRevision(detail.id) !== expectedRevision || (confirmed && _previousState.revision !== expectedRevision)) {
      return { error: matchWriteError('stale_revision', 'adjust'), conflicts: [], savedAt: null, pendingPlacement: null };
    }
  } catch (error) {
    console.error('[schedule] adjustment snapshot failed:', error);
    return { error: GENERIC_ERROR, conflicts: [], savedAt: null, pendingPlacement: null };
  }

  const target = matches.find((match) => match.id === matchId);

  if (target === undefined) {
    return {
      error: '找不到這場比賽，請重新整理頁面。',
      conflicts: [],
      savedAt: null,
      pendingPlacement: null,
    };
  }

  const calledIds = new Set(calls.map(({ matchId }) => matchId));

  const expectedCourtNo = formData.get('expectedCourtNo');
  const expectedScheduledAt = formData.get('expectedScheduledAt');
  if (typeof expectedCourtNo !== 'string' || typeof expectedScheduledAt !== 'string'
    || expectedCourtNo !== (target.courtNo === null ? '' : String(target.courtNo))
    || expectedScheduledAt !== (target.scheduledAt ?? '')) {
    return { error: matchWriteError('stale_revision', 'adjust'), conflicts: [], savedAt: null, pendingPlacement: null };
  }

  const targetStage = stages.find((stage) => stage.id === target.stageId);

  if (targetStage === undefined) {
    return {
      error: '找不到這場比賽所屬的階段，請重新整理頁面。',
      conflicts: [],
      savedAt: null,
      pendingPlacement: null,
    };
  }

  // A match without either trusted placement value cannot safely be adjusted.
  // In particular, do not let a form invent a missing day or court.
  if (target.courtNo === null || target.scheduledAt === null) {
    return {
      error:
        target.courtNo === null && target.scheduledAt === null
          ? '這場是輪空，不需要比賽，所以沒有場地與時間可以調整。'
          : '這場比賽目前沒有完整的場地與時間，無法調整。請重新整理頁面。',
      conflicts: [],
      savedAt: null,
      pendingPlacement: null,
    };
  }

  if (!isConfiguredCourt(schedule.courts, courtNo)) {
    return {
      error: '所選場地不是這場賽事目前設定的場地，請重新整理後再試。',
      conflicts: [],
      savedAt: null,
      pendingPlacement: null,
    };
  }

  const nextPlacement = placementOnTrustedDay(schedule.days, target.scheduledAt, startMinute);

  if (nextPlacement === null) {
    return {
      error: '這場比賽的日期不在目前設定的比賽日中，請重新整理後再試。',
      conflicts: [],
      savedAt: null,
      pendingPlacement: null,
    };
  }
  const proposed: MatchRecord[] = matches.map((match) =>
    match.id === matchId
      ? { ...match, courtNo, scheduledAt: nextPlacement.scheduledAt }
      : match,
  );

  const ref = matchRef(target.stageId, target.matchKey);
  const context = {
    stages,
    matches: proposed,
    resources: schedule,
    // 每一場比賽對照它自己那個組別的開放時段，組別由它的階段說。
    divisions: schedule.divisions,
    eventDate: schedule.days[0]?.date ?? null,
    teamNames: new Map(teams.map((team) => [team.id, team.name])),
  };
  if (target.courtNo !== courtNo || Date.parse(target.scheduledAt) !== Date.parse(nextPlacement.scheduledAt)) {
    const { warnings, hard } = assessManualSchedule(context, { refs: new Set([ref]), calledIds });
    if (hard.length) return { error: hard[0].message, activeCourtOverlap: true, warnings, conflicts: [], savedAt: null, pendingPlacement: null };
    const confirmation = requireWarningConfirmation(detail.id, expectedRevision, [matchId, courtNo, nextPlacement.scheduledAt], warnings,
      confirmed ? formData.get('warningKey') : null);
    if (confirmation) return { ...confirmation, error: null, conflicts: warnings.map(({ message }) => message), savedAt: null, pendingPlacement };
  }

  const result = await adjustMatchAtomically(
    detail.id,
    user.id,
    targetStage.divisionId,
    matchId,
    expectedRevision,
    {
      courtNo,
      scheduledAt: nextPlacement.scheduledAt,
      exactTime: target.exactTime,
    },
  );

  if (!result.ok) {
    const error = result.code === 'court_overlap_active' ? describeActiveCourtOverlap(result.activeOverlap, context)
      : result.code === 'court_disabled' ? COURT_DISABLED_ERROR
        : result.code === 'court_busy' ? '場地被占用，請改選其他場地。' : matchWriteError(result.code, 'adjust');
    return { error, conflicts: [], savedAt: null, pendingPlacement: null,
      ...(result.code === 'court_overlap_active' && { activeCourtOverlap: true as const }) };
  }

  revalidatePath(`/t/${detail.id}/schedule`);
  revalidatePath(`/t/${detail.id}/stages`);

  return { error: null, conflicts: [], savedAt: Date.now(), revision: result.revision, pendingPlacement: null };
}
