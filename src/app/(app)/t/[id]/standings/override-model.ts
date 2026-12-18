/**
 * 主辦方調整 (#168 S1): pure helpers shared by the Server Actions, the
 * standings page and the tests. No I/O, so it can be imported from anywhere
 * (a `'use server'` file may only export async functions).
 */

import type { AdvancementOverride } from '@/lib/stages/advance';
import type { MatchRecord } from '@/lib/stages/types';

/** One sentence for every place that refuses an adjustment because play began. */
export const OVERRIDE_STARTED_ERROR = '無法再調整晉級名單，因為接收階段已有比賽開打。';

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The same order `applyAdvancementOverrides` applies records in. */
export function overridesOldestFirst(records: readonly AdvancementOverride[]): AdvancementOverride[] {
  return [...records].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    const byTime = Number.isNaN(leftTime) || Number.isNaN(rightTime) ? 0 : leftTime - rightTime;
    return byTime || compareText(left.createdAt, right.createdAt) || compareText(left.teamId, right.teamId);
  });
}

/**
 * The receiving stage has a match that is no longer pending or already has a
 * score: the same condition the database refuses on (`blocked_dependency`).
 */
export function receivingStageStarted(
  matches: ReadonlyArray<Pick<MatchRecord, 'stageId' | 'status' | 'scoreA' | 'scoreB'>>,
  targetStageId: string,
): boolean {
  return matches.some((match) => match.stageId === targetStageId &&
    (match.status !== 'pending' || match.scoreA !== null || match.scoreB !== null));
}

/**
 * Undo the records on a list that was written with them applied: every
 * replacement goes back to the team it replaced, newest record first (so a
 * chain A→B, B→C leaves A).
 *
 * `seatTeamIds` are the teams the results alone put on, or in contention for,
 * the list. A record only counts when its removed team was one of them — or a
 * replacement of an earlier counting record — because that is when
 * `applyAdvancementOverrides` swapped anything. A record of a team that fell
 * out of contention by itself changed nothing, so its replacement (which may be
 * on the list for another reason) stays.
 */
export function reverseOverrides(
  teamIds: readonly string[],
  records: readonly AdvancementOverride[],
  seatTeamIds: Iterable<string>,
): string[] {
  const oldestFirst = overridesOldestFirst(records);
  const seatable = new Set(seatTeamIds);
  const counts = oldestFirst.map((record) => {
    const counted = seatable.has(record.teamId);
    if (counted) seatable.add(record.replacementTeamId);
    return counted;
  });
  const result = [...teamIds];
  for (let index = oldestFirst.length - 1; index >= 0; index -= 1) {
    if (!counts[index]) continue;
    const record = oldestFirst[index]!;
    const position = result.indexOf(record.replacementTeamId);
    if (position !== -1) result[position] = record.teamId;
  }
  return result;
}
