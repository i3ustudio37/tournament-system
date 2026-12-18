import type { BoardData } from './model';
export interface OwnChangeScope { matchIds: ReadonlySet<string>; suppressAll: boolean }
/** Compare server snapshots, never the optimistic saved-score display. */
export function changedMatchIds(prev: BoardData | null, next: BoardData, own: OwnChangeScope): Set<string> {
  if (!prev || own.suppressAll) return new Set();
  const before = new Map(prev.matches.map((match) => [match.id, match]));
  const changed = next.matches.filter((match) => {
    const old = before.get(match.id);
    return old && (old.scoreA !== match.scoreA || old.scoreB !== match.scoreB || JSON.stringify(old.endScores) !== JSON.stringify(match.endScores) || old.status !== match.status || old.boardStatus !== match.boardStatus || old.court !== match.court);
  });
  if (changed.length > 6) return new Set();
  return new Set(changed.filter((match) => !own.matchIds.has(match.id)).map((match) => match.id));
}
