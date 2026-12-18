'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { OrganizerFlowSnapshot, OrganizerFlowStep } from '@/lib/organizer-flow';

export interface OrganizerFlowContextValue {
  snapshot: OrganizerFlowSnapshot;
  steps: readonly OrganizerFlowStep[];
}

const OrganizerFlowContext = createContext<OrganizerFlowContextValue | null>(null);

export function OrganizerFlowProvider({
  value,
  children,
}: {
  value: OrganizerFlowContextValue;
  children: ReactNode;
}) {
  return (
    <OrganizerFlowContext.Provider value={value}>
      {children}
    </OrganizerFlowContext.Provider>
  );
}

export function useOrganizerFlowContext(): OrganizerFlowContextValue | null {
  return useContext(OrganizerFlowContext);
}
