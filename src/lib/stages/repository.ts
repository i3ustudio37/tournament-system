/**
 * Stages, matches and stage entries — every read and write that touches the
 * database.
 *
 * Server modules only. `server-only` makes a mistaken client import a build
 * error rather than a runtime one, which matters here because the alternative —
 * a browser writing `matches` directly — is exactly what the Server Actions
 * above this file exist to avoid.
 *
 * Ownership is re-checked in this layer as well as in RLS, for the same reason
 * `src/lib/teams/repository.ts` does it: the policies in
 * `supabase/migrations/0001_init.sql` already scope every row to the operator
 * who owns the tournament, and `owns()` asks again. The redundancy is the
 * point — RLS is one edit away from being widened, and on that day these
 * functions still refuse.
 */

import 'server-only';
import { isDeepStrictEqual } from 'node:util';

import { createClient, type DatabaseClient } from '@/lib/supabase/server';
import type { Json, Tables, TablesInsert } from '@/lib/supabase/database.types';
import type { DrawSnapshot } from '@/lib/engine';
import { readAllRows } from '@/lib/supabase/read-all-rows';
import {
  NOT_PUBLISHED_ERROR,
  publicationErrorFromDatabase,
  TOURNAMENT_PUBLISHED_ERROR,
} from '@/lib/tournaments/publication-errors';

import { readStageConfig, toStoredConfig, type StageInput } from './config';
import type { AdvancementDrawSnapshot } from './advance';
import type { StageEntryScope } from './entry-scope';
import { readAdjustMatchWriteResponse, readMatchWriteResponse, type AdjustMatchWriteResponse, type MatchWriteResponse } from './match-write-response';
import type { GeneratedStage } from './generate';
import { STAGE_HAS_SCORES_ERROR } from './stage-has-scores';
import type { StagePlanDraft } from './stage-plan';
import { EVENT_STARTED_MESSAGE } from './stage-structure-messages';
import {
  GROUP_DOUBLE_ELIM_LAST_STAGE_ERROR,
  moveLeavesGroupDoubleElimLast,
  reorderSteps,
} from './reorder';
import {
  readEndScores,
  writeEndScores,
  type EndScore,
  type ScoredMatchRecord,
} from './results';
import type { MatchRecord, MatchStatus, StageRecord } from './types';
import { swissWithdrawMessage, type SwissRoundSnapshot, type SwissWithdrawalData } from './swiss';

const STAGE_COLUMNS = 'id, division_id, stage_order, name, format, config, status' as const;

/** `as const`: postgrest-js infers the row shape from the literal select
 *  string, and a widened `string` degrades the result to an untyped record. */
const MATCH_COLUMNS =
  'id, stage_id, match_key, round_no, group_no, team_a_id, team_b_id, score_a, score_b, match_no, court_no, scheduled_at, actual_started_at, exact_time, conditional, status' as const;

/** Scoring also reads the per-end blob and the exact start timestamp for CAS. */
const SCORED_MATCH_COLUMNS = `${MATCH_COLUMNS}, end_scores` as const;

const STAGE_ENTRY_COLUMNS = 'stage_id, team_id, group_no, seed_in_stage' as const;

const GENERIC_WRITE_ERROR = '儲存失敗，請稍後再試一次。';
const STALE_SCHEDULE_ERROR = '賽程剛剛被其他分頁更新，請重新整理後再產生一次。';
export const STAGE_GRAPH_LOCKED_ERROR =
  '這個階段或下一階段已有賽程，不能單獨變更賽制、分組／輪數、冠軍賽、名次範圍或晉級數。請先使用安全的賽程處理流程。';

/** guard_stage_pairing_config_v1 rejected a pairing/bye rule against its neighbouring stages. */
const INVALID_PAIRING_CONFIG_ERROR =
  '晉級配對設定與前後階段不相容，請確認每組晉級數、配對方式與輪空規則。';

export const INVALID_GROUP_ADVANCE_COUNTS_ERROR =
  '各組晉級數的格式不正確：需要每組一個 1 到 200 的整數，合計等於晉級隊伍數，且只能用在分成 2 組以上的非最後階段。';

export function stageUpdateError(error: { code?: string; message?: string }): string {
  if (error.code === '55000' && error.message === 'stage_has_scores') return STAGE_HAS_SCORES_ERROR;
  return publicationErrorFromDatabase(error)
    ?? (error.code === '55000' && error.message?.includes('stage_graph_locked')
      ? STAGE_GRAPH_LOCKED_ERROR
      : error.code === '22023' && error.message?.includes('invalid_pairing_config')
        ? INVALID_PAIRING_CONFIG_ERROR
      : error.code === '22023' && error.message?.includes('invalid_group_advance_counts')
        ? INVALID_GROUP_ADVANCE_COUNTS_ERROR
        : GENERIC_WRITE_ERROR);
}

export type WriteResult = { ok: true } | { ok: false; error: string };

export interface AtomicScoreExpected {
  id: string;
  tournamentId: string;
  divisionId: string;
  stageId: string;
  matchKey: string;
  teamAId: string;
  teamBId: string;
  scoreA: number | null;
  scoreB: number | null;
  endScores: readonly EndScore[] | null;
  status: MatchStatus;
}

export interface AtomicMatchStartExpected extends Omit<AtomicScoreExpected, 'teamAId' | 'teamBId'> {
  teamAId: string | null;
  teamBId: string | null;
  actualStartedAt: string | null;
}

export type AtomicMatchStartAction = 'start' | 'undo';

export type AtomicMatchStartFailureCode =
  | 'invalid_payload'
  | 'not_owner'
  | 'invalid_transaction_state'
  | 'stale_revision'
  | 'not_published'
  | 'stale_target'
  | 'not_startable'
  | 'not_undoable'
  | 'unsupported_config'
  | 'unsupported_graph'
  /** Never a JSON code: setMatchStartAtomicallyV2 maps SQLSTATE ZC001 (M33). */
  | 'court_disabled'
  | 'unknown';

/** M33 §3.4: the court guard triggers raise this SQLSTATE, message only. */
const COURT_DISABLED_SQLSTATE = 'ZC001';
function courtDisabledError(error: { code?: string } | null): boolean {
  return error !== null && error.code === COURT_DISABLED_SQLSTATE;
}

export type AtomicMatchStartResult =
  | { ok: true; code: 'applied'; action: AtomicMatchStartAction; actualStartedAt: string | null; revision: number }
  | { ok: false; code: AtomicMatchStartFailureCode };

export interface NextScore {
  scoreA: number;
  scoreB: number;
  endScores: readonly EndScore[] | null;
  status: MatchStatus;
}

export type AtomicScoreFailureCode =
  | 'not_owner'
  | 'invalid_payload'
  | 'stale_revision'
  | 'stale_target'
  | 'unsupported_graph'
  | 'no_change'
  | 'invalid_transaction_state'
  | 'not_published'
  | 'advancement_tie'
  | 'advancement_incomplete'
  /** Never a JSON code: correctMatchScoreAtomicallyV2 maps SQLSTATE ZC001 (M33). */
  | 'court_disabled'
  | 'unknown';

export type AtomicScoreCorrectionResult =
  | { ok: true; code: 'applied'; revision: number; updatedMatchCount: number }
  | { ok: false; code: 'blocked_dependency'; blocked: { stageId: string; matchKey: string }[] }
  | { ok: false; code: AtomicScoreFailureCode };

export function buildAtomicScoreCorrectionPayload(
  expected: AtomicScoreExpected,
  next: NextScore,
) {
  return {
    version: 1 as const,
    target: {
      expected: {
        id: expected.id,
        tournament_id: expected.tournamentId,
        division_id: expected.divisionId,
        stage_id: expected.stageId,
        match_key: expected.matchKey,
        team_a_id: expected.teamAId,
        team_b_id: expected.teamBId,
        score_a: expected.scoreA,
        score_b: expected.scoreB,
        end_scores: expected.endScores === null ? null : writeEndScores(expected.endScores),
        status: expected.status,
      },
      next: {
        score_a: next.scoreA,
        score_b: next.scoreB,
        end_scores: next.endScores === null ? null : writeEndScores(next.endScores),
        status: next.status,
      },
    },
  };
}

type AtomicMatchPayload = {
  match_key: string;
  round_no: number;
  group_no: number | null;
  team_a_id: string | null;
  team_b_id: string | null;
  court_no: number | null;
  scheduled_at: string | null;
  exact_time: boolean;
  conditional: boolean;
  match_no: number | null;
};

type AtomicEntryPayload = {
  team_id: string;
  group_no: number | null;
  seed_in_stage: number | null;
};

type SwissRoundMatchPayload = {
  tournament_id: string;
  division_id: string;
  stage_id: string;
  match_key: string;
  round_no: number;
  group_no: number | null;
  team_a_id: string | null;
  team_b_id: string | null;
  court_no: number | null;
  scheduled_at: string | null;
  exact_time: boolean;
  conditional: boolean;
  match_no: number | null;
};

export type SwissRoundWriteResult =
  | { ok: true; revision: number; inserted: number }
  | { ok: false; error: string };

export const SWISS_ROUND_STALE_ERROR = '賽程已變更，請重新整理後再抽下一輪。';
const SWISS_ROUND_VERSION_ERROR = '賽程版本已達上限，無法抽下一輪。';

/** Keep Swiss rows on the exact wire allowlist accepted by persist_swiss_round_v1. */
export function buildSwissRoundPayload(
  rows: readonly TablesInsert<'matches'>[],
): SwissRoundMatchPayload[] {
  return rows.map((row) => ({
    tournament_id: row.tournament_id,
    division_id: row.division_id,
    stage_id: row.stage_id,
    match_key: row.match_key,
    round_no: row.round_no,
    group_no: row.group_no ?? null,
    team_a_id: row.team_a_id ?? null,
    team_b_id: row.team_b_id ?? null,
    court_no: row.court_no ?? null,
    scheduled_at: row.scheduled_at ?? null,
    exact_time: row.exact_time ?? false,
    conditional: row.conditional ?? false,
    match_no: row.match_no ?? null,
  }));
}

export type AtomicSchedulePayload = {
  version: 1;
  stages: {
    stage_id: string;
    matches: AtomicMatchPayload[];
    replace_entries: boolean;
    entries: AtomicEntryPayload[];
    draw_snapshot?: DrawSnapshot;
  }[];
};

export interface PersistedDraw {
  stageId: string;
  version: number;
  snapshot: DrawSnapshot;
}

export type AtomicScheduleWriteResult =
  | { ok: true; revision: number; matchCount: number; entryCount: number; draws: PersistedDraw[] }
  | { ok: false; error: string };

export type RedrawStageFailureCode =
  | 'not_found'
  | 'stale_revision'
  | 'tournament_published'
  | 'invalid_reason'
  | 'affected_results'
  | 'draw_not_found'
  | 'version_exhausted'
  | 'invalid_payload'
  | 'invalid_transaction_state'
  | 'unknown';

export type RedrawStageResult =
  | { ok: true; revision: number; stageId: string; version: number; snapshot: DrawSnapshot }
  | { ok: false; code: RedrawStageFailureCode };

export type StagePlanWritePayload = {
  version: 1;
  stages: {
    existing_stage_id: string | null;
    name: string;
    format: StagePlanDraft['stages'][number]['config']['format'];
    config: ReturnType<typeof toStoredConfig>;
  }[];
};

export type StagePlanWriteResult =
  /** `clearedDrawStageIds` is present only when the RPC cleared draws (M2). */
  | { ok: true; revision: number; stageCount: number; clearedDrawStageIds?: string[] }
  | { ok: false; error: string; code?: 'stale_revision' };

export function buildStagePlanWritePayload(draft: StagePlanDraft): StagePlanWritePayload {
  return {
    version: 1,
    stages: draft.stages.map((stage) => ({
      existing_stage_id: stage.existingStageId,
      name: stage.name,
      format: stage.config.format,
      config: toStoredConfig(stage.config),
    })),
  };
}

export function readStagePlanWriteResponse(
  raw: unknown,
  expectedRevision: number,
  expectedStageCount: number,
): StagePlanWriteResult {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  if (raw.ok) {
    const hasClearedDraws = Object.prototype.hasOwnProperty.call(raw, 'clearedDrawStageIds');
    const clearedDrawStageIds = raw.clearedDrawStageIds;
    if (
      !hasExactKeys(raw, [
        'version', 'ok', 'code', 'revision', 'stage_count',
        ...(hasClearedDraws ? ['clearedDrawStageIds'] : []),
      ]) ||
      (hasClearedDraws && (
        !Array.isArray(clearedDrawStageIds) || clearedDrawStageIds.length === 0 ||
        !clearedDrawStageIds.every(isCanonicalUuid) ||
        new Set(clearedDrawStageIds).size !== clearedDrawStageIds.length
      )) ||
      raw.code !== 'applied' ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision !== expectedRevision + 1 ||
      !Number.isSafeInteger(raw.stage_count) ||
      raw.stage_count !== expectedStageCount
    ) {
      return { ok: false, error: GENERIC_WRITE_ERROR };
    }

    return {
      ok: true,
      revision: raw.revision as number,
      stageCount: raw.stage_count as number,
      ...(hasClearedDraws ? { clearedDrawStageIds: [...(clearedDrawStageIds as string[])] } : {}),
    };
  }

  if (!hasExactKeys(raw, ['version', 'ok', 'code']) || typeof raw.code !== 'string') {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  switch (raw.code) {
    case 'tournament_published':
      return { ok: false, error: TOURNAMENT_PUBLISHED_ERROR };
    case 'stale_revision':
      return {
        ok: false,
        code: 'stale_revision',
        error: '階段規劃剛剛被其他分頁更新。請先比較最新版本，再選擇採用最新版或明確覆寫。',
      };
    case 'existing_matches':
      return {
        ok: false,
        error: '這個組別已經產生賽程，不能整批替換階段規劃。請先使用既有的安全賽程流程。',
      };
    case 'not_owner':
    case 'wrong_division':
    case 'invalid_payload':
    default:
      return { ok: false, error: GENERIC_WRITE_ERROR };
  }
}

/**
 * Close the generated engine output over the RPC's v1 allowlist.
 *
 * In particular, match `id`, scores, per-end scores and status have no route
 * into this object. A generated NULL participant is kept as JSON null; the RPC
 * interprets that as “preserve the committed participant”, not “clear it”.
 */
export function buildAtomicSchedulePayload(
  generated: readonly GeneratedStage[],
): AtomicSchedulePayload {
  return {
    version: 1,
    stages: generated.map((entry) => {
      const replaceEntries = entry.entryRows.length > 0;

      return {
        stage_id: entry.stage.id,
        matches: entry.rows.map((row) => ({
          match_key: row.match_key,
          round_no: row.round_no,
          group_no: row.group_no ?? null,
          team_a_id: row.team_a_id ?? null,
          team_b_id: row.team_b_id ?? null,
          court_no: row.court_no ?? null,
          scheduled_at: row.scheduled_at ?? null,
          exact_time: row.exact_time ?? false,
          conditional: row.conditional ?? false,
          match_no: row.match_no ?? null,
        })),
        replace_entries: replaceEntries,
        entries: replaceEntries
          ? entry.entryRows.map((row) => ({
              team_id: row.team_id,
              group_no: row.group_no ?? null,
              seed_in_stage: row.seed_in_stage ?? null,
            }))
          : [],
        ...(entry.drawSnapshot === undefined ? {} : { draw_snapshot: entry.drawSnapshot }),
      };
    }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function hasOptionalAdjustedKey(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const hasAdjusted = Object.prototype.hasOwnProperty.call(value, 'adjusted');
  if (!hasAdjusted) return hasExactKeys(value, keys);
  return value.adjusted === true && hasExactKeys(value, [...keys, 'adjusted']);
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function isCanonicalUuid(value: unknown): value is string {
  return isUuid(value) && value === value.toLowerCase();
}

function isCanonicalUuidList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 2 && value.length <= 20_000 &&
    value.every(isCanonicalUuid) &&
    value.every((id, index) => index === 0 || value[index - 1] < id) &&
    new Set(value).size === value.length;
}

/** Parse the database's closed snapshot contract without trusting JSONB. */
export function readDrawSnapshot(raw: unknown): DrawSnapshot | null {
  if (!isRecord(raw) || raw.version !== 1 || !isCanonicalUuidList(raw.inputTeamIds)) return null;

  if (raw.kind === 'groups') {
    if (
      !hasOptionalAdjustedKey(raw, ['version', 'kind', 'method', 'sameUnit', 'groupCount', 'inputTeamIds', 'groups']) ||
      (raw.method !== 'random' && raw.method !== 'seed') ||
      (raw.sameUnit !== 'separate' && raw.sameUnit !== 'allow') ||
      !Number.isSafeInteger(raw.groupCount) ||
      (raw.groupCount as number) < 1 ||
      (raw.groupCount as number) > 32 ||
      !Array.isArray(raw.groups) ||
      raw.groups.length !== raw.groupCount ||
      !raw.groups.every((group) => Array.isArray(group) && group.length >= 2 && group.every(isCanonicalUuid))
    ) {
      return null;
    }

    const groups = raw.groups as string[][];
    const flattened = groups.flat();
    if (
      flattened.length !== raw.inputTeamIds.length ||
      new Set(flattened).size !== flattened.length ||
      flattened.some((id) => !(raw.inputTeamIds as string[]).includes(id))
    ) {
      return null;
    }

    return {
      version: 1,
      kind: 'groups',
      method: raw.method,
      sameUnit: raw.sameUnit,
      groupCount: raw.groupCount as number,
      inputTeamIds: [...raw.inputTeamIds],
      groups: groups.map((group) => [...group]),
      ...(raw.adjusted === true ? { adjusted: true as const } : {}),
    };
  }

  if (raw.kind === 'group_double_elim') {
    if (
      !hasOptionalAdjustedKey(raw, [
        'version', 'kind', 'method', 'sameUnit', 'groupCount', 'inputTeamIds', 'groups', 'bracketOrders',
      ]) ||
      (raw.method !== 'random' && raw.method !== 'seed') ||
      (raw.sameUnit !== 'separate' && raw.sameUnit !== 'allow') ||
      !Number.isSafeInteger(raw.groupCount) ||
      (raw.groupCount as number) < 2 ||
      (raw.groupCount as number) > 32 ||
      !Array.isArray(raw.groups) ||
      raw.groups.length !== raw.groupCount ||
      !raw.groups.every((group) => Array.isArray(group) && group.length >= 2 && group.every(isCanonicalUuid)) ||
      !Array.isArray(raw.bracketOrders) ||
      raw.bracketOrders.length !== raw.groupCount ||
      !raw.bracketOrders.every((order) => Array.isArray(order) && order.every(isCanonicalUuid))
    ) {
      return null;
    }

    const groups = raw.groups as string[][];
    const bracketOrders = raw.bracketOrders as string[][];
    const flattened = groups.flat();
    if (
      flattened.length !== raw.inputTeamIds.length ||
      new Set(flattened).size !== flattened.length ||
      flattened.some((id) => !(raw.inputTeamIds as string[]).includes(id)) ||
      bracketOrders.some((order, index) =>
        order.length !== groups[index].length ||
        new Set(order).size !== order.length ||
        order.some((id) => !groups[index].includes(id)),
      )
    ) {
      return null;
    }

    return {
      version: 1,
      kind: 'group_double_elim',
      method: raw.method,
      sameUnit: raw.sameUnit,
      groupCount: raw.groupCount as number,
      inputTeamIds: [...raw.inputTeamIds],
      groups: groups.map((group) => [...group]),
      bracketOrders: bracketOrders.map((order) => [...order]),
      ...(raw.adjusted === true ? { adjusted: true as const } : {}),
    };
  }

  if (
    (raw.kind !== 'bracket' && raw.kind !== 'swiss') ||
    !hasOptionalAdjustedKey(raw, ['version', 'kind', 'inputTeamIds', 'order']) ||
    !Array.isArray(raw.order) ||
    raw.order.length !== raw.inputTeamIds.length ||
    !raw.order.every(isCanonicalUuid) ||
    new Set(raw.order).size !== raw.order.length ||
    raw.order.some((id) => !(raw.inputTeamIds as string[]).includes(id))
  ) {
    return null;
  }

  return {
    version: 1,
    kind: raw.kind,
    inputTeamIds: [...raw.inputTeamIds],
    order: [...raw.order],
    ...(raw.adjusted === true ? { adjusted: true as const } : {}),
  };
}

export function drawSnapshotsEqual(left: DrawSnapshot, right: DrawSnapshot): boolean {
  if (left.kind !== right.kind || left.version !== right.version ||
      left.adjusted !== right.adjusted ||
      left.inputTeamIds.length !== right.inputTeamIds.length ||
      left.inputTeamIds.some((id, index) => id !== right.inputTeamIds[index])) return false;

  if ('order' in left && 'order' in right) {
    return left.order.length === right.order.length && left.order.every((id, index) => id === right.order[index]);
  }
  if (left.kind === 'group_double_elim' && right.kind === 'group_double_elim') {
    return left.method === right.method && left.sameUnit === right.sameUnit &&
      left.groupCount === right.groupCount &&
      left.groups.length === right.groups.length &&
      left.groups.every((group, index) =>
        group.length === right.groups[index].length && group.every((id, member) => id === right.groups[index][member]),
      ) && left.bracketOrders.length === right.bracketOrders.length &&
      left.bracketOrders.every((order, index) =>
        order.length === right.bracketOrders[index].length &&
        order.every((id, member) => id === right.bracketOrders[index][member]),
      );
  }
  if (left.kind !== 'groups' || right.kind !== 'groups') return false;
  return left.method === right.method && left.sameUnit === right.sameUnit &&
    left.groupCount === right.groupCount && left.groups.length === right.groups.length &&
    left.groups.every((group, index) =>
      group.length === right.groups[index].length && group.every((id, member) => id === right.groups[index][member]),
    );
}

function readPersistedDraws(raw: unknown): PersistedDraw[] | null {
  if (!Array.isArray(raw) || raw.length > 20_000) return null;
  const stageIds = new Set<string>();
  const draws: PersistedDraw[] = [];
  for (const entry of raw) {
    if (
      !isRecord(entry) || !hasExactKeys(entry, ['stage_id', 'version', 'snapshot']) ||
      !isCanonicalUuid(entry.stage_id) || stageIds.has(entry.stage_id) ||
      !Number.isSafeInteger(entry.version) || (entry.version as number) < 1
    ) return null;
    const snapshot = readDrawSnapshot(entry.snapshot);
    if (snapshot === null) return null;
    stageIds.add(entry.stage_id);
    draws.push({ stageId: entry.stage_id, version: entry.version as number, snapshot });
  }
  return draws;
}

/** Read current owner-visible draw snapshots; malformed rows are treated as unusable. */
export interface CurrentStageDrawRecord {
  drawVersion: number;
  snapshot: DrawSnapshot;
}

export async function listCurrentDrawRecords(
  tournamentId: string,
): Promise<Readonly<Record<string, CurrentStageDrawRecord>>> {
  if (!isUuid(tournamentId)) throw new Error('Invalid tournament id.');
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('stage_draws')
    .select('stage_id,version,snapshot')
    .eq('tournament_id', tournamentId)
    .eq('is_current', true);
  if (error) {
    console.error('[stages] current draw list failed:', error.code, error.message);
    throw new Error('無法載入抽籤快照。');
  }

  const snapshots: Record<string, CurrentStageDrawRecord> = {};
  const seen = new Set<string>();
  for (const row of data ?? []) {
    if (!isUuid(row.stage_id) || seen.has(row.stage_id)
      || !Number.isSafeInteger(row.version) || row.version < 1) {
      throw new Error('抽籤快照資料不一致。');
    }
    seen.add(row.stage_id);
    const snapshot = readDrawSnapshot(row.snapshot);
    if (snapshot !== null) snapshots[row.stage_id] = { drawVersion: row.version, snapshot };
  }
  return snapshots;
}

export async function listCurrentDrawSnapshots(
  tournamentId: string,
): Promise<Readonly<Record<string, DrawSnapshot>>> {
  const records = await listCurrentDrawRecords(tournamentId);
  return Object.fromEntries(
    Object.entries(records).map(([stageId, record]) => [stageId, record.snapshot]),
  );
}

/** An advancement snapshot is a different closed DTO from the S9a draw kinds. */
export function readAdvancementDrawSnapshot(raw: unknown): AdvancementDrawSnapshot | null {
  if (!isRecord(raw) || !hasExactKeys(raw, [
    'version', 'kind', 'method', 'pairingRule', 'byeRule', 'sourceGroupCount',
    'inputTeamIds', 'qualified', 'fillers', 'seeds', 'byeTeamIds', 'firstRound',
  ]) || raw.version !== 1 || raw.kind !== 'advancement' ||
      (raw.method !== 'draw-v1' && raw.method !== 'fill-best-next') ||
      raw.pairingRule !== 'draw-v1' ||
      (raw.byeRule !== null && raw.byeRule !== 'draw' && raw.byeRule !== 'fill-best-next') ||
      !Number.isSafeInteger(raw.sourceGroupCount) || (raw.sourceGroupCount as number) < 2 ||
      !isCanonicalUuidList(raw.inputTeamIds) ||
      !Array.isArray(raw.qualified) || !Array.isArray(raw.fillers) ||
      !Array.isArray(raw.seeds) || !Array.isArray(raw.byeTeamIds) ||
      !Array.isArray(raw.firstRound)) return null;

  const ranked = (row: unknown) => isRecord(row) &&
    typeof row.teamId === 'string' && isCanonicalUuid(row.teamId) &&
    Number.isSafeInteger(row.group) && (row.group as number) >= 1 &&
    Number.isSafeInteger(row.rank) && (row.rank as number) >= 1;
  if (!raw.qualified.every((row) => ranked(row) && hasExactKeys(row, ['teamId', 'group', 'rank'])) ||
      !raw.fillers.every((row) => ranked(row) && hasExactKeys(row, ['teamId', 'group', 'rank', 'order']) &&
        Number.isSafeInteger(row.order) && row.order >= 1) ||
      !raw.seeds.every((row) => ranked(row) && hasExactKeys(row, ['seed', 'teamId', 'group', 'rank', 'source']) &&
        Number.isSafeInteger(row.seed) && row.seed >= 1 && (row.source === 'qualified' || row.source === 'fill')) ||
      !raw.byeTeamIds.every(isCanonicalUuid) ||
      !raw.firstRound.every((row) => isRecord(row) &&
        hasExactKeys(row, ['matchKey', 'teamAId', 'teamBId']) &&
        typeof row.matchKey === 'string' &&
        (row.teamAId === null || isCanonicalUuid(row.teamAId)) &&
        (row.teamBId === null || isCanonicalUuid(row.teamBId)))) return null;

  // #170: jsonb reorders object keys. Rebuild every object in the declared key
  // order so planNextStageDraw's JSON comparisons see the saved draw as equal.
  const snapshot = raw as unknown as AdvancementDrawSnapshot;
  return {
    version: snapshot.version,
    kind: snapshot.kind,
    method: snapshot.method,
    pairingRule: snapshot.pairingRule,
    byeRule: snapshot.byeRule,
    sourceGroupCount: snapshot.sourceGroupCount,
    inputTeamIds: [...snapshot.inputTeamIds],
    qualified: snapshot.qualified.map((row) => ({ teamId: row.teamId, group: row.group, rank: row.rank })),
    fillers: snapshot.fillers.map((row) => ({
      teamId: row.teamId, group: row.group, rank: row.rank, order: row.order,
    })),
    seeds: snapshot.seeds.map((row) => ({
      seed: row.seed, teamId: row.teamId, group: row.group, rank: row.rank, source: row.source,
    })),
    byeTeamIds: [...snapshot.byeTeamIds],
    firstRound: snapshot.firstRound.map((row) => ({
      matchKey: row.matchKey, teamAId: row.teamAId, teamBId: row.teamBId,
    })),
  };
}

export async function readCurrentAdvancementSnapshot(
  tournamentId: string,
  targetStageId: string,
): Promise<AdvancementDrawSnapshot | null> {
  if (!isUuid(tournamentId) || !isUuid(targetStageId)) throw new Error('Invalid stage scope.');
  const supabase = await createClient();
  const { data, error } = await supabase.from('stage_draws')
    .select('snapshot').eq('tournament_id', tournamentId)
    .eq('stage_id', targetStageId).eq('is_current', true);
  if (error || data === null || data.length > 1) throw new Error('無法載入晉級抽籤快照。');
  if (data.length === 0) return null;
  const snapshot = readAdvancementDrawSnapshot(data[0].snapshot);
  if (snapshot === null) throw new Error('晉級抽籤快照資料不一致。');
  return snapshot;
}

/** Most recent draw, only when its last audit records that exact version's withdrawal. */
export async function readWithdrawnAdvancementSnapshot(
  tournamentId: string,
  targetStageId: string,
): Promise<{ snapshot: AdvancementDrawSnapshot; version: number } | null> {
  if (!isUuid(tournamentId) || !isUuid(targetStageId)) throw new Error('Invalid stage scope.');
  const supabase = await createClient();
  const { data: draws, error: drawError } = await supabase.from('stage_draws')
    .select('snapshot,version,is_current').eq('tournament_id', tournamentId)
    .eq('stage_id', targetStageId).order('version', { ascending: false }).limit(1);
  if (drawError) throw new Error('無法載入晉級抽籤快照。');
  const draw = draws?.[0];
  if (!draw || draw.is_current !== false) return null;
  const snapshot = readAdvancementDrawSnapshot(draw.snapshot);
  if (!snapshot) return null;
  const { data: audits, error: auditError } = await supabase.from('stage_draw_audits')
    .select('reason,prev_version,next_version').eq('tournament_id', tournamentId)
    .eq('stage_id', targetStageId).order('created_at', { ascending: false })
    .order('id', { ascending: false }).limit(1);
  if (auditError) throw new Error('無法載入抽籤紀錄。');
  const audit = audits?.[0];
  return audit?.reason === '撤回晉級' && audit.next_version === null && audit.prev_version === draw.version
    ? { snapshot, version: draw.version } : null;
}

export interface StageDrawAuditRecord {
  id: string;
  stageName: string;
  actor: string | null;
  reason: string;
  previousVersion: number | null;
  nextVersion: number | null;
  createdAt: string;
}

/** Read a bounded owner-visible redraw history for the stage confirmation dialog. */
export async function listStageDrawAuditHistory(
  tournamentId: string,
  stageId: string,
): Promise<StageDrawAuditRecord[]> {
  if (!isUuid(tournamentId) || !isUuid(stageId)) throw new Error('Invalid draw audit ids.');

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('stage_draw_audits')
    .select('id,stage_name,actor,reason,prev_version,next_version,created_at')
    .eq('tournament_id', tournamentId)
    .eq('stage_id', stageId)
    .order('created_at', { ascending: false })
    .limit(20);

  if (error) {
    console.error('[stages] draw audit list failed:', error.code, error.message);
    throw new Error('無法載入抽籤紀錄。');
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    stageName: row.stage_name,
    actor: row.actor,
    reason: row.reason,
    previousVersion: row.prev_version,
    nextVersion: row.next_version,
    createdAt: row.created_at,
  }));
}

/** Resolve a stage's parent tournament through the caller's RLS-scoped client. */
export async function readTournamentIdForStage(stageId: string): Promise<string | null> {
  if (!isUuid(stageId)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('stages')
    .select('tournament_id')
    .eq('id', stageId)
    .maybeSingle();
  if (error) {
    console.error('[stages] stage tournament lookup failed:', error.code, error.message);
    throw new Error('無法載入賽制階段。');
  }
  return data?.tournament_id ?? null;
}

export function readAtomicScoreCorrectionResponse(
  raw: unknown,
  expectedRevision?: number,
): AtomicScoreCorrectionResult {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean' || typeof raw.code !== 'string') {
    return { ok: false, code: 'unknown' };
  }
  if (raw.ok) {
    if (!hasExactKeys(raw, ['version','ok','code','revision','updated_match_count'])
      || raw.code !== 'applied'
      || !Number.isSafeInteger(raw.revision) || (expectedRevision !== undefined && raw.revision !== expectedRevision + 1)
      || !Number.isSafeInteger(raw.updated_match_count) || (raw.updated_match_count as number) < 1) {
      return { ok: false, code: 'unknown' };
    }
    return { ok: true, code: 'applied', revision: raw.revision as number, updatedMatchCount: raw.updated_match_count as number };
  }
  if (raw.code === 'blocked_dependency') {
    if (!hasExactKeys(raw, ['version','ok','code','blocked']) || !Array.isArray(raw.blocked)
      || raw.blocked.length < 1 || raw.blocked.length > 8) {
      return { ok: false, code: 'unknown' };
    }
    const blocked: { stageId: string; matchKey: string }[] = [];
    for (const item of raw.blocked) {
      if (!isRecord(item) || !hasExactKeys(item, ['stage_id','match_key'])
        || !isUuid(item.stage_id) || typeof item.match_key !== 'string'
        || item.match_key.length < 1 || item.match_key.length > 128) {
        return { ok: false, code: 'unknown' };
      }
      blocked.push({ stageId: item.stage_id, matchKey: item.match_key });
    }
    if (new Set(blocked.map((item) => `${item.stageId}:${item.matchKey}`)).size !== blocked.length) {
      return { ok: false, code: 'unknown' };
    }
    return { ok: false, code: 'blocked_dependency', blocked };
  }
  if (!hasExactKeys(raw, ['version','ok','code'])) return { ok: false, code: 'unknown' };
  const allowed: AtomicScoreFailureCode[] = ['not_owner','invalid_payload','stale_revision','stale_target','unsupported_graph','no_change','invalid_transaction_state','not_published','advancement_tie','advancement_incomplete'];
  return allowed.includes(raw.code as AtomicScoreFailureCode)
    ? { ok: false, code: raw.code as AtomicScoreFailureCode }
    : { ok: false, code: 'unknown' };
}

export async function correctMatchScoreAtomically(
  tournamentId: string,
  expectedRevision: number,
  expected: AtomicScoreExpected,
  next: NextScore,
): Promise<AtomicScoreCorrectionResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return { ok: false, code: 'unknown' };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('correct_match_score_v1', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
    p_payload: buildAtomicScoreCorrectionPayload(expected, next),
  });
  if (error) {
    console.error('[stages] atomic score correction failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readAtomicScoreCorrectionResponse(data, expectedRevision);
}

export function readAtomicMatchStartResponse(
  raw: unknown,
  expectedRevision: number | undefined,
  action: AtomicMatchStartAction,
): AtomicMatchStartResult {
  if ((expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || !Number.isSafeInteger(expectedRevision + 1)))
    || !isRecord(raw) || raw.version !== 1
    || typeof raw.ok !== 'boolean' || typeof raw.code !== 'string') {
    return { ok: false, code: 'unknown' };
  }
  if (raw.ok) {
    if (!hasExactKeys(raw, ['version', 'ok', 'code', 'action', 'revision', 'actual_started_at'])
      || raw.code !== 'applied' || raw.action !== action
      || !Number.isSafeInteger(raw.revision) || (expectedRevision !== undefined && raw.revision !== expectedRevision + 1)
      || (action === 'start'
        ? typeof raw.actual_started_at !== 'string'
        : raw.actual_started_at !== null)) {
      return { ok: false, code: 'unknown' };
    }
    return {
      ok: true,
      code: 'applied',
      action,
      actualStartedAt: raw.actual_started_at as string | null,
      revision: raw.revision as number,
    };
  }
  if (!hasExactKeys(raw, ['version', 'ok', 'code'])) return { ok: false, code: 'unknown' };
  const allowed: AtomicMatchStartFailureCode[] = [
    'invalid_payload', 'not_owner', 'invalid_transaction_state', 'stale_revision',
    'not_published', 'stale_target', 'not_startable', 'not_undoable',
    'unsupported_config', 'unsupported_graph',
  ];
  return allowed.includes(raw.code as AtomicMatchStartFailureCode)
    ? { ok: false, code: raw.code as AtomicMatchStartFailureCode }
    : { ok: false, code: 'unknown' };
}

export async function setMatchStartAtomically(
  tournamentId: string,
  expectedRevision: number,
  action: AtomicMatchStartAction,
  expected: AtomicMatchStartExpected,
): Promise<AtomicMatchStartResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || !Number.isSafeInteger(expectedRevision + 1)) return { ok: false, code: 'unknown' };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('set_match_start_v1', {
      p_tournament_id: tournamentId,
      p_expected_revision: expectedRevision,
      p_payload: {
        version: 1,
        action,
        expected: {
          id: expected.id,
          tournament_id: expected.tournamentId,
          division_id: expected.divisionId,
          stage_id: expected.stageId,
          match_key: expected.matchKey,
          team_a_id: expected.teamAId,
          team_b_id: expected.teamBId,
          score_a: expected.scoreA,
          score_b: expected.scoreB,
          end_scores: expected.endScores === null ? null : writeEndScores(expected.endScores),
          status: expected.status,
          actual_started_at: expected.actualStartedAt,
        },
      },
    });
    if (error) return { ok: false, code: 'unknown' };
    return readAtomicMatchStartResponse(data, expectedRevision, action);
  } catch {
    return { ok: false, code: 'unknown' };
  }
}

export async function correctMatchScoreAtomicallyV2(
  tournamentId: string,
  expectedRevision: number,
  expected: AtomicScoreExpected & { actualStartedAt: string | null },
  next: NextScore,
  forfeitSide?: 'a' | 'b',
): Promise<AtomicScoreCorrectionResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return { ok: false, code: 'unknown' };
  const payload = buildAtomicScoreCorrectionPayload(expected, next);
  const supabase = await createClient();
  const args = {
    p_tournament_id: tournamentId,
    p_payload: { ...payload, target: {
      ...payload.target,
      expected: { ...payload.target.expected, actual_started_at: expected.actualStartedAt },
    } },
  };
  let { data, error } = forfeitSide
    ? await supabase.rpc('forfeit_match_v1', { ...args, p_side: forfeitSide })
    : await supabase.rpc('correct_match_score_v2', args);
  if (forfeitSide && error && (error.code === 'PGRST202' || error.code === '42883')) {
    ({ data, error } = await supabase.rpc('correct_match_score_v2', args));
  }
  if (error) {
    if (courtDisabledError(error)) return { ok: false, code: 'court_disabled' };
    console.error('[stages] atomic score correction failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readAtomicScoreCorrectionResponse(data);
}

/**
 * M48 (U2): the exact `p_payload` correct_match_score_v2 receives, built the
 * same way as `correctMatchScoreAtomicallyV2`. The dry run and the
 * revision-bound save both use this one builder so they resolve the same input.
 */
export function buildAtomicScoreCorrectionPayloadV2(
  expected: AtomicScoreExpected & { actualStartedAt: string | null },
  next: NextScore,
) {
  const payload = buildAtomicScoreCorrectionPayload(expected, next);
  return { ...payload, target: {
    ...payload.target,
    expected: { ...payload.target.expected, actual_started_at: expected.actualStartedAt },
  } };
}

export type ScoreAdvancementPreviewFailureCode =
  | 'not_owner' | 'invalid_payload' | 'stale_revision' | 'stale_target' | 'no_change' | 'not_published'
  | 'version_exhausted' | 'invalid_transaction_state' | 'advancement_tie' | 'advancement_incomplete'
  | 'unsupported_graph' | 'unknown';
export interface ScoreAdvancementBlockedMatch { stageId: string; matchId: string; matchKey: string; matchNo: number | null }
export interface ScoreAdvancementSwap { outTeamId: string; inTeamId: string; seedInStage: number | null; groupNo: number | null }
export type ScoreAdvancementPreview =
  | {
    ok: true; revision: number; receivingFormat: string | null; blocked: ScoreAdvancementBlockedMatch[];
    truncated: boolean; swaps: ScoreAdvancementSwap[]; relabeled: boolean;
  }
  | { ok: false; code: ScoreAdvancementPreviewFailureCode; receivingFormat?: string | null };

const PREVIEW_FAILURE_CODES: readonly ScoreAdvancementPreviewFailureCode[] = [
  'not_owner', 'invalid_payload', 'stale_revision', 'stale_target', 'no_change', 'not_published',
  'version_exhausted', 'invalid_transaction_state', 'advancement_tie', 'advancement_incomplete', 'unsupported_graph',
];
const nullableCount = (value: unknown): value is number | null =>
  value === null || (Number.isSafeInteger(value) && (value as number) >= 0);

/** Closed-shape reader for preview_score_advancement_v1; anything else is `unknown`. */
export function readScoreAdvancementPreview(raw: unknown, expectedRevision: number): ScoreAdvancementPreview {
  const unknown = { ok: false as const, code: 'unknown' as const };
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') return unknown;
  if (!raw.ok) {
    const withFormat = hasExactKeys(raw, ['version', 'ok', 'code', 'receiving_format']);
    if ((!withFormat && !hasExactKeys(raw, ['version', 'ok', 'code']))
      || (withFormat && raw.receiving_format !== null && typeof raw.receiving_format !== 'string')
      || !PREVIEW_FAILURE_CODES.includes(raw.code as ScoreAdvancementPreviewFailureCode)) return unknown;
    const code = raw.code as ScoreAdvancementPreviewFailureCode;
    return withFormat ? { ok: false, code, receivingFormat: raw.receiving_format as string | null } : { ok: false, code };
  }
  if (!hasExactKeys(raw, ['version', 'ok', 'revision', 'receiving_format', 'blocked', 'truncated', 'swaps', 'relabeled'])
    || raw.revision !== expectedRevision
    || (raw.receiving_format !== null && typeof raw.receiving_format !== 'string')
    || !Array.isArray(raw.blocked) || raw.blocked.length > 8 || typeof raw.truncated !== 'boolean'
    || (raw.truncated && raw.blocked.length !== 8)
    || !Array.isArray(raw.swaps) || typeof raw.relabeled !== 'boolean'
    || (raw.relabeled && raw.swaps.length > 0)) return unknown;
  const blocked: ScoreAdvancementBlockedMatch[] = [];
  for (const item of raw.blocked) {
    if (!isRecord(item) || !hasExactKeys(item, ['stage_id', 'match_id', 'match_key', 'match_no'])
      || !isUuid(item.stage_id) || !isUuid(item.match_id) || typeof item.match_key !== 'string'
      || item.match_key.length < 1 || item.match_key.length > 128 || !nullableCount(item.match_no)) return unknown;
    blocked.push({ stageId: item.stage_id, matchId: item.match_id, matchKey: item.match_key, matchNo: item.match_no });
  }
  if (new Set(blocked.map((item) => item.matchId)).size !== blocked.length) return unknown;
  const swaps: ScoreAdvancementSwap[] = [];
  for (const item of raw.swaps) {
    if (!isRecord(item) || !hasExactKeys(item, ['out_team_id', 'in_team_id', 'seed_in_stage', 'group_no'])
      || !isUuid(item.out_team_id) || !isUuid(item.in_team_id) || item.out_team_id === item.in_team_id
      || !nullableCount(item.seed_in_stage) || !nullableCount(item.group_no)) return unknown;
    swaps.push({ outTeamId: item.out_team_id, inTeamId: item.in_team_id, seedInStage: item.seed_in_stage, groupNo: item.group_no });
  }
  if (new Set(swaps.map((item) => item.outTeamId)).size !== swaps.length
    || new Set(swaps.map((item) => item.inTeamId)).size !== swaps.length) return unknown;
  return {
    ok: true, revision: expectedRevision, receivingFormat: raw.receiving_format as string | null,
    blocked, truncated: raw.truncated, swaps, relabeled: raw.relabeled,
  };
}

/** M48 (U2): read-only dry run, with the caller's own (user-scoped) client. */
export async function previewScoreAdvancement(
  tournamentId: string,
  revision: number,
  expected: AtomicScoreExpected & { actualStartedAt: string | null },
  next: NextScore,
): Promise<ScoreAdvancementPreview> {
  if (!Number.isSafeInteger(revision) || revision < 0) return { ok: false, code: 'unknown' };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('preview_score_advancement_v1', {
      p_tournament_id: tournamentId,
      p_payload: buildAtomicScoreCorrectionPayloadV2(expected, next),
      p_revision: revision,
    });
    if (error) {
      console.error('[stages] score advancement preview failed:', error.code, error.message);
      return { ok: false, code: 'unknown' };
    }
    return readScoreAdvancementPreview(data, revision);
  } catch {
    return { ok: false, code: 'unknown' };
  }
}

/** M48 (U2): correct_match_score_v2 bound to the revision the dry run saw. */
export async function correctMatchScoreAtRevision(
  tournamentId: string,
  expectedRevision: number,
  expected: AtomicScoreExpected & { actualStartedAt: string | null },
  next: NextScore,
): Promise<AtomicScoreCorrectionResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) return { ok: false, code: 'unknown' };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('correct_match_score_at_revision_v1', {
    p_tournament_id: tournamentId,
    p_payload: buildAtomicScoreCorrectionPayloadV2(expected, next),
    p_revision: expectedRevision,
  });
  if (error) {
    if (courtDisabledError(error)) return { ok: false, code: 'court_disabled' };
    console.error('[stages] revision-bound score correction failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readAtomicScoreCorrectionResponse(data, expectedRevision);
}

export async function setMatchStartAtomicallyV2(
  tournamentId: string,
  expectedRevision: number,
  action: AtomicMatchStartAction,
  expected: AtomicMatchStartExpected,
): Promise<AtomicMatchStartResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || !Number.isSafeInteger(expectedRevision + 1)) return { ok: false, code: 'unknown' };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('set_match_start_v2', {
      p_tournament_id: tournamentId,
      p_payload: {
        version: 1,
        action,
        expected: {
          id: expected.id,
          tournament_id: expected.tournamentId,
          division_id: expected.divisionId,
          stage_id: expected.stageId,
          match_key: expected.matchKey,
          team_a_id: expected.teamAId,
          team_b_id: expected.teamBId,
          score_a: expected.scoreA,
          score_b: expected.scoreB,
          end_scores: expected.endScores === null ? null : writeEndScores(expected.endScores),
          status: expected.status,
          actual_started_at: expected.actualStartedAt,
        },
      },
    });
    if (error) return { ok: false, code: courtDisabledError(error) ? 'court_disabled' : 'unknown' };
    return readAtomicMatchStartResponse(data, undefined, action);
  } catch {
    return { ok: false, code: 'unknown' };
  }
}

export type StageStructureFailureCode =
  | 'not_found'
  | 'invalid_payload'
  | 'stale_revision'
  | 'invalid_transaction_state'
  | 'event_started'
  | 'tournament_published'
  | 'unknown';

export interface StageStructureStage {
  id: string;
  stageOrder: number;
}

export type StageStructurePreviewResult =
  | {
      ok: true;
      revision: number;
      stages: StageStructureStage[];
      clearMatchCount: number;
      blockedMatchKeys: string[];
      blockedCount: number;
    }
  | { ok: false; code: 'event_started'; startedCount: number }
  | { ok: false; code: Exclude<StageStructureFailureCode, 'event_started'> };

export type AtomicStageStructureChangeResult =
  | {
      ok: true;
      revision: number;
      clearedMatchCount: number;
      stages: StageStructureStage[];
    }
  | {
      ok: false;
      code: 'blocked';
      blockedMatchKeys: string[];
      blockedCount: number;
    }
  | { ok: false; code: 'event_started'; startedCount: number }
  | { ok: false; code: Exclude<StageStructureFailureCode, 'event_started'> };

type StageStructureRpcCode = Exclude<StageStructureFailureCode, 'unknown' | 'event_started'>;

const STAGE_STRUCTURE_RPC_CODES: readonly StageStructureRpcCode[] = [
  'not_found',
  'invalid_payload',
  'stale_revision',
  'invalid_transaction_state',
  'tournament_published',
];

function readEventStartedCount(raw: unknown): number | null {
  return Number.isSafeInteger(raw) && (raw as number) > 0 ? (raw as number) : null;
}

function readStageStructureStages(raw: unknown): StageStructureStage[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;

  const stages: StageStructureStage[] = [];
  const ids = new Set<string>();
  let previousStageOrder = 0;

  for (const stage of raw) {
    if (
      !isRecord(stage) ||
      !hasExactKeys(stage, ['id', 'stageOrder']) ||
      !isUuid(stage.id) ||
      !Number.isSafeInteger(stage.stageOrder) ||
      (stage.stageOrder as number) <= previousStageOrder ||
      ids.has(stage.id.toLowerCase())
    ) {
      return null;
    }

    ids.add(stage.id.toLowerCase());
    stages.push({ id: stage.id, stageOrder: stage.stageOrder as number });
    previousStageOrder = stage.stageOrder as number;
  }

  return stages;
}

function readStageStructureBlockedInfo(
  rawKeys: unknown,
  rawCount: unknown,
): { blockedMatchKeys: string[]; blockedCount: number } | null {
  if (
    !Array.isArray(rawKeys) ||
    rawKeys.length > 8 ||
    !Number.isSafeInteger(rawCount) ||
    (rawCount as number) < rawKeys.length
  ) {
    return null;
  }

  const blockedMatchKeys: string[] = [];

  for (const key of rawKeys) {
    if (
      typeof key !== 'string' ||
      key.length < 1 ||
      key.length > 128
    ) {
      return null;
    }

    blockedMatchKeys.push(key);
  }

  return { blockedMatchKeys, blockedCount: rawCount as number };
}

function readStageStructureFailureCode(
  raw: unknown,
): Exclude<StageStructureFailureCode, 'event_started'> {
  return typeof raw === 'string' && STAGE_STRUCTURE_RPC_CODES.includes(raw as StageStructureRpcCode)
    ? (raw as StageStructureRpcCode)
    : 'unknown';
}

/** Parse the complete, versioned preview response from preview_stage_structure_change. */
export function readStageStructurePreviewResponse(raw: unknown): StageStructurePreviewResult {
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.ok !== 'boolean') {
    return { ok: false, code: 'unknown' };
  }

  if (raw.ok) {
    const stages = readStageStructureStages(raw.stages);
    const blocked = readStageStructureBlockedInfo(raw.blockedMatchKeys, raw.blockedCount);
    if (
      !hasExactKeys(raw, [
        'version',
        'ok',
        'revision',
        'stages',
        'clearMatchCount',
        'blockedMatchKeys',
        'blockedCount',
      ]) ||
      !Number.isSafeInteger(raw.revision) ||
      (raw.revision as number) < 0 ||
      stages === null ||
      !Number.isSafeInteger(raw.clearMatchCount) ||
      (raw.clearMatchCount as number) < 0 ||
      (blocked !== null && blocked.blockedCount > (raw.clearMatchCount as number)) ||
      blocked === null
    ) {
      return { ok: false, code: 'unknown' };
    }

    return {
      ok: true,
      revision: raw.revision as number,
      stages,
      clearMatchCount: raw.clearMatchCount as number,
      ...blocked,
    };
  }

  if (raw.code === 'event_started') {
    if (!hasExactKeys(raw, ['version', 'ok', 'code', 'startedCount'])) {
      return { ok: false, code: 'unknown' };
    }
    const startedCount = readEventStartedCount(raw.startedCount);
    return startedCount === null
      ? { ok: false, code: 'unknown' }
      : { ok: false, code: 'event_started', startedCount };
  }

  if (!hasExactKeys(raw, ['version', 'ok', 'code'])) {
    return { ok: false, code: 'unknown' };
  }

  return { ok: false, code: readStageStructureFailureCode(raw.code) };
}

/** Parse the exact success, blocked, and generic error shapes of change_stage_structure. */
export function readAtomicStageStructureChangeResponse(
  raw: unknown,
  expectedRevision: number,
): AtomicStageStructureChangeResult {
  if (
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    !Number.isSafeInteger(expectedRevision + 1) ||
    !isRecord(raw) ||
    raw.version !== 1 ||
    typeof raw.ok !== 'boolean'
  ) {
    return { ok: false, code: 'unknown' };
  }

  if (raw.ok) {
    const stages = readStageStructureStages(raw.stages);
    if (
      !hasExactKeys(raw, ['version', 'ok', 'revision', 'clearedMatchCount', 'stages']) ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision !== expectedRevision + 1 ||
      !Number.isSafeInteger(raw.clearedMatchCount) ||
      (raw.clearedMatchCount as number) < 0 ||
      stages === null
    ) {
      return { ok: false, code: 'unknown' };
    }

    return {
      ok: true,
      revision: raw.revision as number,
      clearedMatchCount: raw.clearedMatchCount as number,
      stages,
    };
  }

  if (raw.code === 'blocked') {
    const blocked = readStageStructureBlockedInfo(raw.blockedMatchKeys, raw.blockedCount);
    return hasExactKeys(raw, ['version', 'ok', 'code', 'blockedMatchKeys', 'blockedCount']) &&
      blocked !== null && blocked.blockedCount > 0 && blocked.blockedMatchKeys.length > 0
      ? { ok: false, code: 'blocked', ...blocked }
      : { ok: false, code: 'unknown' };
  }

  if (raw.code === 'event_started') {
    if (!hasExactKeys(raw, ['version', 'ok', 'code', 'startedCount'])) {
      return { ok: false, code: 'unknown' };
    }
    const startedCount = readEventStartedCount(raw.startedCount);
    return startedCount === null
      ? { ok: false, code: 'unknown' }
      : { ok: false, code: 'event_started', startedCount };
  }

  if (!hasExactKeys(raw, ['version', 'ok', 'code'])) {
    return { ok: false, code: 'unknown' };
  }

  return { ok: false, code: readStageStructureFailureCode(raw.code) };
}

/** The structure RPC intentionally accepts only these two keys. */
export function buildStageStructureChangePayload(
  input: Pick<StageInput, 'format' | 'config'>,
): { format: StageInput['format']; config: ReturnType<typeof toStoredConfig> } {
  return { format: input.format, config: toStoredConfig(input.config) };
}

/** Read the safe, bounded preview before the director confirms a structure change. */
export async function previewStageStructureChange(
  tournamentId: string,
  divisionId: string,
  stageId: string,
): Promise<StageStructurePreviewResult> {
  if (!isUuid(tournamentId) || !isUuid(divisionId) || !isUuid(stageId)) {
    return { ok: false, code: 'unknown' };
  }

  try {
    const supabase = await createClient();
    const previewRpc = supabase.rpc.bind(supabase) as unknown as (
      functionName: 'preview_stage_structure_change',
      args: {
        p_tournament_id: string;
        p_division_id: string;
        p_stage_id: string;
      },
    ) => PromiseLike<{ data: unknown; error: { code: string; message: string } | null }>;
    const { data, error } = await previewRpc('preview_stage_structure_change', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
      p_stage_id: stageId,
    });

    if (error) {
      console.error('[stages] structure preview failed:', error.code, error.message);
      return { ok: false, code: 'unknown' };
    }

    return readStageStructurePreviewResponse(data);
  } catch (error) {
    console.error('[stages] structure preview failed:', error);
    return { ok: false, code: 'unknown' };
  }
}

/** Change one stage structure and clear its affected matches in one transaction. */
export async function changeStageStructureAtomically(
  tournamentId: string,
  divisionId: string,
  stageId: string,
  expectedRevision: number,
  change: Pick<StageInput, 'format' | 'config'>,
): Promise<AtomicStageStructureChangeResult> {
  if (
    !isUuid(tournamentId) ||
    !isUuid(divisionId) ||
    !isUuid(stageId) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    !Number.isSafeInteger(expectedRevision + 1)
  ) {
    return { ok: false, code: 'unknown' };
  }

  try {
    const supabase = await createClient();
    const changeRpc = supabase.rpc.bind(supabase) as unknown as (
      functionName: 'change_stage_structure',
      args: {
        p_tournament_id: string;
        p_division_id: string;
        p_stage_id: string;
        p_expected_revision: number;
        p_change: ReturnType<typeof buildStageStructureChangePayload>;
      },
    ) => PromiseLike<{ data: unknown; error: { code: string; message: string } | null }>;
    const { data, error } = await changeRpc('change_stage_structure', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
      p_stage_id: stageId,
      p_expected_revision: expectedRevision,
      p_change: buildStageStructureChangePayload(change),
    });

    if (error) {
      console.error('[stages] structure change failed:', error.code, error.message);
      return { ok: false, code: 'unknown' };
    }

    return readAtomicStageStructureChangeResponse(data, expectedRevision);
  } catch (error) {
    console.error('[stages] structure change failed:', error);
    return { ok: false, code: 'unknown' };
  }
}

/** Convert a closed RPC response into the repository's user-facing contract. */
export function readAtomicScheduleResponse(
  raw: unknown,
  expectedDraws?: readonly { stageId: string; snapshot: DrawSnapshot }[],
): AtomicScheduleWriteResult {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  if (raw.ok) {
    if (
      !hasExactKeys(raw, ['ok', 'revision', 'match_count', 'entry_count', 'draws']) ||
      typeof raw.revision !== 'number' ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision < 0 ||
      typeof raw.match_count !== 'number' ||
      !Number.isSafeInteger(raw.match_count) ||
      raw.match_count < 0 ||
      typeof raw.entry_count !== 'number' ||
      !Number.isSafeInteger(raw.entry_count) ||
      raw.entry_count < 0
    ) {
      return { ok: false, error: GENERIC_WRITE_ERROR };
    }

    const draws = readPersistedDraws(raw.draws);
    if (draws === null) return { ok: false, error: GENERIC_WRITE_ERROR };
    if (expectedDraws !== undefined) {
      const expectedByStage = new Map(expectedDraws.map((draw) => [draw.stageId, draw.snapshot]));
      if (
        expectedByStage.size !== expectedDraws.length ||
        draws.length !== expectedByStage.size ||
        draws.some((draw) => {
          const expected = expectedByStage.get(draw.stageId);
          return expected === undefined || !drawSnapshotsEqual(draw.snapshot, expected);
        })
      ) {
        return { ok: false, error: GENERIC_WRITE_ERROR };
      }
    }

    return {
      ok: true,
      revision: raw.revision,
      matchCount: raw.match_count,
      entryCount: raw.entry_count,
      draws,
    };
  }

  if (!hasExactKeys(raw, ['ok', 'code']) || typeof raw.code !== 'string') {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  switch (raw.code) {
    case 'tournament_published':
      return { ok: false, error: TOURNAMENT_PUBLISHED_ERROR };
    case 'stale_revision':
      return { ok: false, error: STALE_SCHEDULE_ERROR };
    case 'playing_matches':
      return { ok: false, error: '目前有比賽正在進行，不能重新產生賽程。' };
    case 'scored_match_removed':
      return { ok: false, error: '已有比分的對戰不在新賽程中，因此沒有寫入任何變更。' };
    case 'scored_match_teams_changed':
      return { ok: false, error: '新賽程會改變已有比分的對戰隊伍，因此沒有寫入任何變更。' };
    case 'version_exhausted':
      return { ok: false, error: '抽籤版本已達上限，無法產生賽程。' };
    case 'not_owner':
    case 'invalid_payload':
    default:
      return { ok: false, error: GENERIC_WRITE_ERROR };
  }
}

/** Convert the Swiss-round RPC's closed v1 response into a repository result. */
export function readSwissRoundWriteResponse(
  raw: unknown,
  expectedRevision: number,
): SwissRoundWriteResult {
  if (
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    !Number.isSafeInteger(expectedRevision + 1) ||
    !isRecord(raw) ||
    raw.version !== 1 ||
    typeof raw.ok !== 'boolean'
  ) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  if (raw.ok) {
    if (
      !hasExactKeys(raw, ['version', 'ok', 'revision', 'inserted']) ||
      typeof raw.revision !== 'number' ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision !== expectedRevision + 1 ||
      typeof raw.inserted !== 'number' ||
      !Number.isSafeInteger(raw.inserted) ||
      raw.inserted < 1
    ) {
      return { ok: false, error: GENERIC_WRITE_ERROR };
    }

    return { ok: true, revision: raw.revision, inserted: raw.inserted };
  }

  if (!hasExactKeys(raw, ['version', 'ok', 'code']) || typeof raw.code !== 'string') {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  if (raw.code === 'stale_revision') return { ok: false, error: SWISS_ROUND_STALE_ERROR };
  if (raw.code === 'insufficient_active_teams') return { ok: false, error: '扣除退賽後不足 2 隊，無法配對下一輪。' };
  if (raw.code === 'version_exhausted') return { ok: false, error: SWISS_ROUND_VERSION_ERROR };
  if (raw.code === 'tournament_published') return { ok: false, error: TOURNAMENT_PUBLISHED_ERROR };
  if (raw.code === 'not_published') return { ok: false, error: NOT_PUBLISHED_ERROR };
  return { ok: false, error: GENERIC_WRITE_ERROR };
}

/** Change placement in one transaction, retaining the stage's exact-time flag. */
export async function adjustMatchAtomically(
  tournamentId: string,
  ownerId: string,
  divisionId: string,
  matchId: string,
  expectedRevision: number,
  placement: { courtNo: number; scheduledAt: string; exactTime: boolean },
): Promise<AdjustMatchWriteResponse> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || expectedRevision >= Number.MAX_SAFE_INTEGER
    || !Number.isSafeInteger(placement.courtNo) || placement.courtNo < 1
    || !Number.isFinite(Date.parse(placement.scheduledAt))
    || typeof placement.exactTime !== 'boolean'
    || !(await owns(tournamentId, ownerId))) return { ok: false, code: 'unknown' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('adjust_match_v1', {
    p_tournament_id: tournamentId,
    p_division_id: divisionId,
    p_match_id: matchId,
    p_expected_revision: expectedRevision,
    p_court_no: placement.courtNo,
    p_scheduled_at: placement.scheduledAt,
    p_exact_time: placement.exactTime,
  });
  if (error) {
    if (courtDisabledError(error)) return { ok: false, code: 'court_disabled' };
    console.error('[stages] atomic match adjustment failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readAdjustMatchWriteResponse(data, expectedRevision);
}

export interface AdvancementEntry {
  team_id: string;
  group_no: number | null;
  seed_in_stage: number | null;
}

export interface AdvancementFill {
  match_id: string;
  team_a_id: string | null;
  team_b_id: string | null;
}

/** Replace the entry list and all affected slots in a single RPC transaction. */
export async function applyAdvancementAtomically(
  target: ManualStageTarget,
  ownerId: string,
  expectedRevision: number,
  entries: readonly AdvancementEntry[],
  fills: readonly AdvancementFill[],
  advancementSnapshot: AdvancementDrawSnapshot | null,
): Promise<MatchWriteResponse> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || expectedRevision >= Number.MAX_SAFE_INTEGER
    || entries.length === 0
    || !(await owns(target.tournamentId, ownerId))) return { ok: false, code: 'unknown' };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('apply_advancement_v1', {
    p_tournament_id: target.tournamentId,
    p_target_stage_id: target.stageId,
    p_expected_revision: expectedRevision,
    p_entries: entries.map((entry) => ({
      team_id: entry.team_id,
      group_no: entry.group_no,
      seed_in_stage: entry.seed_in_stage,
    })),
    p_fills: fills.map((fill) => ({
      match_id: fill.match_id,
      team_a_id: fill.team_a_id,
      team_b_id: fill.team_b_id,
    })),
    p_advancement_snapshot: advancementSnapshot as unknown as Json,
  });
  if (error) {
    console.error('[stages] atomic advancement failed:', error.code, error.message);
    return { ok: false, code: 'unknown' };
  }
  return readMatchWriteResponse(data, expectedRevision);
}

export type WithdrawAdvancementFailureCode =
  | 'not_found' | 'stale_revision' | 'not_submitted' | 'already_started'
  | 'invalid_transaction_state' | 'unknown';

export type WithdrawAdvancementResult =
  | { ok: true; revision: number }
  | { ok: false; code: WithdrawAdvancementFailureCode };

export function readWithdrawAdvancementResponse(
  raw: unknown,
  expectedRevision: number,
): WithdrawAdvancementResult {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      expectedRevision >= Number.MAX_SAFE_INTEGER || !isRecord(raw) ||
      raw.version !== 1 || typeof raw.ok !== 'boolean') return { ok: false, code: 'unknown' };
  if (raw.ok) {
    return hasExactKeys(raw, ['version', 'ok', 'revision']) &&
      Number.isSafeInteger(raw.revision) && raw.revision === expectedRevision + 1
      ? { ok: true, revision: raw.revision as number }
      : { ok: false, code: 'unknown' };
  }
  const codes: readonly string[] = [
    'not_found', 'stale_revision', 'not_submitted', 'already_started', 'invalid_transaction_state',
  ];
  return hasExactKeys(raw, ['version', 'ok', 'code']) &&
    typeof raw.code === 'string' && codes.includes(raw.code)
    ? { ok: false, code: raw.code as WithdrawAdvancementFailureCode }
    : { ok: false, code: 'unknown' };
}

/** Clear advancement through the owner RPC using the rendered revision. */
export async function withdrawAdvancementAtomically(
  target: ManualStageTarget,
  ownerId: string,
  expectedRevision: number,
): Promise<WithdrawAdvancementResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      expectedRevision >= Number.MAX_SAFE_INTEGER ||
      !(await owns(target.tournamentId, ownerId))) return { ok: false, code: 'unknown' };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('withdraw_advancement_v1', {
      p_tournament_id: target.tournamentId,
      p_target_stage_id: target.stageId,
      p_expected_revision: expectedRevision,
    });
    if (error) {
      console.error('[stages] advancement withdrawal failed:', error.code, error.message);
      return { ok: false, code: 'unknown' };
    }
    return readWithdrawAdvancementResponse(data, expectedRevision);
  } catch (error) {
    console.error('[stages] advancement withdrawal failed:', error);
    return { ok: false, code: 'unknown' };
  }
}

export type RedrawAdvancementResult =
  | { ok: true; revision: number; stageId: string; version: number; snapshot: AdvancementDrawSnapshot }
  | { ok: false; code: RedrawStageFailureCode };

/** Keep the new RPC's success and failure envelopes closed. */
export function readRedrawAdvancementResponse(
  raw: unknown,
  expectedRevision: number,
  expectedStageId: string,
  expectedSnapshot: AdvancementDrawSnapshot,
): RedrawAdvancementResult {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      expectedRevision >= Number.MAX_SAFE_INTEGER || !isRecord(raw) ||
      raw.version !== 1 || typeof raw.ok !== 'boolean') return { ok: false, code: 'unknown' };
  if (raw.ok) {
    const snapshot = readAdvancementDrawSnapshot(raw.snapshot);
    if (!hasExactKeys(raw, ['version', 'ok', 'code', 'revision', 'stage_id', 'draw_version', 'snapshot']) ||
        raw.code !== 'redrawn' || raw.revision !== expectedRevision + 1 ||
        raw.stage_id !== expectedStageId || !Number.isSafeInteger(raw.draw_version) ||
        (raw.draw_version as number) < 2 || snapshot === null ||
        !isDeepStrictEqual(snapshot, expectedSnapshot)) return { ok: false, code: 'unknown' };
    return { ok: true, revision: raw.revision as number, stageId: expectedStageId,
      version: raw.draw_version as number, snapshot };
  }
  if (!hasExactKeys(raw, ['version', 'ok', 'code']) || typeof raw.code !== 'string' ||
      !REDRAW_STAGE_RPC_CODES.includes(raw.code as Exclude<RedrawStageFailureCode, 'unknown'>)) {
    return { ok: false, code: 'unknown' };
  }
  return { ok: false, code: raw.code as Exclude<RedrawStageFailureCode, 'unknown'> };
}

export async function redrawAdvancementAtomically(
  target: ManualStageTarget,
  ownerId: string,
  expectedRevision: number,
  reason: string,
  entries: readonly AdvancementEntry[],
  fills: readonly AdvancementFill[],
  snapshot: AdvancementDrawSnapshot,
): Promise<RedrawAdvancementResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      expectedRevision >= Number.MAX_SAFE_INTEGER || reason.trim().length < 1 ||
      reason.length > 200 || entries.length === 0 || fills.length === 0 ||
      readAdvancementDrawSnapshot(snapshot) === null ||
      !(await owns(target.tournamentId, ownerId))) return { ok: false, code: 'unknown' };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('redraw_advancement_v1', {
      p_tournament_id: target.tournamentId,
      p_target_stage_id: target.stageId,
      p_expected_revision: expectedRevision,
      p_reason: reason,
      p_entries: entries.map((entry) => ({ team_id: entry.team_id,
        group_no: entry.group_no, seed_in_stage: entry.seed_in_stage })),
      p_fills: fills.map((fill) => ({ match_id: fill.match_id,
        team_a_id: fill.team_a_id, team_b_id: fill.team_b_id })),
      p_advancement_snapshot: snapshot as unknown as Json,
    });
    if (error) {
      console.error('[stages] advancement redraw failed:', error.code, error.message);
      return { ok: false, code: 'unknown' };
    }
    return readRedrawAdvancementResponse(data, expectedRevision, target.stageId, snapshot);
  } catch (error) {
    console.error('[stages] advancement redraw failed:', error);
    return { ok: false, code: 'unknown' };
  }
}

/** Read the CAS token used by the atomic schedule/resource RPCs. */
export async function readScheduleRevision(tournamentId: string): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('tournaments')
    .select('schedule_revision')
    .eq('id', tournamentId)
    .maybeSingle();

  if (
    error ||
    data === null ||
    !Number.isSafeInteger(data.schedule_revision) ||
    data.schedule_revision < 0
  ) {
    if (error) {
      console.error('[stages] schedule revision read failed:', error.code, error.message);
    }
    throw new Error('無法載入賽程版本。');
  }

  return data.schedule_revision;
}

/** Atomic persistence entry point for the next action slice. */
export async function persistTournamentScheduleAtomically(
  tournamentId: string,
  expectedRevision: number,
  generated: readonly GeneratedStage[],
): Promise<AtomicScheduleWriteResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  const payload = buildAtomicSchedulePayload(generated);
  const { data, error } = await supabase.rpc('persist_tournament_schedule', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
    // Supabase's generated Json type requires an index signature that the
    // closed DTO intentionally does not expose. This is a boundary conversion:
    // buildAtomicSchedulePayload constructs only JSON-safe primitives/arrays.
    p_payload: payload as unknown as Json,
  });

  if (error) {
    console.error('[stages] atomic schedule write failed:', error.code, error.message);
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  return readAtomicScheduleResponse(
    data,
    generated.flatMap((entry) => entry.drawSnapshot === undefined
      ? []
      : [{ stageId: entry.stage.id, snapshot: entry.drawSnapshot }]),
  );
}

/** New match number of one kept (unlisted-division) match, plan §6.1.2. */
export interface MatchRenumber {
  matchId: string;
  matchNo: number;
}

export type DivisionSchedulePayload = {
  version: 1;
  division_ids: string[];
  stages: AtomicSchedulePayload['stages'];
  renumber: { match_id: string; match_no: number }[];
};

const DIVISION_SCHEDULE_MAX_DIVISIONS = 64;
const DIVISION_SCHEDULE_MAX_RENUMBER = 20_000;
const MATCH_NO_MAX = 2_147_483_647;
const COURT_OVERLAP_ERROR =
  '新賽程和其他組別已排好的場次在同一面場地上時間重疊，因此沒有寫入任何變更。請重新整理後再產生一次。';

/**
 * Close a division batch over persist_division_schedules_v1's v1 allowlist.
 * Returns null when the inputs cannot form a valid payload (the RPC would
 * refuse it anyway); the caller then fails closed without a round trip.
 */
export function buildDivisionSchedulePayload(
  divisionIds: readonly string[],
  generated: readonly GeneratedStage[],
  renumber: readonly MatchRenumber[],
): DivisionSchedulePayload | null {
  if (
    divisionIds.length < 1 ||
    divisionIds.length > DIVISION_SCHEDULE_MAX_DIVISIONS ||
    !divisionIds.every(isUuid) ||
    new Set(divisionIds.map((id) => id.toLowerCase())).size !== divisionIds.length ||
    renumber.length > DIVISION_SCHEDULE_MAX_RENUMBER ||
    !renumber.every((entry) =>
      isUuid(entry.matchId) &&
      Number.isSafeInteger(entry.matchNo) &&
      entry.matchNo >= 1 &&
      entry.matchNo <= MATCH_NO_MAX) ||
    new Set(renumber.map((entry) => entry.matchId.toLowerCase())).size !== renumber.length
  ) {
    return null;
  }

  return {
    version: 1,
    division_ids: [...divisionIds],
    stages: buildAtomicSchedulePayload(generated).stages,
    renumber: renumber.map((entry) => ({ match_id: entry.matchId, match_no: entry.matchNo })),
  };
}

/**
 * persist_division_schedules_v1's response: the same closed contract as the
 * whole-tournament write (including draws), plus its own refusal codes. Codes
 * stay on the server log; the user gets a fixed message.
 */
export function readDivisionSchedulesResponse(
  raw: unknown,
  expectedDraws?: readonly { stageId: string; snapshot: DrawSnapshot }[],
): AtomicScheduleWriteResult {
  if (isRecord(raw) && raw.ok === false && hasExactKeys(raw, ['ok', 'code'])) {
    if (typeof raw.code === 'string') {
      console.error('[stages] division schedule write refused:', raw.code);
    }
    if (raw.code === 'court_overlap') return { ok: false, error: COURT_OVERLAP_ERROR };
    if (raw.code === 'invalid_transaction_state') return { ok: false, error: GENERIC_WRITE_ERROR };
  }
  return readAtomicScheduleResponse(raw, expectedDraws);
}

/**
 * Write the schedules of `divisionIds` only (plan §6.1). `generated` must be
 * every stage of exactly those divisions; `renumber` lists the new number of
 * every renumberable match of the other divisions. Other divisions' matches,
 * entries and draws are not touched by the database.
 */
export async function persistDivisionSchedulesAtomically(
  tournamentId: string,
  expectedRevision: number,
  divisionIds: readonly string[],
  generated: readonly GeneratedStage[],
  renumber: readonly MatchRenumber[],
): Promise<AtomicScheduleWriteResult> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }
  const payload = buildDivisionSchedulePayload(divisionIds, generated, renumber);
  if (payload === null) {
    console.error('[stages] division schedule payload rejected before the RPC');
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('persist_division_schedules_v1', {
    p_tournament_id: tournamentId,
    p_expected_revision: expectedRevision,
    // Same boundary conversion as persistTournamentScheduleAtomically: the
    // closed DTO holds only JSON-safe primitives and arrays.
    p_payload: payload as unknown as Json,
  });

  if (error) {
    console.error('[stages] division schedule write failed:', error.code, error.message);
    // 40001: a concurrent change hit the revision invariant after the CAS.
    return { ok: false, error: error.code === '40001' ? STALE_SCHEDULE_ERROR : GENERIC_WRITE_ERROR };
  }

  return readDivisionSchedulesResponse(
    data,
    generated.flatMap((entry) => entry.drawSnapshot === undefined
      ? []
      : [{ stageId: entry.stage.id, snapshot: entry.drawSnapshot }]),
  );
}

const REDRAW_STAGE_RPC_CODES: readonly Exclude<RedrawStageFailureCode, 'unknown'>[] = [
  'not_found',
  'stale_revision',
  'tournament_published',
  'invalid_reason',
  'affected_results',
  'draw_not_found',
  'version_exhausted',
  'invalid_payload',
  'invalid_transaction_state',
];

/** Parse the redraw RPC's closed response, including exact snapshot equality. */
export function readRedrawStageResponse(
  raw: unknown,
  expectedRevision: number,
  expectedStageId: string,
  expectedSnapshot: DrawSnapshot,
): RedrawStageResult {
  if (
    !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
    !Number.isSafeInteger(expectedRevision + 1) || !isRecord(raw) || raw.version !== 1 ||
    typeof raw.ok !== 'boolean'
  ) return { ok: false, code: 'unknown' };

  if (raw.ok) {
    const snapshot = readDrawSnapshot(raw.snapshot);
    if (
      !hasExactKeys(raw, ['version', 'ok', 'code', 'revision', 'stage_id', 'draw_version', 'snapshot']) ||
      raw.code !== 'redrawn' || raw.revision !== expectedRevision + 1 ||
      !Number.isSafeInteger(raw.revision) || raw.stage_id !== expectedStageId ||
      !Number.isSafeInteger(raw.draw_version) || (raw.draw_version as number) < 2 ||
      snapshot === null || !drawSnapshotsEqual(snapshot, expectedSnapshot)
    ) return { ok: false, code: 'unknown' };
    return {
      ok: true,
      revision: raw.revision as number,
      stageId: expectedStageId,
      version: raw.draw_version as number,
      snapshot,
    };
  }

  if (!hasExactKeys(raw, ['version', 'ok', 'code']) || typeof raw.code !== 'string' ||
      !REDRAW_STAGE_RPC_CODES.includes(raw.code as Exclude<RedrawStageFailureCode, 'unknown'>)) {
    return { ok: false, code: 'unknown' };
  }
  return { ok: false, code: raw.code as Exclude<RedrawStageFailureCode, 'unknown'> };
}

/** Ask the database to atomically clear affected stages and commit one redraw version. */
export async function redrawStageAtomically(
  tournamentId: string,
  stageId: string,
  expectedRevision: number,
  reason: string,
  snapshot: DrawSnapshot,
): Promise<RedrawStageResult> {
  if (
    !isUuid(tournamentId) || !isUuid(stageId) ||
    !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
    !Number.isSafeInteger(expectedRevision + 1) || readDrawSnapshot(snapshot) === null
  ) return { ok: false, code: 'unknown' };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('redraw_stage_v1', {
      p_tournament_id: tournamentId,
      p_stage_id: stageId,
      p_expected_revision: expectedRevision,
      p_reason: reason,
      // DrawSnapshot is a closed JSON DTO without Json's broad index signature.
      p_snapshot: snapshot as unknown as Json,
    });
    if (error) {
      console.error('[stages] redraw failed:', error.code, error.message);
      return { ok: false, code: 'unknown' };
    }
    return readRedrawStageResponse(data, expectedRevision, stageId, snapshot);
  } catch (error) {
    console.error('[stages] redraw failed:', error);
    return { ok: false, code: 'unknown' };
  }
}

/** Insert the next Swiss round and consume exactly the revision used to plan it. */
export async function persistSwissRoundAtomically(
  tournamentId: string,
  divisionId: string,
  stageId: string,
  expectedRevision: number,
  rows: readonly TablesInsert<'matches'>[],
): Promise<SwissRoundWriteResult> {
  if (expectedRevision === Number.MAX_SAFE_INTEGER) return { ok: false, error: SWISS_ROUND_VERSION_ERROR };

  if (
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    rows.length === 0
  ) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  const persistSwissRoundRpc = supabase.rpc.bind(supabase) as unknown as (
    functionName: 'persist_swiss_round_v1',
    args: {
      p_tournament_id: string;
      p_division_id: string;
      p_stage_id: string;
      p_expected_revision: number;
      p_rows: SwissRoundMatchPayload[];
    },
  ) => PromiseLike<{
    data: unknown;
    error: { code: string; message: string } | null;
  }>;
  const { data, error } = await persistSwissRoundRpc('persist_swiss_round_v1', {
    p_tournament_id: tournamentId,
    p_division_id: divisionId,
    p_stage_id: stageId,
    p_expected_revision: expectedRevision,
    p_rows: buildSwissRoundPayload(rows),
  });

  if (error) {
    console.error('[stages] atomic Swiss round write failed:', error.code, error.message);
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  return readSwissRoundWriteResponse(data, expectedRevision);
}

function readSwissSnapshotMatch(raw: unknown) {
  if (!isRecord(raw) || !isCanonicalUuid(raw.id) || typeof raw.match_key !== 'string'
    || (raw.team_a_id !== null && !isCanonicalUuid(raw.team_a_id))
    || (raw.team_b_id !== null && !isCanonicalUuid(raw.team_b_id))) throw new Error('Invalid Swiss snapshot match');
  return { id: raw.id, matchKey: raw.match_key, teamAId: raw.team_a_id, teamBId: raw.team_b_id };
}

function readSwissRoundSnapshot(raw: unknown): SwissRoundSnapshot {
  if (!isRecord(raw) || !isCanonicalUuid(raw.stage_id) || !isCanonicalUuid(raw.division_id)
    || typeof raw.round_no !== 'number' || !Number.isInteger(raw.round_no) || raw.round_no < 2
    || (raw.path !== 'reserved' && raw.path !== 'insert')
    || !Array.isArray(raw.filled_matches) || !Array.isArray(raw.pairing_inputs)
    || !Array.isArray(raw.deleted_reservation_ids) || !raw.deleted_reservation_ids.every(isCanonicalUuid)) {
    throw new Error('Invalid Swiss round snapshot');
  }
  const bye = raw.bye_match;
  if (bye !== null && (!isRecord(bye) || typeof bye.match_key !== 'string' || !isCanonicalUuid(bye.team_id))) {
    throw new Error('Invalid Swiss snapshot bye');
  }
  return {
    divisionId: raw.division_id, stageId: raw.stage_id, round: raw.round_no, path: raw.path,
    filledMatches: raw.filled_matches.map(readSwissSnapshotMatch),
    byeMatch: bye === null ? null : { matchKey: bye.match_key as string, teamId: bye.team_id as string },
    deletedReservationIds: raw.deleted_reservation_ids,
    pairingInputs: raw.pairing_inputs.map((match) => {
      const pairing = readSwissSnapshotMatch(match);
      if (!isRecord(match) || typeof match.round_no !== 'number' || !Number.isInteger(match.round_no)
        || (match.status !== 'pending' && match.status !== 'playing' && match.status !== 'done')
        || (match.score_a !== null && typeof match.score_a !== 'number')
        || (match.score_b !== null && typeof match.score_b !== 'number')) throw new Error('Invalid Swiss pairing input');
      return { ...pairing, roundNo: match.round_no, status: match.status, scoreA: match.score_a, scoreB: match.score_b };
    }),
  };
}

/** Owner-only inputs used to decide withdrawal against the same schedule revision. */
export async function readSwissWithdrawalData(tournamentId: string): Promise<SwissWithdrawalData> {
  const client = await createClient();
  type ReadSwissSnapshots = (table: 'swiss_round_snapshots') => ReturnType<typeof client.from>;
  const fromSnapshots = client.from.bind(client) as unknown as ReadSwissSnapshots;
  const [snapshots, advancementStageIds] = await Promise.all([
    readAllRows(async (from, to) => {
      const { data, error } = await fromSnapshots('swiss_round_snapshots')
        .select('division_id,stage_id,round_no,path,filled_matches,bye_match,deleted_reservation_ids,pairing_inputs')
        .eq('tournament_id', tournamentId).order('stage_id').order('round_no').range(from, to);
      if (error || data === null) throw new Error('Unable to read Swiss snapshots');
      return (data as readonly unknown[]).map(readSwissRoundSnapshot);
    }),
    readAllRows(async (from, to) => {
      const { data, error } = await client.from('stage_draws').select('stage_id').eq('tournament_id', tournamentId)
        .eq('is_current', true).eq('snapshot->>kind', 'advancement').order('stage_id').range(from, to);
      if (error || data === null) throw new Error('Unable to read current advancement draws');
      return data.map((draw) => draw.stage_id);
    }),
  ]);
  return { snapshots, advancementStageIds };
}

export async function withdrawSwissRoundAtomically(
  tournamentId: string, divisionId: string, stageId: string, round: number, expectedRevision: number,
): Promise<{ ok: true; revision: number } | { ok: false; error: string }> {
  type WithdrawArgs = {
    p_tournament_id: string; p_division_id: string; p_stage_id: string;
    p_round_no: number; p_expected_revision: number;
  };
  const client = await createClient();
  const rpc = client.rpc.bind(client) as unknown as (name: 'withdraw_swiss_round_v1', args: WithdrawArgs) =>
    PromiseLike<{ data: unknown; error: { code: string } | null }>;
  const { data, error } = await rpc('withdraw_swiss_round_v1', {
    p_tournament_id: tournamentId, p_division_id: divisionId, p_stage_id: stageId,
    p_round_no: round, p_expected_revision: expectedRevision,
  });
  if (error?.code === '40001') return { ok: false, error: swissWithdrawMessage('stale_revision') };
  if (!error && isRecord(data) && data.version === 1) {
    if (data.ok === true && data.code === null && data.revision === expectedRevision + 1) {
      return { ok: true, revision: data.revision };
    }
    if (data.ok === false && typeof data.code === 'string') {
      return { ok: false, error: swissWithdrawMessage(data.code, typeof data.match_no === 'number' ? data.match_no : undefined) };
    }
  }
  return { ok: false, error: swissWithdrawMessage('unknown') };
}

/** Apply a fully validated division Stage Plan in one database transaction. */
export async function replaceDivisionStagePlanAtomically(
  tournamentId: string,
  draft: StagePlanDraft,
): Promise<StagePlanWriteResult> {
  if (
    !Number.isSafeInteger(draft.expectedRevision) ||
    draft.expectedRevision < 0 ||
    draft.stages.length < 1
  ) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('replace_division_stage_plan_v1', {
    p_tournament_id: tournamentId,
    p_division_id: draft.divisionId,
    p_expected_revision: draft.expectedRevision,
    p_payload: buildStagePlanWritePayload(draft),
  });

  if (error) {
    console.error('[stages] atomic Stage Plan write failed:', error.code, error.message);
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  return readStagePlanWriteResponse(
    data,
    draft.expectedRevision,
    draft.stages.length,
  );
}

// ---------------------------------------------------------------------------
// Setup draws (#16): save_stage_draw_v1 / clear_stage_draw_v1
// ---------------------------------------------------------------------------

/** The three ids the draw RPCs bind together; assembled after authorisation. */
export interface StageDrawTarget {
  tournamentId: string;
  divisionId: string;
  stageId: string;
}

/** draw: no current draw yet; redraw: replace it; adjust: hand swap of it. */
export type StageDrawAction = 'draw' | 'redraw' | 'adjust';

/** Mirrors the database cap on the adjust description (save_stage_draw_v1). */
export const STAGE_DRAW_DETAIL_MAX_LENGTH = 150;

export type SaveStageDrawFailureCode =
  | 'not_owner'
  | 'wrong_division'
  | 'stale_revision'
  | 'tournament_published'
  | 'invalid_transaction_state'
  | 'version_exhausted'
  | 'invalid_action'
  | 'invalid_snapshot'
  | 'stage_not_first'
  | 'stage_not_drawable'
  | 'existing_matches'
  | 'draw_exists'
  | 'draw_not_found'
  | 'unknown';

export type ClearStageDrawFailureCode = Extract<
  SaveStageDrawFailureCode,
  | 'not_owner'
  | 'wrong_division'
  | 'stale_revision'
  | 'tournament_published'
  | 'invalid_transaction_state'
  | 'version_exhausted'
  | 'existing_matches'
  | 'draw_not_found'
  | 'unknown'
>;

const SAVE_STAGE_DRAW_RPC_CODES: readonly Exclude<SaveStageDrawFailureCode, 'unknown'>[] = [
  'not_owner',
  'wrong_division',
  'stale_revision',
  'tournament_published',
  'invalid_transaction_state',
  'version_exhausted',
  'invalid_action',
  'invalid_snapshot',
  'stage_not_first',
  'stage_not_drawable',
  'existing_matches',
  'draw_exists',
  'draw_not_found',
];

const CLEAR_STAGE_DRAW_RPC_CODES: readonly Exclude<ClearStageDrawFailureCode, 'unknown'>[] = [
  'not_owner',
  'wrong_division',
  'stale_revision',
  'tournament_published',
  'invalid_transaction_state',
  'version_exhausted',
  'existing_matches',
  'draw_not_found',
];

/** zh-TW message for every setup-draw RPC code. */
export function stageDrawFailureMessage(code: SaveStageDrawFailureCode): string {
  switch (code) {
    case 'not_owner':
      return '找不到這場賽事，或你沒有修改權限。';
    case 'wrong_division':
      return '找不到這個組別或階段，請重新整理後再試一次。';
    case 'stale_revision':
      return '賽程剛剛被其他分頁更新，請重新整理後再試一次。';
    case 'tournament_published':
      return TOURNAMENT_PUBLISHED_ERROR;
    case 'invalid_transaction_state':
      return '抽籤沒有存檔，請重新整理後再試一次。';
    case 'version_exhausted':
      return '抽籤版本已達上限，請聯絡管理員。';
    case 'invalid_action':
      return `抽籤動作或調整說明無效（說明最多 ${STAGE_DRAW_DETAIL_MAX_LENGTH} 字、只能一行）。`;
    case 'invalid_snapshot':
      return '抽籤結果和目前的隊伍名單或分組設定不一致，請重新抽籤。';
    case 'stage_not_first':
      return '只有第 1 階段可以在產生賽程前抽籤。';
    case 'stage_not_drawable':
      return '這個階段的賽制不需要抽籤。';
    case 'existing_matches':
      return '這個組別已經產生賽程，請改用賽程頁的重新抽籤或手動調整。';
    case 'draw_exists':
      return '這個階段已經抽過籤，請重新整理後改用「重新抽籤」。';
    case 'draw_not_found':
      return '這個階段目前沒有抽籤，請重新整理後再試一次。';
    case 'unknown':
      return GENERIC_WRITE_ERROR;
  }
}

export type SaveStageDrawResult =
  | { ok: true; revision: number; stageId: string; version: number; snapshot: DrawSnapshot }
  | { ok: false; code: SaveStageDrawFailureCode; error: string };

export type ClearStageDrawResult =
  | { ok: true; revision: number; stageId: string; clearedVersion: number }
  | { ok: false; code: ClearStageDrawFailureCode; error: string };

function stageDrawFailure<Code extends SaveStageDrawFailureCode>(code: Code) {
  return { ok: false as const, code, error: stageDrawFailureMessage(code) };
}

function validExpectedRevision(expectedRevision: number): boolean {
  return Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 &&
    Number.isSafeInteger(expectedRevision + 1);
}

function validStageDrawTarget(target: StageDrawTarget): boolean {
  return isUuid(target.tournamentId) && isUuid(target.divisionId) && isUuid(target.stageId);
}

/** Parse save_stage_draw_v1's closed response, including exact snapshot equality. */
export function readSaveStageDrawResponse(
  raw: unknown,
  expectedRevision: number,
  expectedStageId: string,
  expectedSnapshot: DrawSnapshot,
): SaveStageDrawResult {
  if (!validExpectedRevision(expectedRevision) || !isRecord(raw) || raw.version !== 1 ||
      typeof raw.ok !== 'boolean') return stageDrawFailure('unknown');

  if (raw.ok) {
    const snapshot = readDrawSnapshot(raw.snapshot);
    if (
      !hasExactKeys(raw, ['version', 'ok', 'code', 'revision', 'stage_id', 'draw_version', 'snapshot']) ||
      raw.code !== 'saved' || raw.revision !== expectedRevision + 1 ||
      raw.stage_id !== expectedStageId ||
      !Number.isSafeInteger(raw.draw_version) || (raw.draw_version as number) < 1 ||
      snapshot === null || !drawSnapshotsEqual(snapshot, expectedSnapshot)
    ) return stageDrawFailure('unknown');
    return {
      ok: true,
      revision: raw.revision as number,
      stageId: expectedStageId,
      version: raw.draw_version as number,
      snapshot,
    };
  }

  if (!hasExactKeys(raw, ['version', 'ok', 'code']) || typeof raw.code !== 'string' ||
      !SAVE_STAGE_DRAW_RPC_CODES.includes(raw.code as Exclude<SaveStageDrawFailureCode, 'unknown'>)) {
    return stageDrawFailure('unknown');
  }
  return stageDrawFailure(raw.code as Exclude<SaveStageDrawFailureCode, 'unknown'>);
}

/** Parse clear_stage_draw_v1's closed response. */
export function readClearStageDrawResponse(
  raw: unknown,
  expectedRevision: number,
  expectedStageId: string,
): ClearStageDrawResult {
  if (!validExpectedRevision(expectedRevision) || !isRecord(raw) || raw.version !== 1 ||
      typeof raw.ok !== 'boolean') return stageDrawFailure('unknown');

  if (raw.ok) {
    if (
      !hasExactKeys(raw, ['version', 'ok', 'code', 'revision', 'stage_id', 'cleared_version']) ||
      raw.code !== 'cleared' || raw.revision !== expectedRevision + 1 ||
      raw.stage_id !== expectedStageId ||
      !Number.isSafeInteger(raw.cleared_version) || (raw.cleared_version as number) < 1
    ) return stageDrawFailure('unknown');
    return {
      ok: true,
      revision: raw.revision as number,
      stageId: expectedStageId,
      clearedVersion: raw.cleared_version as number,
    };
  }

  if (!hasExactKeys(raw, ['version', 'ok', 'code']) || typeof raw.code !== 'string' ||
      !CLEAR_STAGE_DRAW_RPC_CODES.includes(raw.code as Exclude<ClearStageDrawFailureCode, 'unknown'>)) {
    return stageDrawFailure('unknown');
  }
  return stageDrawFailure(raw.code as Exclude<ClearStageDrawFailureCode, 'unknown'>);
}

type StageDrawRpc = (
  functionName: 'save_stage_draw_v1' | 'clear_stage_draw_v1',
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code: string; message: string } | null }>;

/**
 * Save a first-stage draw before any match exists. The database composes the
 * audit reason; `detail` is sent only for `adjust`. One attempt, never retried.
 */
export async function saveStageDrawAtomically(
  target: StageDrawTarget,
  expectedRevision: number,
  action: StageDrawAction,
  detail: string | null,
  snapshot: DrawSnapshot,
): Promise<SaveStageDrawResult> {
  if (!validStageDrawTarget(target) || !validExpectedRevision(expectedRevision) ||
      readDrawSnapshot(snapshot) === null) return stageDrawFailure('unknown');
  if (!(['draw', 'redraw', 'adjust'] as const).includes(action) ||
      (action !== 'adjust' && detail !== null) ||
      (detail !== null && (detail.trim().length > STAGE_DRAW_DETAIL_MAX_LENGTH ||
        /\p{Cc}/u.test(detail.trim())))) {
    return stageDrawFailure('invalid_action');
  }

  try {
    const supabase = await createClient();
    // The generated Database types predate M2's RPCs.
    const rpc = supabase.rpc.bind(supabase) as unknown as StageDrawRpc;
    const { data, error } = await rpc('save_stage_draw_v1', {
      p_tournament_id: target.tournamentId,
      p_division_id: target.divisionId,
      p_stage_id: target.stageId,
      p_expected_revision: expectedRevision,
      p_action: action,
      p_detail: detail,
      p_snapshot: snapshot,
    });
    if (error) {
      console.error('[stages] setup draw save failed:', error.code, error.message);
      return stageDrawFailure('unknown');
    }
    return readSaveStageDrawResponse(data, expectedRevision, target.stageId, snapshot);
  } catch (error) {
    console.error('[stages] setup draw save failed:', error);
    return stageDrawFailure('unknown');
  }
}

/** Clear a stage's current draw before any match exists. One attempt, never retried. */
export async function clearStageDrawAtomically(
  target: StageDrawTarget,
  expectedRevision: number,
): Promise<ClearStageDrawResult> {
  if (!validStageDrawTarget(target) || !validExpectedRevision(expectedRevision)) {
    return stageDrawFailure('unknown');
  }

  try {
    const supabase = await createClient();
    const rpc = supabase.rpc.bind(supabase) as unknown as StageDrawRpc;
    const { data, error } = await rpc('clear_stage_draw_v1', {
      p_tournament_id: target.tournamentId,
      p_division_id: target.divisionId,
      p_stage_id: target.stageId,
      p_expected_revision: expectedRevision,
    });
    if (error) {
      console.error('[stages] setup draw clear failed:', error.code, error.message);
      return stageDrawFailure('unknown');
    }
    return readClearStageDrawResponse(data, expectedRevision, target.stageId);
  } catch (error) {
    console.error('[stages] setup draw clear failed:', error);
    return stageDrawFailure('unknown');
  }
}

/** A manual stage target assembled only after action authorisation. */
export type ManualStageTarget = StageEntryScope;

async function owns(tournamentId: string, ownerId: string): Promise<boolean> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('tournaments')
    .select('id')
    .eq('id', tournamentId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) {
    console.error('[stages] ownership check failed:', error.code, error.message);
    return false;
  }

  return data !== null;
}

/**
 * The tournament's stages, in running order.
 *
 * Throws rather than returning an empty list on a database error: an empty list
 * is a real state with its own first-run message, and rendering it after a
 * failed query would tell a director their stages are gone.
 */
export async function listStages(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<StageRecord[]> {
  const supabase = client ?? (await createClient());

  const { data, error } = await supabase
    .from('stages')
    .select(STAGE_COLUMNS)
    .eq('tournament_id', tournamentId)
    .order('stage_order', { ascending: true })
    // #181 R5: `stage_order` repeats across divisions; these make the order
    // total, the same ORDER BY as `get_public_board_v1`.
    .order('division_id', { ascending: true })
    .order('id', { ascending: true });

  if (error) {
    console.error('[stages] list failed:', error.code, error.message);
    throw new Error('無法載入賽制階段。');
  }

  return (data ?? []).map(stageFromRow);
}

/** Reads the database eligibility of each stage using the operator's session. */
export async function readStageTiebreakEditable(
  tournamentId: string,
  divisionId: string,
): Promise<Map<string, boolean> | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('get_stage_tiebreak_editable_v1', {
      p_tournament_id: tournamentId,
      p_division_id: divisionId,
    });
    if (error) return null;
    return new Map(data.map(({ stage_id, editable }) => [stage_id, editable]));
  } catch {
    return null;
  }
}

/** One `stages` row as selected by `STAGE_COLUMNS` — also one `get_public_board_v1` element. */
export type StageRow = Pick<
  Tables<'stages'>,
  'id' | 'division_id' | 'stage_order' | 'name' | 'format' | 'config' | 'status'
>;

export function stageFromRow(row: StageRow): StageRecord {
  return {
    id: row.id,
    divisionId: row.division_id,
    stageOrder: row.stage_order,
    name: row.name,
    format: row.format,
    // `readStageConfig` 只讀它認得的欄位，所以舊資料裡那個 `schedule` 鍵在這裡
    // 自動消失——那正是要的行為，見 `toStoredConfig` 的說明。
    config: readStageConfig(row.config, row.format),
    status: row.status,
  };
}

/** One division's stages, guarded by the complete tournament/division tuple. */
export async function listStagesForDivision(
  tournamentId: string,
  divisionId: string,
): Promise<StageRecord[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('stages')
    .select(STAGE_COLUMNS)
    .eq('tournament_id', tournamentId)
    .eq('division_id', divisionId)
    .order('stage_order', { ascending: true });

  if (error) {
    console.error('[stages] division list failed:', error.code, error.message);
    throw new Error('無法載入賽制階段。');
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    divisionId: row.division_id,
    stageOrder: row.stage_order,
    name: row.name,
    format: row.format,
    config: readStageConfig(row.config, row.format),
    status: row.status,
  }));
}

/** Every match in the tournament, ordered as the programme prints. */
export async function listMatches(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<MatchRecord[]> {
  const supabase = client ?? (await createClient());

  const rows = await readAllRows(async (from, to) => {
    const { data, error } = await supabase
      .from('matches')
      .select(MATCH_COLUMNS)
      .eq('tournament_id', tournamentId)
      .order('round_no', { ascending: true })
      .order('match_key', { ascending: true })
      .order('stage_id', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to);

    if (error) {
      console.error('[stages] match list failed:', error.code, error.message);
      throw new Error('無法載入賽程。');
    }

    return data ?? [];
  });

  return rows.map(matchFromRow);
}

/** One `matches` row as selected by `MATCH_COLUMNS` — also one `get_public_board_v1` element. */
export type MatchRow = Pick<
  Tables<'matches'>,
  | 'id' | 'stage_id' | 'match_key' | 'round_no' | 'group_no' | 'team_a_id' | 'team_b_id'
  | 'score_a' | 'score_b' | 'match_no' | 'court_no' | 'scheduled_at' | 'actual_started_at'
  | 'exact_time' | 'conditional' | 'status'
>;

export function matchFromRow(row: MatchRow): MatchRecord {
  return {
    id: row.id,
    stageId: row.stage_id,
    matchKey: row.match_key,
    roundNo: row.round_no,
    groupNo: row.group_no,
    teamAId: row.team_a_id,
    teamBId: row.team_b_id,
    scoreA: row.score_a,
    scoreB: row.score_b,
    matchNo: row.match_no,
    courtNo: row.court_no,
    scheduledAt: row.scheduled_at,
    actualStartedAt: row.actual_started_at ?? null,
    exactTime: row.exact_time,
    conditional: row.conditional,
    status: row.status,
  };
}

/** One division's programme, never including sibling-division matches. */
export async function listMatchesForDivision(
  tournamentId: string,
  divisionId: string,
): Promise<MatchRecord[]> {
  const supabase = await createClient();

  const rows = await readAllRows(async (from, to) => {
    const { data, error } = await supabase
      .from('matches')
      .select(MATCH_COLUMNS)
      .eq('tournament_id', tournamentId)
      .eq('division_id', divisionId)
      .order('round_no', { ascending: true })
      .order('match_key', { ascending: true })
      .order('stage_id', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to);

    if (error) {
      console.error('[stages] division match list failed:', error.code, error.message);
      throw new Error('無法載入賽程。');
    }

    return data ?? [];
  });

  return rows.map((row) => ({
    id: row.id,
    stageId: row.stage_id,
    matchKey: row.match_key,
    roundNo: row.round_no,
    groupNo: row.group_no,
    teamAId: row.team_a_id,
    teamBId: row.team_b_id,
    scoreA: row.score_a,
    scoreB: row.score_b,
    matchNo: row.match_no,
    courtNo: row.court_no,
    scheduledAt: row.scheduled_at,
    actualStartedAt: row.actual_started_at ?? null,
    exactTime: row.exact_time,
    conditional: row.conditional,
    status: row.status,
  }));
}

/**
 * The same rows, with `end_scores` read back as well.
 *
 * A separate function rather than a wider `listMatches`, because `end_scores` is
 * a `jsonb` blob only the scoring page has any use for: the schedule, the
 * bracket and the standings all read the derived totals in `score_a` /
 * `score_b`, and carrying the per-end array through every one of them would be
 * payload nobody looks at.
 */
export async function listScoredMatches(tournamentId: string): Promise<ScoredMatchRecord[]> {
  const supabase = await createClient();

  const rows = await readAllRows(async (from, to) => {
    const { data, error } = await supabase
      .from('matches')
      .select(SCORED_MATCH_COLUMNS)
      .eq('tournament_id', tournamentId)
      .order('round_no', { ascending: true })
      .order('match_key', { ascending: true })
      .order('stage_id', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to);

    if (error) {
      console.error('[stages] scored match list failed:', error.code, error.message);
      throw new Error('無法載入賽程。');
    }

    return data ?? [];
  });

  return rows.map((row) => {
    const endScores = row.end_scores === null ? null : readEndScores(row.end_scores);
    if (row.end_scores !== null && (endScores === null || !Array.isArray(row.end_scores)
      || row.end_scores.some((entry) => !Array.isArray(entry) || entry.length !== 2))) {
      throw new Error('無法解析已儲存的局分。');
    }
    return {
      id: row.id,
      stageId: row.stage_id,
      matchKey: row.match_key,
      roundNo: row.round_no,
      groupNo: row.group_no,
      teamAId: row.team_a_id,
      teamBId: row.team_b_id,
      scoreA: row.score_a,
      scoreB: row.score_b,
      matchNo: row.match_no,
      endScores,
      actualStartedAt: row.actual_started_at,
      courtNo: row.court_no,
      scheduledAt: row.scheduled_at,
      exactTime: row.exact_time,
      conditional: row.conditional,
      status: row.status,
    };
  });
}

/** One row of `stage_entries`: who plays in a stage, and in which group. */
export interface StageEntryRecord {
  stageId: string;
  teamId: string;
  groupNo: number | null;
  seedInStage: number | null;
}

/**
 * The recorded entrants of every stage that has any.
 *
 * Only the first stage does — atomic persistence refuses to claim qualifiers
 * that have not been decided — so this is the authoritative group assignment for the
 * opening round robin and nothing else. Later stages recover their field from
 * their own matches.
 */
export async function listStageEntries(
  tournamentId: string,
  client?: DatabaseClient,
): Promise<StageEntryRecord[]> {
  const supabase = client ?? (await createClient());

  const { data, error } = await supabase
    .from('stage_entries')
    .select(STAGE_ENTRY_COLUMNS)
    .eq('tournament_id', tournamentId)
    // #181 R5: a total order (stage_id, team_id is unique), the same ORDER BY
    // as `get_public_board_v1`. It had none, so the arrival order was undefined.
    .order('stage_id', { ascending: true })
    .order('group_no', { ascending: true })
    .order('seed_in_stage', { ascending: true })
    .order('team_id', { ascending: true });

  if (error) {
    console.error('[stages] entry list failed:', error.code, error.message);
    throw new Error('無法載入參賽名單。');
  }

  return (data ?? []).map(stageEntryFromRow);
}

/** One `stage_entries` row as selected by `STAGE_ENTRY_COLUMNS` — also one `get_public_board_v1` element. */
export type StageEntryRow = Pick<
  Tables<'stage_entries'>,
  'stage_id' | 'team_id' | 'group_no' | 'seed_in_stage'
>;

export function stageEntryFromRow(row: StageEntryRow): StageEntryRecord {
  return {
    stageId: row.stage_id,
    teamId: row.team_id,
    groupNo: row.group_no,
    seedInStage: row.seed_in_stage,
  };
}

/** Recorded entrants for one division only. */
export async function listStageEntriesForDivision(
  tournamentId: string,
  divisionId: string,
): Promise<StageEntryRecord[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('stage_entries')
    .select(STAGE_ENTRY_COLUMNS)
    .eq('tournament_id', tournamentId)
    .eq('division_id', divisionId);

  if (error) {
    console.error('[stages] division entry list failed:', error.code, error.message);
    throw new Error('無法載入參賽名單。');
  }

  return (data ?? []).map((row) => ({
    stageId: row.stage_id,
    teamId: row.team_id,
    groupNo: row.group_no,
    seedInStage: row.seed_in_stage,
  }));
}

/** Append a stage after the last one, inside its division. */
export async function insertStage(
  tournamentId: string,
  ownerId: string,
  divisionId: string,
  input: StageInput,
  existing: readonly StageRecord[],
): Promise<WriteResult> {
  if (!(await owns(tournamentId, ownerId))) {
    return { ok: false, error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  // 「最後一個」是**這個組別的**最後一個。`unique (division_id, stage_order)`
  // 之下，拿整場賽事的最大值續號會在別的組別後面留下一串永遠用不到的號碼。
  const nextOrder =
    existing
      .filter((stage) => stage.divisionId === divisionId)
      .reduce((max, stage) => Math.max(max, stage.stageOrder), 0) + 1;

  const { error } = await supabase.from('stages').insert({
    tournament_id: tournamentId,
    division_id: divisionId,
    stage_order: nextOrder,
    name: input.name,
    format: input.format,
    config: toStoredConfig(input.config),
  });

  if (error) {
    console.error('[stages] insert failed:', error.code, error.message);
    return { ok: false, error: stageUpdateError(error) };
  }

  return { ok: true };
}

/** Rewrite one stage's name, format and config. */
export async function updateStage(
  target: ManualStageTarget,
  ownerId: string,
  input: StageInput,
  expectedRevision: number,
): Promise<WriteResult> {
  if (!(await owns(target.tournamentId, ownerId))) return { ok: false, error: GENERIC_WRITE_ERROR };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('update_stage_v1', {
    p_tournament_id: target.tournamentId, p_division_id: target.divisionId, p_stage_id: target.stageId,
    p_expected_revision: expectedRevision, p_name: input.name, p_format: input.format,
    p_config: toStoredConfig(input.config),
  });
  if (error) return { ok: false, error: stageUpdateError(error) };
  const result = isRecord(data) ? data : null;
  if (result?.ok === true && result.revision === expectedRevision + 1) return { ok: true };
  switch (result?.ok === false ? result.code : undefined) {
    case 'event_started': return { ok: false, error: EVENT_STARTED_MESSAGE };
    case 'tournament_published': return { ok: false, error: TOURNAMENT_PUBLISHED_ERROR };
    case 'stale_revision': return { ok: false, error: '資料已被其他畫面更新，請重新整理。' };
    default: return { ok: false, error: GENERIC_WRITE_ERROR };
  }
}

/** One CAS token covers validation, confirmed draw clearing and order changes. */
export interface StageDrawClearFirst {
  expectedRevision: number;
  clearDraw?: { stageId: string; expectedRevision: number };
}

async function writeStageOrder(
  target: ManualStageTarget,
  options: StageDrawClearFirst,
  direction?: 'up' | 'down',
): Promise<WriteResult> {
  const supabase = await createClient();
  const args = {
    p_tournament_id: target.tournamentId, p_division_id: target.divisionId, p_stage_id: target.stageId,
    p_expected_revision: options.expectedRevision,
    p_clear_draw_stage_ids: options.clearDraw === undefined ? [] : [options.clearDraw.stageId],
  };
  const { data, error } = direction === undefined
    ? await supabase.rpc('delete_stage_v1', args)
    : await supabase.rpc('move_stage_v1', { ...args, p_direction: direction });
  if (error) return { ok: false, error: stageUpdateError(error) };
  if (isRecord(data) && data.ok === true && data.revision === options.expectedRevision + 1) return { ok: true };
  if (isRecord(data) && data.code === 'stage_at_edge') {
    return { ok: false, error: '這個階段已經在最前面或最後面了。' };
  }
  return { ok: false, error: isRecord(data) && data.code === 'stale_revision'
    ? '資料已被其他畫面更新，請重新整理。'
    : stageDrawFailureMessage(isRecord(data) && SAVE_STAGE_DRAW_RPC_CODES.includes(data.code as Exclude<SaveStageDrawFailureCode, 'unknown'>)
      ? data.code as SaveStageDrawFailureCode : 'unknown') };
}

/** Delete and renumber in one database transaction. */
export async function deleteStage(
  target: ManualStageTarget,
  ownerId: string,
  existing: readonly StageRecord[],
  options: StageDrawClearFirst,
): Promise<WriteResult> {
  if (!(await owns(target.tournamentId, ownerId))) return { ok: false, error: GENERIC_WRITE_ERROR };
  const remainingStages = existing
    .filter((stage) => stage.divisionId === target.divisionId && stage.id !== target.stageId)
    .sort((a, b) => a.stageOrder - b.stageOrder);
  if (remainingStages.at(-1)?.format === 'group_double_elim') {
    return { ok: false, error: GROUP_DOUBLE_ELIM_LAST_STAGE_ERROR };
  }
  return writeStageOrder(target, options);
}

/** Swap neighbors and normalize order in one database transaction. */
export async function moveStage(
  target: ManualStageTarget,
  ownerId: string,
  direction: 'up' | 'down',
  existing: readonly StageRecord[],
  options: StageDrawClearFirst,
): Promise<WriteResult> {
  if (!(await owns(target.tournamentId, ownerId))) return { ok: false, error: GENERIC_WRITE_ERROR };
  if (reorderSteps(existing, target.stageId, direction) === null) {
    return { ok: false, error: '這個階段已經在最前面或最後面了。' };
  }
  if (moveLeavesGroupDoubleElimLast(existing, target.stageId, direction)) {
    return { ok: false, error: GROUP_DOUBLE_ELIM_LAST_STAGE_ERROR };
  }
  return writeStageOrder(target, options, direction);
}

/** M36: the server recomputes the cascade; confirm is only a set comparison. */
export async function rollbackCorrectMatchScore(
  tournamentId: string,
  expected: AtomicScoreExpected & { actualStartedAt: string | null },
  next: NextScore,
  options: { preview: true } | { preview: false; expectedRevision: number; confirm: string[] },
): Promise<import('@/lib/board/rollback-correction').RollbackResult> {
  const { readRollbackResult } = await import('@/lib/board/rollback-correction');
  const payload = buildAtomicScoreCorrectionPayload(expected, next);
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('rollback_correct_match_score_v1', {
      p_tournament_id: tournamentId,
      p_payload: { ...payload, target: { ...payload.target,
        expected: { ...payload.target.expected, actual_started_at: expected.actualStartedAt } },
        preview: options.preview,
        ...(options.preview ? {} : { expected_revision: options.expectedRevision, confirm: options.confirm }),
      },
    });
    return error ? { ok: false, code: 'unknown' } : readRollbackResult(data);
  } catch { return { ok: false, code: 'unknown' }; }
}
