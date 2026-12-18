'use server';

/**
 * 賽事設定「報名與頒獎」的存檔（#14 計畫 §2.1、§4.4）。
 *
 * 和 `updateTournament` 分開：寫的是 `tournament_rules`（只有擁有者讀得到），
 * 有自己的 revision CAS。發布後仍可改（這張表沒有發布鎖）。
 *
 * 三個參數都來自瀏覽器，一律當作 `unknown`：先登入、確認擁有權（`owner_id`），
 * 再以 B1 的驗證器檢查；repository 會再確認一次擁有權，資料庫 CHECK 是最後一道。
 */

import { revalidatePath } from 'next/cache';

import { RULES_CONFLICT_ERROR, saveRulesRegistration } from '@/lib/rules/repository';
import { REGISTRATION_PERIOD_KEYS, validateAwardRule, validateRegistrationInput, validateRegistrationPeriod } from '@/lib/rules/validate';
import { isEventDayDate } from '@/lib/divisions/validate';
import { requireUser } from '@/lib/supabase/auth';
import { getTournamentDetail } from '@/lib/teams/repository';
import { trimPublicText } from '@/lib/text/public-text';
import { parseTournamentId } from '@/lib/tournaments/validate';

const NOT_FOUND_ERROR = '找不到這場賽事，或賽事已刪除。';
const GENERIC_ERROR = '無法儲存，請稍後再試。';
const SHAPE_ERROR = '報名資訊格式不正確，請重新整理後再試。';

const VALUE_KEYS = ['deadline', 'url', 'contacts', 'entryFee', 'awardRule', ...REGISTRATION_PERIOD_KEYS] as const;
/** Far above the 3 contacts / 8 tiers allowed; only stops a huge payload before the validators walk it. */
const MAX_LIST_INPUT = 20;

export type RegistrationSaveResult =
  | { ok: true; revision: number; savedAt: number }
  | { ok: false; error: string; field?: string; conflict?: boolean };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function read(value: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

const trimText = (value: unknown): unknown => (typeof value === 'string' ? trimPublicText(value) : value);

/**
 * Trims the text of each contact row. Every own key is kept (including an
 * unexpected one such as `__proto__`, which `Object.fromEntries` defines as a
 * plain own property), so the validator still sees and rejects it.
 */
function trimContacts(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;

  return raw.map((item) =>
    isPlainObject(item) ? Object.fromEntries(Object.entries(item).map(([key, value]) => [key, trimText(value)])) : item,
  );
}

function parseExpectedRevision(raw: unknown): number | null | undefined {
  if (raw === null) return null;

  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
}

/**
 * Save the deadline, link, contacts, fee and award rule.
 *
 * `expectedRevision` is the rules row's revision when the page loaded, or
 * `null` when there was no row (the save then inserts one with the default,
 * empty chapters). A stale revision, or two first saves racing, is a conflict.
 */
export async function saveRegistration(
  tournamentId: unknown,
  expectedRevision: unknown,
  values: unknown,
): Promise<RegistrationSaveResult> {
  const user = await requireUser();
  const id = parseTournamentId(tournamentId);

  if (id === null) return { ok: false, error: NOT_FOUND_ERROR };

  const revision = parseExpectedRevision(expectedRevision);

  if (revision === undefined) return { ok: false, error: RULES_CONFLICT_ERROR, conflict: true };

  // Ownership from a trusted row, filtered by `owner_id` (not only RLS).
  let detail: Awaited<ReturnType<typeof getTournamentDetail>>;

  try {
    detail = await getTournamentDetail(id, user.id);
  } catch {
    return { ok: false, error: GENERIC_ERROR };
  }

  if (detail === null) return { ok: false, error: NOT_FOUND_ERROR };

  if (!isPlainObject(values) || Object.keys(values).some((key) => !(VALUE_KEYS as readonly string[]).includes(key))) {
    return { ok: false, error: SHAPE_ERROR };
  }

  const contacts = read(values, 'contacts');
  const awardRule = read(values, 'awardRule');

  if (
    (Array.isArray(contacts) && contacts.length > MAX_LIST_INPUT) ||
    (Array.isArray(awardRule) && awardRule.length > MAX_LIST_INPUT)
  ) {
    return { ok: false, error: SHAPE_ERROR };
  }

  const registration = validateRegistrationInput({
    deadline: trimText(read(values, 'deadline')),
    url: trimText(read(values, 'url')),
    contacts: trimContacts(contacts),
    entryFee: trimText(read(values, 'entryFee')),
  });

  if (!registration.ok) return { ok: false, error: registration.message, field: registration.field };

  if (REGISTRATION_PERIOD_KEYS.some((key) => Object.hasOwn(values, key))) {
    if (Object.hasOwn(values, 'deadline')) return { ok: false, error: SHAPE_ERROR };
    const period = validateRegistrationPeriod(Object.fromEntries(
      REGISTRATION_PERIOD_KEYS.filter((key) => Object.hasOwn(values, key)).map((key) => [key, values[key]]),
    ));
    if (!period.ok) return { ok: false, error: period.message, field: period.field };
    registration.value.period = period.value;
  } else if (registration.value.deadline !== null && !isEventDayDate(registration.value.deadline)) {
    return { ok: false, error: '請輸入有效的報名期限日期與時間。', field: 'deadline' };
  }

  const award = validateAwardRule(awardRule);

  if (!award.ok) return { ok: false, error: award.message, field: award.field };

  const result = await saveRulesRegistration(id, user.id, revision, registration.value, award.value);

  if (!result.ok) {
    if (result.reason === 'field') return { ok: false, error: result.error, field: result.field };
    return result.reason === 'conflict'
      ? { ok: false, error: RULES_CONFLICT_ERROR, conflict: true }
      : { ok: false, error: result.reason === 'not_owner' ? NOT_FOUND_ERROR : result.error };
  }

  revalidatePath(`/t/${id}`);
  revalidatePath(`/t/${id}/rules`);
  revalidatePath(`/p/${detail.publicSlug}/intro`);

  return { ok: true, revision: result.revision, savedAt: Date.now() };
}
