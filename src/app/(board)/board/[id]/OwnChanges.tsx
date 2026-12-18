'use client';

import { createContext, useContext } from 'react';

/** Register before dispatch; call the returned completion function in finally. */
export type RegisterOwnChange = (matchIds?: readonly string[], suppressAll?: boolean) => () => void;
export const OwnChangesContext = createContext<RegisterOwnChange>(() => () => {});
export function useOwnChange() { return useContext(OwnChangesContext); }
