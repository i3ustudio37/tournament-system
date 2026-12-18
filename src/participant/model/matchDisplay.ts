import { matchCourtLabel } from './court-label';
import type { MatchRow } from './view';
import { matchTitleText } from './match-title';

export interface MatchDisplayOptions {
  showScore?: boolean; scoreAtEnd?: boolean; showResult?: boolean; showDone?: boolean;
}
/** The compact row uses this both for rendering and snapshot comparisons. */
export function matchDisplay(row: MatchRow, context: string, options: MatchDisplayOptions = {}) {
  const score = options.showScore && (!options.scoreAtEnd || row.badge === 'done') ? row.score : null;
  return {
    meta: [row.matchNo ?? '場次待定', context].filter(Boolean).join(' · '),
    court: matchCourtLabel(row.courtNo, row.courtName, row.court),
    a: row.a.name, b: row.b.name, score,
    draw: !!score && row.outcome === 'draw',
    decided: !!(options.showResult && row.badge === 'done' && (row.a.winner || row.b.winner)),
    winnerA: !!(options.showResult && row.badge === 'done' && row.a.winner),
    winnerB: !!(options.showResult && row.badge === 'done' && row.b.winner),
    playing: row.badge === 'playing', done: !!options.showDone && row.badge === 'done',
  };
}
export function matchCardMeta(row: MatchRow): string {
  return [row.matchNo, matchTitleText(row.context, row.title?.group ?? null, row.title?.round ?? null)].filter(Boolean).join(' · ');
}

export function cardDisplay(row: MatchRow) {
  const sides = row.badge !== 'reserved';
  return { time: row.time, court: matchCourtLabel(row.courtNo, row.courtName, row.court), meta: matchCardMeta(row),
    sides, a: sides ? row.a : null, b: sides ? row.b : null, score: sides ? row.score : null,
    badge: row.badge, badgeLabel: row.badgeLabel, conditional: row.conditional };
}
export interface DisplayedMatch { id: string; value: object }
/** Existing rows only; a large refresh is deliberately quiet. */
export function changedDisplayedMatchIds(previous: readonly DisplayedMatch[] | null, next: readonly DisplayedMatch[]): Set<string> {
  if (!previous) return new Set();
  const before = new Map(previous.map(row => [row.id, JSON.stringify(row.value)]));
  const changed = next.filter(row => before.has(row.id) && before.get(row.id) !== JSON.stringify(row.value)).map(row => row.id);
  return new Set(changed.length > 6 ? [] : changed);
}
