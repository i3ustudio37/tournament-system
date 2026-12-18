import type { Division } from './types';

export const PLACEHOLDER_DIVISION_NAME = '未命名組別';
const PLACEHOLDER_NAME_PATTERN = /^未命名組別(?: [1-9]\d*)?$/;

/**
 * True when a division still carries the system placeholder name
 * (「未命名組別」 or 「未命名組別 N」 with positive integer N).
 */
export function isPlaceholderDivisionName(name: string): boolean {
  return PLACEHOLDER_NAME_PATTERN.test(name.trim());
}

/**
 * First unused placeholder name: 「未命名組別」, then 「未命名組別 2」, 「未命名組別 3」, ...
 */
export function nextPlaceholderDivisionName(existingNames: Iterable<string>): string {
  const taken = new Set(Array.from(existingNames, (name) => name.trim()));
  if (!taken.has(PLACEHOLDER_DIVISION_NAME)) {
    return PLACEHOLDER_DIVISION_NAME;
  }
  let index = 2;
  while (taken.has(`${PLACEHOLDER_DIVISION_NAME} ${index}`)) {
    index += 1;
  }
  return `${PLACEHOLDER_DIVISION_NAME} ${index}`;
}

/**
 * DIV3 completion check:
 * - non-empty and not a placeholder name
 * - at least one valid event day
 * - at least one valid court
 */
export function isDivisionSetupComplete(
  division: Pick<Division, 'name' | 'courtNos' | 'dayIndexes'>,
  courts?: readonly { courtNo: number }[],
  days?: readonly unknown[],
): boolean {
  return divisionIncompleteReason(division, courts, days) === null;
}

/**
 * Primary missing-setup reason for the division rail and header badge when DIV3 is incomplete,
 * or `null` when complete.
 */
export function divisionIncompleteReason(
  division: Pick<Division, 'name' | 'courtNos' | 'dayIndexes'>,
  courts?: readonly { courtNo: number }[],
  days?: readonly unknown[],
): string | null {
  const trimmed = division.name.trim();
  if (trimmed.length === 0 || isPlaceholderDivisionName(trimmed)) {
    return '尚未命名';
  }
  const hasDay = days === undefined
    ? division.dayIndexes.length > 0
    : division.dayIndexes.some((index) => days[index] !== undefined);
  const hasCourt = courts === undefined
    ? division.courtNos.length > 0
    : division.courtNos.some((no) => courts.some((court) => court.courtNo === no));

  if (!hasDay && !hasCourt) return '尚未選比賽日與場地';
  if (!hasDay) return '尚未選比賽日';
  if (!hasCourt) return '尚未選場地';
  return null;
}
