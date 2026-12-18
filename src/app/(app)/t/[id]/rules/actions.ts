'use server';

/**
 * 競賽規程編輯頁的 server actions（#14 計畫 §4.3、§5.2）。
 *
 * 所有參數都來自瀏覽器，一律當作 `unknown`：先登入、確認擁有權（明確 `owner_id`，
 * 不只靠 RLS——已發布賽事對所有登入者可讀），再以 B1 的驗證器檢查；repository 會再
 * 確認一次擁有權，資料庫 CHECK 與 RLS 是最後一道。
 *
 * - `saveRules`：章節文件＋（只有從上一場複製時才帶的）報名／頒獎欄位，同一列同一個 UPDATE，CAS。
 * - `setRulesPublicAction`：規程自己的公開開關，不改 revision，也不碰賽事的發布。
 * - `listCopySources`／`loadCopySource`：從上一場複製；來源與目標都驗擁有權，只回傳勾選的項目。
 */

import { revalidatePath } from 'next/cache';

import {
  COPY_ITEM_KEYS,
  copyItemAvailability,
  isPastDate,
  parseCopyItems,
  projectCopySource,
  taipeiToday,
  type CopyAvailability,
  type CopyPayload,
} from '@/lib/rules/copy';
import { normalizeRulesDocument } from '@/lib/rules/model';
import {
  ownsTournament,
  readRules,
  readRulesForTournaments,
  saveRulesDocument,
  setRulesPublic,
} from '@/lib/rules/repository';
import { RULES_SAVE_CONFLICT_ERROR, RULES_SHAPE_ERROR as SHAPE_ERROR, parseCopiedFields } from '@/lib/rules/save-input';
import { requireUser } from '@/lib/supabase/auth';
import { listTournaments } from '@/lib/tournaments/queries';
import { parseTournamentId } from '@/lib/tournaments/validate';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';

const DRAFT_KEYS: ReadonlySet<string> = new Set(['sections', 'copiedFields']);

export type RulesSaveResult =
  | { ok: true; revision: number; savedAt: number }
  | {
      ok: false;
      error: string;
      /** The chapter the problem is in, when it is in one. */
      sectionKey?: string | null;
      field?: string;
      conflict?: boolean;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseExpectedRevision(raw: unknown): number | null | undefined {
  if (raw === null) return null;

  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
}

/**
 * Save the chapters (and any copied registration/award values).
 *
 * `expectedRevision` is the rules row's revision when the page loaded or last
 * saved, or `null` when there was no row (the save inserts one). A stale
 * revision, or two first saves racing, is a conflict.
 */
export async function saveRules(tournamentId: unknown, expectedRevision: unknown, draft: unknown): Promise<RulesSaveResult> {
  const user = await requireUser();
  const id = parseTournamentId(tournamentId);

  if (id === null) return { ok: false, error: NOT_FOUND_ERROR };

  const revision = parseExpectedRevision(expectedRevision);

  if (revision === undefined) return { ok: false, error: RULES_SAVE_CONFLICT_ERROR, conflict: true };

  if (!(await ownsTournament(id, user.id))) return { ok: false, error: NOT_FOUND_ERROR };

  if (!isPlainObject(draft) || !Object.hasOwn(draft, 'sections') || Object.keys(draft).some((key) => !DRAFT_KEYS.has(key))) {
    return { ok: false, error: SHAPE_ERROR };
  }

  const document = normalizeRulesDocument(draft.sections);

  if (!document.ok) {
    return { ok: false, error: document.error, sectionKey: document.pointer.key, field: document.pointer.field };
  }

  const copied = parseCopiedFields(Object.hasOwn(draft, 'copiedFields') ? draft.copiedFields : undefined);

  if (!copied.ok) return { ok: false, error: copied.error, field: copied.field };

  const result = await saveRulesDocument(id, user.id, revision, document.value, copied.value);

  if (!result.ok) {
    if (result.reason === 'conflict') return { ok: false, error: RULES_SAVE_CONFLICT_ERROR, conflict: true };
    if (result.reason === 'field') return { ok: false, error: result.error, field: result.field };

    return { ok: false, error: result.reason === 'not_owner' ? NOT_FOUND_ERROR : result.error };
  }

  revalidatePath(`/t/${id}`);
  revalidatePath(`/t/${id}/rules`);
  revalidatePath('/p/[slug]/intro', 'page');

  return { ok: true, revision: result.revision, savedAt: Date.now() };
}

export type RulesPublicResult = { ok: true; publishedAt: string | null } | { ok: false; error: string };

const PUBLIC_ERRORS: Record<'invalid' | 'not_found' | 'no_rules' | 'empty_rules' | 'error', string> = {
  invalid: '無法儲存公開設定，請重新整理後再試。',
  not_found: NOT_FOUND_ERROR,
  no_rules: '請先儲存規程，再公開。',
  empty_rules: '規程沒有任何可見而且有內容的章節，無法公開。',
  error: '無法儲存公開設定，請稍後再試。',
};

/**
 * The rules' own public switch. Returns the updated state; it does not change
 * the rules' revision, so a later save does not report a false conflict.
 */
export async function setRulesPublicAction(tournamentId: unknown, isPublic: unknown): Promise<RulesPublicResult> {
  const user = await requireUser();
  const id = parseTournamentId(tournamentId);

  if (id === null) return { ok: false, error: NOT_FOUND_ERROR };
  if (typeof isPublic !== 'boolean') return { ok: false, error: PUBLIC_ERRORS.invalid };
  if (!(await ownsTournament(id, user.id))) return { ok: false, error: NOT_FOUND_ERROR };

  const result = await setRulesPublic(id, isPublic);

  if (!result.ok) return { ok: false, error: PUBLIC_ERRORS[result.code] };

  revalidatePath(`/t/${id}/rules`);

  return { ok: true, publishedAt: result.publishedAt };
}

export interface CopySourceOption {
  id: string;
  name: string;
  /** First event day, `YYYY-MM-DD`, or null. */
  eventDate: string | null;
  hasRules: boolean;
  availability: CopyAvailability;
  /** The source's registration deadline is before today (Taiwan). */
  deadlinePast: boolean;
}

export type CopySourcesResult = { ok: true; sources: CopySourceOption[] } | { ok: false; error: string };

const COPY_LIST_ERROR = '無法載入其他賽事，請稍後再試。';

/**
 * The owner's other tournaments, newest first, with which items each could
 * give. The list comes from `listTournaments(user.id)` (explicit `owner_id`),
 * never from RLS alone, which would also list others' published tournaments.
 * Only flags leave the server, not the rules themselves.
 */
export async function listCopySources(tournamentId: unknown): Promise<CopySourcesResult> {
  const user = await requireUser();
  const id = parseTournamentId(tournamentId);

  if (id === null) return { ok: false, error: NOT_FOUND_ERROR };
  if (!(await ownsTournament(id, user.id))) return { ok: false, error: NOT_FOUND_ERROR };

  try {
    const tournaments = (await listTournaments(user.id)).filter((tournament) => tournament.id !== id);
    const rules = await readRulesForTournaments(tournaments.map((tournament) => tournament.id));
    const today = taipeiToday();

    return {
      ok: true,
      sources: tournaments.map((tournament) => {
        const record = rules.get(tournament.id) ?? null;

        return {
          id: tournament.id,
          name: tournament.name,
          eventDate: tournament.eventDate,
          hasRules: record !== null,
          availability: copyItemAvailability(record),
          deadlinePast: isPastDate(record?.registration.deadline ?? null, today),
        };
      }),
    };
  } catch {
    return { ok: false, error: COPY_LIST_ERROR };
  }
}

export type CopySourceResult = { ok: true; payload: CopyPayload } | { ok: false; error: string };

const COPY_LOAD_ERROR = '無法讀取來源賽事的規程，請稍後再試。';

/**
 * The checked items of another tournament's rules, for the editor's draft (not
 * written anywhere). Both the target and the source must belong to the caller
 * (`owner_id`); the source cannot be the target; the items must be known keys
 * and available in the source (an empty source item would clear the draft).
 */
export async function loadCopySource(targetId: unknown, sourceId: unknown, items: unknown): Promise<CopySourceResult> {
  const user = await requireUser();
  const target = parseTournamentId(targetId);
  const source = parseTournamentId(sourceId);

  if (target === null || source === null) return { ok: false, error: NOT_FOUND_ERROR };
  if (target === source) return { ok: false, error: '無法從目前這場賽事複製。' };

  const checked = parseCopyItems(items);

  if (checked === null) return { ok: false, error: '複製項目不正確，請重新整理後再試。' };

  const [ownsTarget, ownsSource] = await Promise.all([ownsTournament(target, user.id), ownsTournament(source, user.id)]);

  if (!ownsTarget || !ownsSource) return { ok: false, error: NOT_FOUND_ERROR };

  let record: Awaited<ReturnType<typeof readRules>>;

  try {
    record = await readRules(source, user.id);
  } catch {
    return { ok: false, error: COPY_LOAD_ERROR };
  }

  const availability = copyItemAvailability(record);
  const unavailable = COPY_ITEM_KEYS.filter((key) => checked.includes(key) && !availability[key].available);

  if (record === null || unavailable.length > 0) {
    return { ok: false, error: '來源沒有填勾選的項目，請重新選擇。' };
  }

  return { ok: true, payload: projectCopySource(record, checked) };
}
