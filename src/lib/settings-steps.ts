/** Pure model and formatting helpers for Step 1 (賽事設定) sub-steps (465–467). */

import { formatClockMinute } from '@/lib/clock-text';
import { shortDate, shortDateWithWeekday } from '@/lib/divisions/board';
import type { Court, EventDay } from '@/lib/divisions/types';
import type { AwardTier } from '@/lib/rules/awards';
import {
  DEFAULT_SECTION_TITLES,
  isBuiltinKey,
  isCustomKey,
  type RulesDocument,
} from '@/lib/rules/model';
import type { RegistrationInput } from '@/lib/rules/validate';
import { UNIT_CATEGORIES, type TournamentUnits } from '@/lib/tournaments/units';

export type SettingsSubStepKey = 'basic' | 'days' | 'courts' | 'units' | 'registration' | 'rules' | 'intro';

export interface SettingsSubStepMeta {
  key: SettingsSubStepKey;
  label: string;
  required: boolean;
}

export const SETTINGS_SUB_STEPS: readonly SettingsSubStepMeta[] = [
  { key: 'basic', label: '基本資料', required: true },
  { key: 'days', label: '比賽日與休息', required: true },
  { key: 'courts', label: '場地', required: true },
  { key: 'units', label: '賽事單位', required: false },
  { key: 'registration', label: '報名與頒獎', required: false },
  { key: 'rules', label: '競賽規程', required: false },
  { key: 'intro', label: '落地頁', required: false },
];

const SUB_STEP_SET: ReadonlySet<string> = new Set(SETTINGS_SUB_STEPS.map((item) => item.key));

export function isSettingsSubStepKey(value: unknown): value is SettingsSubStepKey {
  return typeof value === 'string' && SUB_STEP_SET.has(value);
}

export function isBasicComplete(name: string): boolean {
  return name.trim().length > 0;
}

export function isDaysComplete(dayCount: number): boolean {
  return dayCount > 0;
}

export function isCourtsComplete(courtCount: number): boolean {
  return courtCount > 0;
}

export function isUnitsComplete(units: TournamentUnits): boolean {
  return UNIT_CATEGORIES.some((category) => (units[category]?.length ?? 0) > 0);
}

export function isRegistrationComplete(
  registration: RegistrationInput | null,
  awardRule: readonly AwardTier[] | null,
): boolean {
  const hasReg = registration !== null && (
    (registration.period
      ? registration.period.opensAt !== null || registration.period.opensImmediately || registration.period.closesAt !== null
      : registration.deadline !== null)
    || registration.url !== null
    || registration.entryFee !== null
    || registration.contacts.length > 0
  );
  const hasAward = awardRule !== null && awardRule.length > 0;
  return hasReg || hasAward;
}

export function isRulesComplete(
  document: RulesDocument | null,
  publishedAt: string | null,
): boolean {
  if (publishedAt !== null) return true;
  if (document === null) return false;
  return document.sections.some(
    (section) =>
      section.body.trim() !== ''
      || isCustomKey(section.key)
      || (isBuiltinKey(section.key)
        && section.title !== undefined
        && section.title !== DEFAULT_SECTION_TITLES[section.key]),
  );
}

export function resolveSettingsSubStep(
  rawSub: string | string[] | undefined | null,
  completion: { basic: boolean; days: boolean; courts: boolean },
): SettingsSubStepKey {
  const value = Array.isArray(rawSub) ? rawSub[0] : rawSub;
  if (isSettingsSubStepKey(value)) return value;
  if (!completion.basic) return 'basic';
  if (!completion.days) return 'days';
  if (!completion.courts) return 'courts';
  return 'basic';
}

export function settingsSubStepHref(tournamentId: string, sub: SettingsSubStepKey): string {
  return `/t/${tournamentId}?step=resources&sub=${sub}`;
}

export interface SettingsNextTargets {
  primary: { href: string; label: string };
  secondary?: { href: string; label: string };
}

export function nextTargetForSettingsSubStep(
  tournamentId: string,
  sub: SettingsSubStepKey,
): SettingsNextTargets {
  const divisionsHref = `/t/${tournamentId}?step=divisions`;
  switch (sub) {
    case 'basic':
      return { primary: { href: settingsSubStepHref(tournamentId, 'days'), label: '比賽日與休息' } };
    case 'days':
      return { primary: { href: settingsSubStepHref(tournamentId, 'courts'), label: '場地' } };
    case 'courts':
      return {
        primary: { href: divisionsHref, label: '組別' },
        secondary: { href: settingsSubStepHref(tournamentId, 'units'), label: '賽事單位' },
      };
    case 'units':
      return {
        primary: { href: settingsSubStepHref(tournamentId, 'registration'), label: '報名與頒獎' },
        secondary: { href: divisionsHref, label: '組別' },
      };
    case 'registration':
      return {
        primary: { href: settingsSubStepHref(tournamentId, 'rules'), label: '競賽規程' },
        secondary: { href: divisionsHref, label: '組別' },
      };
    case 'rules':
      return { primary: { href: settingsSubStepHref(tournamentId, 'intro'), label: '落地頁' } };
    case 'intro':
      return { primary: { href: divisionsHref, label: '組別' } };
  }
}

/** `2026-12-12` -> `2026/12/12（六）` matching board 465. */
export function formatSettingsDayDate(date: string): string {
  const withWeek = shortDateWithWeekday(date);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return withWeek;
  const weekdayPart = withWeek.slice(withWeek.indexOf('（'));
  return `${match[1]}/${match[2]}/${match[3]}${weekdayPart.startsWith('（') ? weekdayPart : ''}`;
}

export function formatDaysRailSummary(days: readonly EventDay[]): string {
  if (days.length === 0) return '尚無比賽日';
  const datesText = days.map((day) => shortDate(day.date)).join('、');
  const firstBreak = days.find((day) => day.breaks.length > 0)?.breaks[0];
  if (!firstBreak) return datesText;
  const label = firstBreak.label?.trim() || '休息';
  const start = formatClockMinute(firstBreak.startMinute);
  const end = formatClockMinute(firstBreak.startMinute + firstBreak.durationMinutes);
  return `${datesText} · ${label} ${start}–${end}`;
}

export function formatCourtsRailSummary(courts: readonly Court[]): string {
  if (courts.length === 0) return '尚無場地';
  const sorted = [...courts].sort((a, b) => a.courtNo - b.courtNo);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const consecutive = sorted.every((court, index) => court.courtNo === first.courtNo + index);
  if (sorted.length > 2 && consecutive) {
    return `場地 ${first.courtNo}–${last.courtNo}`;
  }
  return sorted
    .map((court) => court.name?.trim() || `場地 ${court.courtNo}`)
    .join('、');
}

export function formatUnitsRailSummary(units: TournamentUnits): string {
  const total = UNIT_CATEGORIES.reduce((sum, category) => sum + (units[category]?.length ?? 0), 0);
  if (total === 0) return '主辦、協辦等';
  return `已填 ${total} 個單位`;
}

export function formatRegistrationRailSummary(
  registration: RegistrationInput | null,
  awardRule: readonly AwardTier[] | null,
): string {
  if (!isRegistrationComplete(registration, awardRule)) return '報名期限、費用、聯絡人';
  const parts: string[] = [];
  if (registration?.deadline) parts.push(`期限 ${shortDate(registration.deadline)}`);
  else if (registration?.period?.opensImmediately) parts.push('即日起');
  else if (registration?.period?.opensAt) parts.push(`開始 ${shortDate(registration.period.opensAt.slice(0, 10))}`);
  if (registration?.entryFee) parts.push(registration.entryFee);
  if (registration && registration.contacts.length > 0) parts.push(`${registration.contacts.length} 位聯絡人`);
  if (awardRule && awardRule.length > 0) parts.push(`${awardRule.length} 級頒獎`);
  if (registration?.url && parts.length === 0) parts.push('已填報名連結');
  return parts.join(' · ');
}

export function formatRulesRailSummary(
  document: RulesDocument | null,
  publishedAt: string | null,
): string {
  if (publishedAt !== null) return '已公開';
  if (isRulesComplete(document, null)) return '已填內容 · 未公開';
  return '未公開';
}
