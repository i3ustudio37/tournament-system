'use client';

import { useState, type ReactNode } from 'react';
import styles from './phone.module.css';

/** Kept outside the changing tab body, at the same position across ?view= navigation. */
export function PhoneTabTransition({ view, pending, children }: { view: string; pending?: boolean; children: ReactNode }) {
  const [shown, setShown] = useState({ view, generation: 0 });
  let current = shown;
  if (shown.view !== view) {
    current = { view, generation: shown.generation + 1 };
    setShown(current);
  }
  return <div key={current.generation} data-phone-tab-content data-entering={current.generation > 0 || undefined} inert={pending || undefined} className={current.generation > 0 ? styles.tabEnter : undefined}>{children}</div>;
}
