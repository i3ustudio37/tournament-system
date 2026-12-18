/**
 * Pure numbers behind the 發布 page (#12): which matches count, how many each
 * division has, how far the event has got, and the QR poster's text.
 *
 * Nothing here reads or writes; the page computes it on the server from the
 * owner's snapshot and hands plain values to the client.
 */

import { eventDayRanges } from '@participant/model/event-day-title';

import { shortDateWithWeekday } from '@/lib/divisions/board';
import { classifyMatch } from '@/lib/stages/results';
import type { MatchRecord } from '@/lib/stages/types';

type MatchShape = Pick<MatchRecord, 'matchKey' | 'teamAId' | 'teamBId' | 'courtNo' | 'scheduledAt'>;

/**
 * The matches a spectator can follow: the rows the generator placed on a court
 * or at a time, plus any row whose two teams are already known. A walkover row
 * — a free pass with one team, or a later free pass still waiting for its
 * team — has neither and nobody plays it. Matches the 產生賽程 page's counts.
 */
export function playableMatches<T extends MatchShape>(matches: readonly T[]): T[] {
  return matches.filter((match) => {
    const kind = classifyMatch(match).kind;
    if (kind === 'bye') return false;
    return kind === 'playable' || match.courtNo !== null || match.scheduledAt !== null;
  });
}

export interface DivisionMatchCount {
  id: string;
  name: string;
  /** The matches people play and follow. */
  matchCount: number;
  byeCount?: number;
  /** How many stages the division has. */
  stageCount: number;
  /** How many of them have any `matches` row at all (byes and swiss reservations count). */
  stagesWithMatches: number;
}

/**
 * Match rows and stage coverage per division, in the order the divisions
 * are given. A stage is covered when it has any `matches` row — the same
 * definition the 產生賽程 page uses for 「已產生」 (plan §5).
 */
export function countMatchesByDivision(
  divisions: readonly { id: string; name: string }[],
  stages: readonly { id: string; divisionId: string }[],
  matches: readonly (MatchShape & { stageId: string })[],
): DivisionMatchCount[] {
  const divisionOfStage = new Map(stages.map((stage) => [stage.id, stage.divisionId]));
  const counts = new Map<string, number>();
  for (const match of playableMatches(matches)) {
    const divisionId = divisionOfStage.get(match.stageId);
    if (divisionId !== undefined) counts.set(divisionId, (counts.get(divisionId) ?? 0) + 1);
  }
  const byes = new Map<string, number>();
  for (const match of matches) {
    if (classifyMatch(match).kind !== 'bye') continue;
    const divisionId = divisionOfStage.get(match.stageId);
    if (divisionId !== undefined) byes.set(divisionId, (byes.get(divisionId) ?? 0) + 1);
  }
  const covered = new Set(matches.map((match) => match.stageId));
  return divisions.map((division) => {
    const mine = stages.filter((stage) => stage.divisionId === division.id);
    return {
      id: division.id,
      name: division.name,
      matchCount: counts.get(division.id) ?? 0,
      byeCount: byes.get(division.id) ?? 0,
      stageCount: mine.length,
      stagesWithMatches: mine.filter((stage) => covered.has(stage.id)).length,
    };
  });
}

/**
 * 「每個組別都有賽程」: passes when there is a division and every stage of every
 * one has matches. A division with only some of its stages generated (the
 * structure page changed stage 2, say) does not pass.
 */
export function describeDivisionMatches(counts: readonly DivisionMatchCount[]): { ready: boolean; detail: string } {
  if (counts.length === 0) return { ready: false, detail: '還沒有任何組別。' };
  const listing = counts.map(({ name, matchCount, byeCount = 0 }) =>
    `${name} ${byeCount > 0 ? '需出賽 ' : ''}${matchCount} 場`).join('、');
  const missing = counts.filter((entry) => entry.matchCount === 0);
  const partial = counts.filter((entry) => entry.matchCount > 0 && entry.stagesWithMatches < entry.stageCount);
  if (missing.length === 0 && partial.length === 0) return { ready: true, detail: listing };
  const parts = [
    ...(missing.length > 0 ? [`${missing.map((entry) => entry.name).join('、')}還沒有賽程`] : []),
    ...(partial.length > 0
      ? [`${partial.map((entry) => entry.name).join('、')}只有部分階段有賽程，需要重新產生`]
      : []),
  ];
  return { ready: false, detail: `${parts.join('；')}（${listing}）。` };
}

export interface ProgressStats {
  total: number;
  done: number;
  playing: number;
  /** Whole percentages of `total`; together they never exceed 100. */
  donePercent: number;
  playingPercent: number;
}

/** How far the event has got, over the playable matches only. */
export function summarizeProgress(matches: readonly (MatchShape & Pick<MatchRecord, 'status'>)[]): ProgressStats {
  const playable = playableMatches(matches);
  const total = playable.length;
  const done = playable.filter((match) => match.status === 'done').length;
  const playing = playable.filter((match) => match.status === 'playing').length;
  const donePercent = total === 0 ? 0 : Math.round((done / total) * 100);
  const playingPercent = total === 0 ? 0 : Math.min(100 - donePercent, Math.round((playing / total) * 100));
  return { total, done, playing, donePercent, playingPercent };
}

export function formatPublicationEventDates(dates: readonly string[]): string {
  return eventDayRanges(dates).map(({ first, last }) => {
    const firstLabel = shortDateWithWeekday(first);
    return first === last ? firstLabel : `${firstLabel} – ${shortDateWithWeekday(last)}`;
  }).join('、');
}

export function posterSubtitle(dates: readonly string[], venue: string | null): string {
  return [formatPublicationEventDates(dates), venue?.trim()].filter(Boolean).join(' · ');
}

/** The address as someone would type it: no scheme, no trailing slash. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}
