'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { newRowIds } from '@/lib/board/new-row-ids';

const AddedTeams = createContext<ReadonlySet<string>>(new Set());
export function TeamRosterFeedback({ ids, children }: { ids: string[]; children: ReactNode }) {
  const [seen, setSeen] = useState(ids);
  const [added, setAdded] = useState(new Set<string>());
  if (seen !== ids) {
    setAdded(newRowIds(seen.map((id) => ({ id })), ids.map((id) => ({ id }))));
    setSeen(ids);
  }
  return <AddedTeams.Provider value={added}>{children}</AddedTeams.Provider>;
}
export function useAddedTeam(id: string) { return useContext(AddedTeams).has(id); }
