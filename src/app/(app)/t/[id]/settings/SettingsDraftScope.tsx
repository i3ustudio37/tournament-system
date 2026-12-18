'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

export const SettingsDrafts = createContext<Map<string, unknown> | null>(null);

/** Mounted in the organizer layout so browser history can restore settings drafts. */
export function SettingsDraftScope({ children }: { children: ReactNode }) {
  const parent = useContext(SettingsDrafts);
  const [drafts] = useState(() => new Map<string, unknown>());
  return <SettingsDrafts.Provider value={parent ?? drafts}>{children}</SettingsDrafts.Provider>;
}
