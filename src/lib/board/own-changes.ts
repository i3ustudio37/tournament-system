/** Keep each request independently, including overlapping writes to the same match. */
export interface OwnChange { id: number; matchIds: readonly string[]; suppressAll: boolean; completedAt: number | null }
export type OwnChanges = readonly OwnChange[];
export type OwnChangesAction =
  | { type: 'register'; id: number; matchIds?: readonly string[]; suppressAll?: boolean }
  | { type: 'complete'; id: number; now: number }
  | { type: 'data'; now: number };
export const OWN_CHANGE_MS = 30_000;
export function ownChangesReducer(state: OwnChanges, action: OwnChangesAction): OwnChanges {
  switch (action.type) {
    case 'register': return [...state, { id: action.id, matchIds: action.matchIds ?? [], suppressAll: action.suppressAll ?? false, completedAt: null }];
    case 'complete': return state.map((entry) => entry.id === action.id ? { ...entry, completedAt: action.now } : entry);
    case 'data': return state.filter((entry) => entry.completedAt === null || action.now - entry.completedAt < OWN_CHANGE_MS);
  }
}
export function ownChangesScope(state: OwnChanges) {
  return { matchIds: new Set(state.flatMap((entry) => entry.matchIds)), suppressAll: state.some((entry) => entry.suppressAll) };
}
