import { clockFromTimestamp } from '@/lib/stages/mapping';
import { isPlaceholderTeamId, type MatchStatus, type StageRecord } from '@/lib/stages/types';
import { readEndScores, writeEndScores, type EndScore, type ScoredMatchRecord } from '@/lib/stages/results';
import { availabilityOf, priorStageFor } from '@/lib/stages/scoring';
import { derivePlaceholderLabels, matchRef } from '@/lib/stages/schedule';
import { planPropagation, type placementSeedsForStageData } from '@/lib/stages/propagate';
import type { AtomicMatchStartExpected } from '@/lib/stages/repository';
import type { Json } from '@/lib/supabase/database.types';
import type { StartState } from '@/app/(app)/t/[id]/scoring/actions';
import { emptyStartState } from '@/app/(app)/t/[id]/scoring/expectation';
import {
  COURT_DISABLED_ERROR, MATCH_MISSING_ERROR, MOVED_ERROR, NOT_STARTABLE_ERROR,
  START_CONFIG_ERROR, START_GRAPH_ERROR, UNKNOWN_START_ERROR,
} from '@/app/(app)/t/[id]/scoring/messages';
import { NOT_PUBLISHED_ERROR } from '@/lib/tournaments/publication-errors';

export interface LiveTarget {
  id: string;
  stageId: string;
  matchKey: string;
  courtNo: number | null;
  teamAId: string | null;
  teamBId: string | null;
}

export interface LiveFinishedMatch {
  id: string;
  stageId: string;
  matchNo: number | null;
  teamAId: string | null;
  teamBId: string | null;
  actualFinishedAt: string | null;
  bufferMinutes: number;
}

export interface LiveBufferWarning {
  kind: 'team_buffer';
  targetId: string;
  teamId: string;
  previousMatchId: string;
  previousFinishedAt: string;
  earliestStartAt: string;
  message: string;
  batchId?: string | null;
  courtNo?: number | null;
}

export interface LiveBufferConfirmation {
  status: 'needs_confirmation';
  revision: number;
  warningKey: string;
  warnings: LiveBufferWarning[];
}

export function activeLiveRest(confirmation: LiveBufferConfirmation | undefined, now: number): LiveBufferConfirmation | undefined {
  if (!confirmation) return undefined;
  const warnings = confirmation.warnings.filter(({ earliestStartAt }) => Date.parse(earliestStartAt) > now);
  return warnings.length ? { ...confirmation, warnings } : undefined;
}

interface Finish {
  row: LiveFinishedMatch;
  finished: number;
}

/** A match change invalidates confirmation while a clock tick can only remove warnings. */
export function liveBufferWarnings(
  targets: readonly LiveTarget[],
  finishedMatches: readonly LiveFinishedMatch[],
  teamNames: ReadonlyMap<string, string>,
  now: number,
): { warnings: LiveBufferWarning[]; warningKey: string } {
  const latest = new Map<string, Finish>();
  for (const row of finishedMatches) {
    if (row.actualFinishedAt === null || row.teamAId === null || row.teamBId === null) continue;
    if (isPlaceholderTeamId(row.teamAId) || isPlaceholderTeamId(row.teamBId)) continue;
    const finished = Date.parse(row.actualFinishedAt);
    if (!Number.isFinite(finished)) throw new Error('Invalid match finish time');
    for (const id of [row.teamAId, row.teamBId]) {
      const prior = latest.get(id);
      if (!prior || finished > prior.finished || (finished === prior.finished
        && (row.actualFinishedAt > prior.row.actualFinishedAt!
          || (row.actualFinishedAt === prior.row.actualFinishedAt && row.id < prior.row.id)))) {
        latest.set(id, { row, finished });
      }
    }
  }

  const warnings: LiveBufferWarning[] = [];
  const witnesses = targets.map((target) => {
    const keys = [...new Set([target.teamAId, target.teamBId])].map((teamId) => {
      if (teamId === null || isPlaceholderTeamId(teamId)) return null;
      const previous = latest.get(teamId);
      if (!previous) return null;
      const { row, finished } = previous;
      const earliest = finished + row.bufferMinutes * 60_000;
      const earliestStartAt = new Date(earliest).toISOString();
      if (row.bufferMinutes > 0 && now < earliest) {
        const name = teamNames.get(teamId) ?? '（已刪除的隊伍）';
        const priorMatch = row.matchNo === null ? '前一場' : `第 ${row.matchNo} 場`;
        warnings.push({ kind: 'team_buffer', targetId: target.id, teamId,
          previousMatchId: row.id, previousFinishedAt: row.actualFinishedAt!, earliestStartAt,
          message: `${name}在${priorMatch}後休息不足，最早 ${clockFromTimestamp(earliestStartAt)} 可開始` });
      }
      return [teamId, row.id, row.stageId, row.actualFinishedAt, earliestStartAt];
    });
    return [target.id, target.stageId, target.matchKey, target.courtNo, target.teamAId, target.teamBId, keys];
  });
  return { warnings, warningKey: JSON.stringify(witnesses) };
}

export const START_NOT_FOUND = '找不到這場賽事，或賽事已刪除。';
export const START_INVALID = '無法儲存，請稍後再試。';

/**
 * A match id, or `null`.
 *
 * Ids come back through a hidden form field, which whoever holds the page can
 * edit. The explicit `tournament_id` filter in the repository and the RLS
 * policies are what stop another tournament's match being reached through this
 * page; this only keeps a malformed value from arriving as a Postgres syntax
 * error rather than a message.
 */
export function parseMatchId(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';

  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

/** `""` for a column that was NULL when the card was rendered. */
export function parseExpectedScore(raw: unknown): number | null | undefined {
  const value = typeof raw === 'string' ? raw.trim() : '';

  if (value === '') return null;
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function parseExpectedStatus(raw: unknown): MatchStatus | null {
  return raw === 'pending' || raw === 'playing' || raw === 'done' ? raw : null;
}

export function parseExpectedRevision(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parseExpectedMatchKey(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length >= 1 && raw.length <= 128 ? raw : null;
}

export function parseExpectedEndScores(raw: unknown): EndScore[] | null | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed = JSON.parse(raw) as Json | null;
    if (parsed === null) return raw === 'null' ? null : undefined;
    const ends = readEndScores(parsed);
    if (ends === null || !Array.isArray(parsed)
      || parsed.some((entry) => !Array.isArray(entry) || entry.length !== 2)
      || JSON.stringify(writeEndScores(ends)) !== raw) return undefined;
    return ends;
  } catch {
    return undefined;
  }
}

export function parseExpectedStartedAt(raw: unknown): string | null | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw === '') return null;
  return raw.length <= 40 && !Number.isNaN(Date.parse(raw)) ? raw : undefined;
}

function parseExpectedTeamId(raw: unknown): string | null | undefined {
  if (raw === '') return null;
  return parseMatchId(raw) ?? undefined;
}

export function sameEnds(a: readonly EndScore[] | null, b: readonly EndScore[] | null): boolean {
  return JSON.stringify(a === null ? null : writeEndScores(a))
    === JSON.stringify(b === null ? null : writeEndScores(b));
}

export function parseMatchStart(formData: FormData) {
  const action = formData.get('intent');
  const matchId = parseMatchId(formData.get('matchId'));
  const expectedScoreA = parseExpectedScore(formData.get('expectedScoreA'));
  const expectedScoreB = parseExpectedScore(formData.get('expectedScoreB'));
  const expectedStatus = parseExpectedStatus(formData.get('expectedStatus'));
  const expectedRevision = parseExpectedRevision(formData.get('expectedRevision'));
  const expectedStageId = parseMatchId(formData.get('expectedStageId'));
  const expectedMatchKey = parseExpectedMatchKey(formData.get('expectedMatchKey'));
  const expectedTeamAId = parseExpectedTeamId(formData.get('expectedTeamAId'));
  const expectedTeamBId = parseExpectedTeamId(formData.get('expectedTeamBId'));
  const expectedEndScores = parseExpectedEndScores(formData.get('expectedEndScores'));
  const expectedStartedAt = parseExpectedStartedAt(formData.get('expectedStartedAt'));

  if ((action !== 'start' && action !== 'undo') || matchId === null
    || expectedScoreA === undefined || expectedScoreB === undefined || expectedStatus === null
    || expectedRevision === null || expectedStageId === null || expectedMatchKey === null
    || expectedTeamAId === undefined || expectedTeamBId === undefined
    || expectedEndScores === undefined || expectedStartedAt === undefined) {
    return null;
  }

  return {
    action: action as 'start' | 'undo', matchId, expectedScoreA, expectedScoreB, expectedStatus, expectedRevision,
    expectedStageId, expectedMatchKey, expectedTeamAId, expectedTeamBId, expectedEndScores, expectedStartedAt,
  };
}

export interface StartSnapshot {
  revision: number;
  stages: readonly StageRecord[];
  matches: readonly ScoredMatchRecord[];
  placementSeeds: ReturnType<typeof placementSeedsForStageData>;
}

/** The form's observed target and the current server snapshot must agree before starting. */
export function prepareMatchStart(
  tournamentId: string,
  input: NonNullable<ReturnType<typeof parseMatchStart>>,
  { stages, matches, placementSeeds }: StartSnapshot,
): AtomicMatchStartExpected | StartState {
  const { action, matchId, expectedScoreA, expectedScoreB, expectedStatus, expectedStageId,
    expectedMatchKey, expectedTeamAId, expectedTeamBId, expectedEndScores, expectedStartedAt } = input;
  const match = matches.find((entry) => entry.id === matchId);
  if (match === undefined) return emptyStartState(MATCH_MISSING_ERROR);
  const stage = stages.find((entry) => entry.id === match.stageId);
  if (stage === undefined) return emptyStartState(MOVED_ERROR);

  if (match.stageId !== expectedStageId || match.matchKey !== expectedMatchKey
    || match.teamAId !== expectedTeamAId || match.teamBId !== expectedTeamBId
    || match.scoreA !== expectedScoreA || match.scoreB !== expectedScoreB
    || match.status !== expectedStatus || !sameEnds(match.endScores, expectedEndScores)
    || (match.actualStartedAt ?? null) !== expectedStartedAt) {
    return emptyStartState(MOVED_ERROR);
  }

  if (action === 'start') {
    const voided = new Set(planPropagation(stages, matches, placementSeeds).voided);
    const availability = availabilityOf({
      match,
      stageMatches: matches.filter((entry) => entry.stageId === stage.id),
      placeholders: derivePlaceholderLabels(stages, matches),
      priorStage: priorStageFor(stages, matches, stage),
      stages,
      voided,
    });
    if (availability.kind !== 'ready' || match.status !== 'pending'
      || match.teamAId === null || match.teamBId === null
      || voided.has(matchRef(match.stageId, match.matchKey))) {
      return emptyStartState('無法開始這場比賽。');
    }
  }

  // Only the observed timestamp goes into CAS. The RPC chooses the new time
  // and rechecks ownership, publication, revision and the target under its lock.
  return {
    id: match.id, tournamentId, divisionId: stage.divisionId,
    stageId: expectedStageId, matchKey: expectedMatchKey,
    teamAId: expectedTeamAId, teamBId: expectedTeamBId,
    scoreA: expectedScoreA, scoreB: expectedScoreB,
    endScores: expectedEndScores, status: expectedStatus,
    actualStartedAt: expectedStartedAt,
  };
}

export function matchStartResult(
  matchId: string,
  result: Awaited<ReturnType<typeof import('@/lib/stages/repository').setMatchStartAtomicallyV2>>,
  savedAt: number,
): StartState {
  if (!result.ok) {
    if (result.code === 'not_published') return emptyStartState(NOT_PUBLISHED_ERROR);
    if (result.code === 'stale_revision' || result.code === 'stale_target') return emptyStartState(MOVED_ERROR);
    if (result.code === 'not_startable') return emptyStartState(NOT_STARTABLE_ERROR);
    if (result.code === 'not_undoable') return emptyStartState('這場比賽已有比分，無法復原為待賽，請用記分卡更正。');
    if (result.code === 'unsupported_config') return emptyStartState(START_CONFIG_ERROR);
    if (result.code === 'unsupported_graph') return emptyStartState(START_GRAPH_ERROR);
    if (result.code === 'court_disabled') return emptyStartState(COURT_DISABLED_ERROR);
    if (result.code === 'unknown') return emptyStartState(UNKNOWN_START_ERROR);
    return emptyStartState(START_INVALID);
  }

  return {
    error: null, savedAt, matchId,
    actualStartedAt: result.actualStartedAt, revision: result.revision,
  };
}

type StartRepositories = Pick<typeof import('@/lib/stages/repository'),
  'readScheduleRevision' | 'listScoredMatches' | 'listStages' | 'listStageEntries'>
  & Pick<typeof import('@/lib/teams/repository'), 'listTeams'>
  & Pick<typeof import('@/lib/stages/propagate'), 'placementSeedsForStageData'>;

/** Share the scoring snapshot protocol without importing server dependencies on the client. */
export async function loadStartSnapshot(
  tournamentId: string,
  repositories: StartRepositories,
): Promise<StartSnapshot | null> {
  const revision = await repositories.readScheduleRevision(tournamentId);
  const [stages, matches, entries, teams] = await Promise.all([
    repositories.listStages(tournamentId), repositories.listScoredMatches(tournamentId),
    repositories.listStageEntries(tournamentId), repositories.listTeams(tournamentId),
  ]);
  const placementSeeds = repositories.placementSeedsForStageData(entries, teams);
  if (await repositories.readScheduleRevision(tournamentId) !== revision) return null;
  return { revision, stages, matches, placementSeeds };
}
