import { addCalendarDays, DUPLICATE_EVENT_DAY_ERROR, isEventDayDate, MAX_EVENT_DAYS } from '@/lib/divisions/validate';
import { LIMITS } from '@/lib/stages/config';
import { isQuickSetupTemplateId, validateQuickSetupDraft, type QuickSetupDraft } from './quick-setup';
import { DEFAULT_DAY_SLOTS, MAX_QUICK_SLOTS, quickSlotsToDay, type QuickSlot } from './quick-setup-slots';

export const MAX_QUICK_DAYS = MAX_EVENT_DAYS;
export const MAX_QUICK_DIVISIONS = 32;
export const QUICK_STEPS = ['name', 'days', 'courts', 'divisions', 'estimate'] as const;
export type QuickStep = (typeof QUICK_STEPS)[number];
export type QuickQuestion = Exclude<QuickStep, 'estimate'>;
type OptionalStep = Exclude<QuickQuestion, 'name'>;

export interface QuickDivisionFields {
  name: string;
  templateId: QuickSetupDraft['divisions'][number]['templateId'];
  teamCount: string;
  dayNos: number[];
}

export interface QuickSetupFields {
  step: QuickStep;
  answered: QuickQuestion[];
  name: string;
  venue: string;
  /** Legacy draft and style-check input. Reads expand it into dayDates. */
  firstDate: string;
  dayDates?: string[];
  daySlots: QuickSlot[][];
  courtCount: number;
  divisions: QuickDivisionFields[];
  skipped: OptionalStep[];
}

export function newQuickDivision(dayCount: number): QuickDivisionFields {
  return { name: '', templateId: null, teamCount: '', dayNos: allDayNos(dayCount) };
}

function allDayNos(dayCount: number) {
  return Array.from({ length: dayCount }, (_, index) => index + 1);
}

export const INITIAL_FIELDS: QuickSetupFields = {
  step: 'name', answered: [], name: '', venue: '', firstDate: '',
  daySlots: [DEFAULT_DAY_SLOTS], courtCount: 1, divisions: [newQuickDivision(1)], skipped: [],
};

export function quickDates(firstDate: string, length: number): string[] | null {
  if (!isEventDayDate(firstDate)) return null;

  const date = new Date(firstDate + 'T00:00:00Z');
  const dates = Array.from({ length }, (_, index) => {
    const next = new Date(date);
    next.setUTCDate(date.getUTCDate() + index);
    return next.toISOString().split('T')[0];
  });
  return dates.every(isEventDayDate) ? dates : null;
}

export function quickSetupDates(fields: QuickSetupFields): string[] {
  return fields.dayDates ?? quickDates(fields.firstDate, fields.daySlots.length) ?? fields.daySlots.map(() => '');
}

export function addQuickDay(fields: QuickSetupFields): QuickSetupFields {
  const { daySlots } = fields;
  const dates = quickSetupDates(fields);
  const last = dates.at(-1) ?? '';
  const next = addCalendarDays(last, 1);
  if (daySlots.length >= MAX_QUICK_DAYS || next === null || dates.some((date) => !isEventDayDate(date))
    || new Set(dates).size !== dates.length) return fields;
  return {
    ...fields,
    dayDates: [...dates, next],
    daySlots: [...daySlots, daySlots.at(-1)!.map((slot) => ({ ...slot }))],
    divisions: fields.divisions.map((division) => ({ ...division, dayNos: [...division.dayNos, daySlots.length + 1] })),
  };
}

export function removeQuickDay(fields: QuickSetupFields, index: number): QuickSetupFields {
  if (fields.daySlots.length <= 1 || index < 0 || index >= fields.daySlots.length) return fields;
  const dayDates = quickSetupDates(fields).filter((_, position) => position !== index);
  return reorderQuickDays({
    ...fields,
    firstDate: dayDates[0],
    daySlots: fields.daySlots.filter((_, position) => position !== index),
    divisions: fields.divisions.map((division) => {
      const dayNos = division.dayNos.filter((dayNo) => dayNo !== index + 1)
        .map((dayNo) => dayNo > index + 1 ? dayNo - 1 : dayNo);
      return { ...division, dayNos: dayNos.length ? dayNos : allDayNos(dayDates.length) };
    }),
  }, dayDates);
}

export function toggleQuickDivisionDay(fields: QuickSetupFields, divisionIndex: number, dayNo: number): QuickSetupFields {
  const division = fields.divisions[divisionIndex];
  if (!division || !Number.isInteger(dayNo) || dayNo < 1 || dayNo > fields.daySlots.length) return fields;
  const selected = division.dayNos.includes(dayNo);
  if (selected && division.dayNos.length === 1) return fields;
  const dayNos = selected ? division.dayNos.filter((value) => value !== dayNo)
    : [...division.dayNos, dayNo].sort((a, b) => a - b);
  return {
    ...fields,
    divisions: fields.divisions.map((entry, index) => index === divisionIndex ? { ...entry, dayNos } : entry),
  };
}

export function changeQuickDayDate(fields: QuickSetupFields, index: number, date: string): QuickSetupFields {
  const dates = quickSetupDates(fields).map((previous, position) => position === index ? date : previous);
  return reorderQuickDays(fields, dates);
}

function reorderQuickDays(fields: QuickSetupFields, dates: string[]): QuickSetupFields {
  if (dates.some((dayDate) => !isEventDayDate(dayDate)) || new Set(dates).size !== dates.length) {
    return { ...fields, dayDates: dates };
  }
  const days = dates.map((dayDate, oldIndex) => ({ dayDate, oldIndex }))
    .sort((left, right) => left.dayDate.localeCompare(right.dayDate));
  const dayNoByOldIndex = new Map(days.map(({ oldIndex }, position) => [oldIndex, position + 1]));
  return {
    ...fields,
    firstDate: days[0].dayDate,
    dayDates: days.map(({ dayDate }) => dayDate),
    daySlots: days.map(({ oldIndex }) => fields.daySlots[oldIndex]),
    divisions: fields.divisions.map((division) => ({
      ...division,
      dayNos: division.dayNos.map((dayNo) => dayNoByOldIndex.get(dayNo - 1)!).sort((left, right) => left - right),
    })),
  };
}

function newPayload(fields: QuickSetupFields): QuickSetupDraft {
  return { name: fields.name, venue: fields.venue, days: [], courtCount: 0, divisions: [] };
}

export function canSkipQuickSetup(fields: QuickSetupFields): boolean {
  return validateQuickSetupDraft(newPayload(fields)).ok;
}

export function canSubmitQuickSetup(pending: boolean, valid: boolean): boolean {
  return valid && !pending;
}

/** Validate the current answer without validating skipped or unfinished questions. */
export function checkQuickSetup(fields: QuickSetupFields, step: QuickStep) {
  const payload = newPayload(fields);
  if ((step === 'days' || step === 'estimate') && !fields.skipped.includes('days')) {
    const dates = quickSetupDates(fields);
    const invalidDate = dates.findIndex((date) => !isEventDayDate(date));
    if (invalidDate >= 0) return { ok: false, step: 'days', message: '請選擇有效的日期。', index: invalidDate } as const;
    const repeatedDate = dates.findIndex((date, index) => dates.indexOf(date) !== index);
    if (repeatedDate >= 0) return { ok: false, step: 'days', message: DUPLICATE_EVENT_DAY_ERROR, index: repeatedDate } as const;
    for (const [index, slots] of fields.daySlots.entries()) {
      const day = quickSlotsToDay(dates[index], slots);
      if (!day) return {
        ok: false, step: 'days', message: `無法使用第 ${index + 1} 天的時段。`, index,
      } as const;
      payload.days.push(day);
    }
  }
  if ((step === 'courts' || (step === 'estimate' && fields.answered.includes('courts')))
    && !fields.skipped.includes('courts')) {
    payload.courtCount = fields.courtCount;
  }
  if ((step === 'divisions' || step === 'estimate') && !fields.skipped.includes('divisions')) {
    payload.divisions = fields.divisions.map(({ name, templateId, teamCount, dayNos }) => ({
      name, templateId, estimatedTeamCount: teamCount === '' ? null : Number(teamCount),
      dayNos: payload.days.length ? dayNos : [],
    }));
  }
  const validated = validateQuickSetupDraft(payload);
  if (validated.ok) return validated;
  const issue = validated.issues[0];
  const invalidStep = issue.field === 'divisions' ? 'divisions'
    : issue.field === 'days' ? 'days' : issue.field === 'courtCount' ? 'courts' : 'name';
  return { ok: false, step: invalidStep, message: issue.message, index: issue.index } as const;
}

const STORAGE_PREFIX = 'organizer-quick-setup:';

export function quickSetupStorageKey(userId: string): string {
  return STORAGE_PREFIX + 'v3:' + userId;
}

export function clearOtherQuickSetupDrafts(storage: Storage, currentKey: string): void {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(STORAGE_PREFIX) && key !== currentKey) storage.removeItem(key);
  }
}

export function readQuickSetupFields(storage: Storage, key: string): QuickSetupFields | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (isQuickSetupFields(value)) return { ...value, dayDates: quickSetupDates(value) };
  } catch {
    // Discard malformed drafts.
  }
  storage.removeItem(key);
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQuickStep(value: unknown): value is QuickStep {
  return QUICK_STEPS.some((item) => item === value);
}

function isQuickSetupFields(value: unknown): value is QuickSetupFields {
  if (!isRecord(value)) return false;
  const { step, answered, name, venue, firstDate, dayDates, daySlots, courtCount, divisions, skipped } = value;
  return isQuickStep(step) && Array.isArray(answered)
    && answered.length <= 4 && answered.every((item) => item !== 'estimate' && isQuickStep(item))
    && typeof name === 'string' && typeof venue === 'string'
    && typeof firstDate === 'string'
    && Array.isArray(daySlots) && daySlots.length > 0 && daySlots.length <= MAX_QUICK_DAYS
    && (dayDates === undefined
      ? firstDate === '' || quickDates(firstDate, daySlots.length) !== null
      : Array.isArray(dayDates) && dayDates.length === daySlots.length
        && dayDates.every((date: unknown) => typeof date === 'string' && (date === '' || isEventDayDate(date))))
    && daySlots.every((slots: unknown) => Array.isArray(slots) && slots.length > 0 && slots.length <= MAX_QUICK_SLOTS
      && slots.every((slot: unknown) => isRecord(slot) && (slot.kind === 'game' || slot.kind === 'break')
        && typeof slot.start === 'string' && typeof slot.end === 'string'))
    && typeof courtCount === 'number' && Number.isInteger(courtCount) && courtCount >= 1 && courtCount <= LIMITS.courts.max
    && Array.isArray(divisions) && divisions.length <= MAX_QUICK_DIVISIONS
    && divisions.every((entry: unknown) => isRecord(entry) && typeof entry.name === 'string'
      && (entry.templateId === null || isQuickSetupTemplateId(entry.templateId))
      && typeof entry.teamCount === 'string'
      && Array.isArray(entry.dayNos) && entry.dayNos.length > 0 && entry.dayNos.length <= daySlots.length
      && new Set(entry.dayNos).size === entry.dayNos.length
      && entry.dayNos.every((dayNo: unknown) =>
        typeof dayNo === 'number' && Number.isInteger(dayNo) && dayNo >= 1 && dayNo <= daySlots.length))
    && Array.isArray(skipped) && skipped.every((item) => item === 'days' || item === 'courts' || item === 'divisions');
}
