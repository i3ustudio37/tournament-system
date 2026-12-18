import { formatClockMinute } from '@/lib/clock-text';
import { DUPLICATE_EVENT_DAY_ERROR, END_OF_DAY_MINUTE, eventDayDatesWithinSpan, isEventDayDate, validateDivisionName, validateExistingEventDayInput } from '@/lib/divisions/validate';
import { LIMITS } from '@/lib/stages/config';
import { STAGE_TEMPLATES, type StageTemplateId } from '@/lib/stages/templates';
import { MAX_TEAMS } from '@/lib/teams/types';
import { validateTournamentInput } from './validate';

interface QuickSetupBreak {
  startMinute: number;
  durationMinutes: number;
}

interface QuickSetupDay {
  date: string;
  startMinute: number;
  endMinute: number;
  breaks: QuickSetupBreak[];
}

interface QuickSetupDivision {
  name: string;
  templateId: StageTemplateId | null;
  estimatedTeamCount: number | null;
  /** One-based positions in the draft's days array. */
  dayNos: number[];
}

export interface QuickSetupDraft {
  name: string;
  venue: string | null;
  days: QuickSetupDay[];
  courtCount: number;
  divisions: QuickSetupDivision[];
}

export interface QuickSetupPayload extends QuickSetupDraft {
  version: 1;
  public_slug: string;
}

export interface QuickSetupIssue {
  field: 'draft' | 'name' | 'venue' | 'days' | 'courtCount' | 'divisions';
  message: string;
  index?: number;
}

type ValidationResult =
  | { ok: true; value: QuickSetupDraft }
  | { ok: false; issues: QuickSetupIssue[] };

const MAX_DAYS = 14;
const MAX_BREAKS_PER_DAY = 16;
const MAX_DIVISIONS = 32;
const TRIM_NAME = /^[\s\u0085]+|[\s\u0085]+$/gu;
const VISIBLE_NAME = /[^\s\p{Cc}\p{Cf}\u0085]/u;

function invalid(field: QuickSetupIssue['field'], message: string, index?: number): ValidationResult {
  return { ok: false, issues: [{ field, message, ...(index === undefined ? {} : { index }) }] };
}

function hasFields<Key extends string>(raw: unknown, keys: readonly Key[]): raw is Record<Key, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    && Object.keys(raw).length === keys.length
    && keys.every((key) => Object.hasOwn(raw, key));
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function isQuickSetupTemplateId(value: unknown): value is StageTemplateId {
  return STAGE_TEMPLATES.some(({ id }) => id === value);
}

function readDay(raw: unknown): { value: QuickSetupDay } | { error: string } {
  if (!hasFields(raw, ['date', 'startMinute', 'endMinute', 'breaks'])
    || typeof raw.date !== 'string'
    || !isIntegerIn(raw.startMinute, 0, END_OF_DAY_MINUTE - 1)
    || !isIntegerIn(raw.endMinute, 1, END_OF_DAY_MINUTE)
    || !Array.isArray(raw.breaks)) {
    return { error: '比賽日時間或休息資料格式不正確。' };
  }
  if (!isEventDayDate(raw.date)) return { error: '請以 YYYY-MM-DD 格式輸入真實日期。' };
  if (raw.breaks.length > MAX_BREAKS_PER_DAY) {
    return { error: `一個比賽日最多只能設定 ${MAX_BREAKS_PER_DAY} 段休息。` };
  }

  const breaks: QuickSetupBreak[] = [];
  for (const candidate of raw.breaks) {
    if (!hasFields(candidate, ['startMinute', 'durationMinutes'])
      || !isIntegerIn(candidate.startMinute, 0, END_OF_DAY_MINUTE - 1)
      || !isIntegerIn(candidate.durationMinutes, LIMITS.breakMinutes.min, LIMITS.breakMinutes.max)) {
      return { error: '請輸入有效的休息開始時間與長度。' };
    }
    breaks.push({ startMinute: candidate.startMinute, durationMinutes: candidate.durationMinutes });
  }

  const checked = validateExistingEventDayInput({
    start: formatClockMinute(raw.startMinute),
    end: formatClockMinute(raw.endMinute),
    breakStarts: breaks.map(({ startMinute }) => formatClockMinute(startMinute)),
    breakMinutes: breaks.map(({ durationMinutes }) => String(durationMinutes)),
    breakLabels: breaks.map(() => ''),
  });
  if (!checked.ok) return { error: checked.error };

  return {
    value: {
      date: raw.date,
      startMinute: checked.value.startMinute,
      endMinute: checked.value.endMinute,
      breaks: checked.value.breaks.map(({ startMinute, durationMinutes }) => ({ startMinute, durationMinutes })),
    },
  };
}

/** Validate and normalize a draft before creating any payload or requesting a slug. */
export function validateQuickSetupDraft(raw: unknown): ValidationResult {
  if (!hasFields(raw, ['name', 'venue', 'days', 'courtCount', 'divisions'])) {
    return invalid('draft', '快速建立資料格式不正確。');
  }
  if (typeof raw.name !== 'string' || !VISIBLE_NAME.test(raw.name) || raw.name.includes('\0')) {
    return invalid('name', '請輸入賽事名稱。');
  }
  if (raw.venue !== null && (typeof raw.venue !== 'string' || raw.venue.includes('\0'))) {
    return invalid('venue', '地點格式不正確。');
  }
  const name = raw.name.replace(TRIM_NAME, '');
  const venue = raw.venue?.replace(TRIM_NAME, '') ?? null;
  const nameCheck = validateTournamentInput({ name, venue: null });
  if (!nameCheck.ok) return invalid('name', nameCheck.error);
  const tournament = validateTournamentInput({ name, venue });
  if (!tournament.ok) return invalid('venue', tournament.error);

  if (!Array.isArray(raw.days) || raw.days.length > MAX_DAYS) {
    return invalid('days', `最多可設定 ${MAX_DAYS} 個比賽日。`);
  }
  if (!isIntegerIn(raw.courtCount, 0, LIMITS.courts.max)) {
    return invalid('courtCount', `場地數量必須是 0 到 ${LIMITS.courts.max} 之間的整數。`);
  }
  if (!Array.isArray(raw.divisions) || raw.divisions.length > MAX_DIVISIONS) {
    return invalid('divisions', `最多可設定 ${MAX_DIVISIONS} 個組別。`);
  }

  const inputDays: { day: QuickSetupDay; inputDayNo: number }[] = [];
  const dates = new Set<string>();
  for (const [index, rawDay] of raw.days.entries()) {
    const candidate = readDay(rawDay);
    if ('error' in candidate) return invalid('days', candidate.error, index);
    const { value: day } = candidate;
    if (dates.has(day.date)) return invalid('days', DUPLICATE_EVENT_DAY_ERROR, index);
    dates.add(day.date);
    inputDays.push({ day, inputDayNo: index + 1 });
  }
  inputDays.sort((a, b) => a.day.date.localeCompare(b.day.date));
  const days = inputDays.map(({ day }) => day);
  const sortedDayNoByInput = new Map(inputDays.map(({ inputDayNo }, index) => [inputDayNo, index + 1]));
  if (days.length > 0 && !eventDayDatesWithinSpan(days[0].date, days[days.length - 1].date)) {
    return invalid('days', '第一天與最後一天須相隔 366 天以內。');
  }

  const divisions: QuickSetupDivision[] = [];
  const names = new Set<string>();
  for (const [index, division] of raw.divisions.entries()) {
    if (!hasFields(division, ['name', 'templateId', 'estimatedTeamCount', 'dayNos'])) {
      return invalid('divisions', '組別資料格式不正確。', index);
    }
    if (typeof division.name !== 'string' || !VISIBLE_NAME.test(division.name) || division.name.includes('\0')) {
      return invalid('divisions', '請輸入組別名稱。', index);
    }
    const checkedName = validateDivisionName(division.name.replace(TRIM_NAME, ''));
    if (!checkedName.ok) return invalid('divisions', checkedName.error, index);
    if (names.has(checkedName.value)) return invalid('divisions', '組別名稱不得重複。', index);
    if (division.templateId !== null && !isQuickSetupTemplateId(division.templateId)) {
      return invalid('divisions', '請選擇有效的賽制範本。', index);
    }
    if (division.estimatedTeamCount !== null && !isIntegerIn(division.estimatedTeamCount, 2, MAX_TEAMS)) {
      return invalid('divisions', `估計隊數必須是 2 到 ${MAX_TEAMS} 之間的整數。`, index);
    }
    if (!Array.isArray(division.dayNos) || division.dayNos.length > days.length) {
      return invalid('divisions', '請選擇有效的比賽日。', index);
    }
    const dayNos: number[] = [];
    for (const dayNo of division.dayNos) {
      if (!isIntegerIn(dayNo, 1, days.length)) return invalid('divisions', '請選擇有效的比賽日。', index);
      dayNos.push(sortedDayNoByInput.get(dayNo)!);
    }
    if (new Set(dayNos).size !== dayNos.length) {
      return invalid('divisions', '請選擇有效的比賽日。', index);
    }
    if (days.length > 0 && dayNos.length === 0) {
      return invalid('divisions', '每個組別至少選擇一個比賽日。', index);
    }
    names.add(checkedName.value);
    divisions.push({
      name: checkedName.value,
      templateId: division.templateId,
      estimatedTeamCount: division.estimatedTeamCount,
      dayNos: dayNos.sort((a, b) => a - b),
    });
  }

  return {
    ok: true,
    value: { name: tournament.value.name, venue: tournament.value.venue, days, courtCount: raw.courtCount, divisions },
  };
}

export function buildQuickSetupPayload(draft: QuickSetupDraft, slug: string): QuickSetupPayload {
  return { ...draft, version: 1, public_slug: slug };
}
