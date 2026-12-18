/**
 * 競賽規程的資料庫讀寫（#14，計畫 §2.1、§4.3、§4.4、§5.2）。
 *
 * Server modules only。`tournament_rules` 只有擁有者讀得到也寫得進（RLS），這裡再用
 * `owner_id` 確認一次擁有權，理由同 `src/lib/divisions/repository.ts`：RLS 離被放寬
 * 只有一次編輯的距離。
 *
 * 存檔是 CAS：有列時 `.eq('revision', expected)` 的單一 UPDATE，0 列＝別的分頁或裝置
 * 已經存過；還沒有列時 INSERT，兩個分頁同時第一次存撞主鍵（23505）＝同一個衝突。
 * `revision`、`published_at` 與時間戳由資料庫寫（trigger 與 `set_rules_public_v1`），
 * 這裡從不送出。
 */

import 'server-only';

import { createClient } from '@/lib/supabase/server';
import type { Json } from '@/lib/supabase/database.types';

import type { AwardTier } from './awards';
import type { RulesDocument } from './model';
import {
  RULES_COLUMNS,
  copiedFieldColumns,
  readRulesRow,
  readSetRulesPublicResponse,
  registrationColumns,
  sectionsColumn,
  type CopiedRulesFields,
  type RulesRecord,
  type SetRulesPublicResult,
} from './records';
import { REGISTRATION_EXCLUSIVE_ERROR, REGISTRATION_ORDER_ERROR, type RegistrationInput } from './validate';

/** Postgres `unique_violation`: two first saves raced on the primary key. */
const UNIQUE_VIOLATION = '23505';

export const RULES_CONFLICT_ERROR = '規程已在其他分頁或裝置修改，請重新整理。';
const GENERIC_WRITE_ERROR = '儲存失敗，請稍後再試一次。';

const REGISTRATION_CHECKS = {
  tournament_rules_registration_opens_exclusive: { field: 'opensAt', error: REGISTRATION_EXCLUSIVE_ERROR },
  tournament_rules_registration_chronology: { field: 'opensAt', error: REGISTRATION_ORDER_ERROR },
  tournament_rules_registration_opens_sane: { field: 'opensAt', error: '請輸入有效的報名開始日期與時間。' },
  tournament_rules_registration_closes_sane: { field: 'closesAt', error: '請輸入有效的報名期限日期與時間。' },
} as const;

export type RulesWriteResult =
  | { ok: true; revision: number }
  /** The CAS lost: 0 rows at the expected revision, or a racing first INSERT. */
  | { ok: false; reason: 'conflict'; error: string }
  | { ok: false; reason: 'field'; field: 'opensAt' | 'closesAt'; error: string }
  | { ok: false; reason: 'not_owner' | 'error'; error: string };

/**
 * Whether `ownerId` owns the tournament, checked with an explicit `owner_id`
 * filter (not only RLS: published tournaments are readable by every signed-in
 * user). A read error counts as "not yours".
 */
export async function ownsTournament(tournamentId: string, ownerId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('tournaments')
    .select('id')
    .eq('id', tournamentId)
    .eq('owner_id', ownerId)
    .maybeSingle();

  if (error) {
    console.error('[rules] ownership check failed:', error.code, error.message);
    return false;
  }

  return data !== null;
}

/**
 * The owner's rules, or `null` when the tournament has no rules row yet (the
 * editor then shows the default 14 chapters). Throws on a read error or when
 * the caller does not own the tournament.
 */
export async function readRules(tournamentId: string, ownerId: string): Promise<RulesRecord | null> {
  if (!(await ownsTournament(tournamentId, ownerId))) throw new Error('無法載入競賽規程。');

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('tournament_rules')
    .select(RULES_COLUMNS)
    .eq('tournament_id', tournamentId)
    .maybeSingle();

  if (error) {
    console.error('[rules] read failed:', error.code, error.message);
    throw new Error('無法載入競賽規程。');
  }

  if (data === null) return null;

  const record = readRulesRow(data);

  if (record === null) {
    console.error('[rules] stored row failed validation:', tournamentId);
    throw new Error('無法載入競賽規程。');
  }

  return record;
}

/**
 * Rules rows of several tournaments, keyed by tournament id; a tournament
 * without a row is absent. The caller passes ids it already filtered by
 * `owner_id` (e.g. from `listTournaments(ownerId)`); RLS on `tournament_rules`
 * (owner only) is the second guard. Rows that fail to read are skipped.
 */
export async function readRulesForTournaments(tournamentIds: readonly string[]): Promise<Map<string, RulesRecord>> {
  const result = new Map<string, RulesRecord>();

  if (tournamentIds.length === 0) return result;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('tournament_rules')
    .select(RULES_COLUMNS)
    .in('tournament_id', [...tournamentIds]);

  if (error) {
    console.error('[rules] batch read failed:', error.code, error.message);
    throw new Error('無法載入其他賽事的規程。');
  }

  for (const row of data ?? []) {
    const record = readRulesRow(row);

    if (record !== null && tournamentIds.includes(record.tournamentId)) result.set(record.tournamentId, record);
  }

  return result;
}

type RulesColumnsWrite = { sections?: Json } & ReturnType<typeof copiedFieldColumns>;

/**
 * Insert when `expectedRevision` is null (no row yet), else a CAS UPDATE.
 * Both select the new revision back.
 */
async function writeRules(
  tournamentId: string,
  ownerId: string,
  expectedRevision: number | null,
  columns: RulesColumnsWrite,
): Promise<RulesWriteResult> {
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    return { ok: false, reason: 'conflict', error: RULES_CONFLICT_ERROR };
  }

  if (!(await ownsTournament(tournamentId, ownerId))) {
    return { ok: false, reason: 'not_owner', error: GENERIC_WRITE_ERROR };
  }

  const supabase = await createClient();
  const { data, error } =
    expectedRevision === null
      ? await supabase
          .from('tournament_rules')
          .insert({ tournament_id: tournamentId, ...columns })
          .select('revision')
          .maybeSingle()
      : await supabase
          .from('tournament_rules')
          .update(columns)
          .eq('tournament_id', tournamentId)
          .eq('revision', expectedRevision)
          .select('revision')
          .maybeSingle();

  if (error) {
    if (error.code === UNIQUE_VIOLATION) return { ok: false, reason: 'conflict', error: RULES_CONFLICT_ERROR };

    if (error.code === '23514') {
      // PostgREST forwards PostgreSQL's message without a constraint property.
      const constraint = /^new row for relation "tournament_rules" violates check constraint "([a-z_]+)"$/u.exec(error.message)?.[1];
      if (constraint && Object.hasOwn(REGISTRATION_CHECKS, constraint)) {
        return { ok: false, reason: 'field', ...REGISTRATION_CHECKS[constraint as keyof typeof REGISTRATION_CHECKS] };
      }
    }

    console.error('[rules] write failed:', error.code, error.message);
    return { ok: false, reason: 'error', error: GENERIC_WRITE_ERROR };
  }

  if (data === null) return { ok: false, reason: 'conflict', error: RULES_CONFLICT_ERROR };

  return { ok: true, revision: data.revision };
}

/**
 * Saves the chapters (the rules page), plus the registration/award fields the
 * owner chose to copy from another tournament — same row, same statement.
 * `document` must come from `normalizeRulesDocument`; `copied` values must
 * have passed the registration/award validators.
 */
export function saveRulesDocument(
  tournamentId: string,
  ownerId: string,
  expectedRevision: number | null,
  document: RulesDocument,
  copied: CopiedRulesFields = {},
): Promise<RulesWriteResult> {
  return writeRules(tournamentId, ownerId, expectedRevision, {
    ...copiedFieldColumns(copied),
    sections: sectionsColumn(document) as unknown as Json,
  });
}

/**
 * Saves the five registration and award fields (the 「報名與頒獎」 form). With
 * no row yet, inserts one whose `sections` is the database default (empty
 * document).
 */
export function saveRulesRegistration(
  tournamentId: string,
  ownerId: string,
  expectedRevision: number | null,
  registration: RegistrationInput,
  awardRule: AwardTier[] | null,
): Promise<RulesWriteResult> {
  return writeRules(tournamentId, ownerId, expectedRevision, registrationColumns(registration, awardRule));
}

/** The rules' own public switch. Never touches the tournament's publication. */
export async function setRulesPublic(tournamentId: string, isPublic: boolean): Promise<SetRulesPublicResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('set_rules_public_v1', {
    p_tournament_id: tournamentId,
    p_public: isPublic,
  });

  if (error) {
    console.error('[rules] set public failed:', error.code, error.message);
    return { ok: false, code: 'error' };
  }

  return readSetRulesPublicResponse(data);
}
