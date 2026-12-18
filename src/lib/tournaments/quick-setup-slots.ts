import { END_OF_DAY_MINUTE, formatClockMinute, parseClockText } from '@/lib/clock-text';
import { LIMITS } from '@/lib/stages/config';
import type { QuickSetupDraft } from './quick-setup';

type QuickSetupDay = QuickSetupDraft['days'][number];

export interface QuickSlot {
  kind: 'game' | 'break';
  start: string;
  end: string;
}

export const MAX_QUICK_BREAKS = 16;
export const MAX_QUICK_SLOTS = END_OF_DAY_MINUTE;
export const DEFAULT_DAY_SLOTS: QuickSlot[] = [
  { kind: 'game', start: '08:00', end: '12:00' },
  { kind: 'break', start: '12:00', end: '13:00' },
  { kind: 'game', start: '13:00', end: '17:00' },
];

export const SLOT_ORDER_ERROR = '結束時間必須晚於開始時間';
const SLOT_TIME_ERROR = '無法使用這個時間';
const SLOT_BREAK_ERROR = `休息須為 ${LIMITS.breakMinutes.min}–${LIMITS.breakMinutes.max} 分鐘`;

export function quickSlotIssue({ kind, start, end }: QuickSlot) {
  const from = parseClockText(start);
  const to = parseClockText(end, { allowEndOfDay: true });
  if (from === null) return { field: 'start', message: SLOT_TIME_ERROR } as const;
  if (to === null) return { field: 'end', message: SLOT_TIME_ERROR } as const;
  if (to <= from) return { field: 'end', message: SLOT_ORDER_ERROR } as const;
  if (kind === 'break' && (to - from < LIMITS.breakMinutes.min || to - from > LIMITS.breakMinutes.max)) {
    return { field: 'end', message: SLOT_BREAK_ERROR } as const;
  }
  return null;
}

export function canSetQuickBreak(slots: QuickSlot[], index: number): boolean {
  return index > 0 && index < slots.length - 1
    && (slots[index].kind === 'break' || slots.filter(({ kind }) => kind === 'break').length < MAX_QUICK_BREAKS);
}

export function setQuickSlotKind(slots: QuickSlot[], index: number, kind: QuickSlot['kind']): QuickSlot[] {
  if (!slots[index] || (kind === 'break' && !canSetQuickBreak(slots, index))) return slots;
  return slots.map((slot, i) => i === index ? { ...slot, kind } : slot);
}

export function updateQuickSlotTime(slots: QuickSlot[], index: number, field: 'start' | 'end', value: string): QuickSlot[] {
  return slots.map((slot, i) => {
    if (i === index) return { ...slot, [field]: value };
    if (field === 'end' && i === index + 1) return { ...slot, start: value };
    if (field === 'start' && i === index - 1) return { ...slot, end: value };
    return slot;
  });
}

export function addQuickSlot(slots: QuickSlot[]): QuickSlot[] {
  const previous = slots.at(-1);
  const start = parseClockText(previous?.end);
  if (!previous || start === null || slots.length >= MAX_QUICK_SLOTS) return slots;
  return [...slots, {
    kind: 'game', start: previous.end, end: formatClockMinute(Math.min(start + 60, END_OF_DAY_MINUTE)),
  }];
}

export function quickSlotDeleteIssue(slots: QuickSlot[], index: number): string | null {
  return slots[index]?.kind === 'game' && slots[index - 1]?.kind === 'break' && slots[index + 1]?.kind === 'break'
    ? '請先調整相鄰時段再刪除。'
    : null;
}

export function removeQuickSlot(slots: QuickSlot[], index: number): QuickSlot[] {
  if (!slots[index] || slots.length === 1 || quickSlotDeleteIssue(slots, index)) return slots;
  const remaining = slots.filter((_, i) => i !== index);
  if (index === 0) remaining[0] = { ...remaining[0], kind: 'game' };
  else if (index === remaining.length) remaining[index - 1] = { ...remaining[index - 1], kind: 'game' };
  else if (remaining[index].kind === 'game' || slots[index].kind === 'break') {
    remaining[index] = { ...remaining[index], start: remaining[index - 1].end };
  } else {
    remaining[index - 1] = { ...remaining[index - 1], end: remaining[index].start };
  }
  return remaining;
}

/** A day's play window already represents consecutive game rows as one range. */
export function quickSlotsToDay(date: string, slots: QuickSlot[]): QuickSetupDay | null {
  if (slots[0]?.kind !== 'game' || slots.at(-1)?.kind !== 'game') return null;
  const breaks: QuickSetupDay['breaks'] = [];
  let previousEnd: number | null = null;
  for (const [index, slot] of slots.entries()) {
    const start = parseClockText(slot.start);
    const end = parseClockText(slot.end, { allowEndOfDay: true });
    if (start === null || end === null || quickSlotIssue(slot) || (index > 0 && start !== previousEnd)) return null;
    if (slot.kind === 'break') breaks.push({ startMinute: start, durationMinutes: end - start });
    previousEnd = end;
  }
  if (breaks.length > MAX_QUICK_BREAKS) return null;
  return {
    date, startMinute: parseClockText(slots[0].start)!, endMinute: previousEnd!, breaks,
  };
}
