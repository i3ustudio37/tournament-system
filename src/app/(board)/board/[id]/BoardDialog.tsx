'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { isolateDialog } from '@/components/isolateDialog';
import { BOARD_EDITING, BOARD_INTERACTIVE, boardEnterConfirms, boardShortcutAllowed } from '@/lib/board/keyboard';
import styles from './notices.module.css';

/** Board canvas dialogs share the match panel's dim, unblurred backdrop. */
export function BoardDialog({ children, label, className = '', pending = false, onClose, alert = false, active = true, backdrop = true, classNameHost = '' }: { children: ReactNode; label: string; className?: string; pending?: boolean; onClose: () => void; alert?: boolean; active?: boolean; backdrop?: boolean; classNameHost?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const previousRef = useRef<HTMLElement | null>(null);
  const focusable = 'button:not(:disabled),textarea:not(:disabled),input:not(:disabled),[tabindex="0"]';
  useEffect(() => {
    previousRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);
  useEffect(() => {
    if (!active) return;
    const dialog = ref.current!;
    const restore = isolateDialog(dialog);
    // Preserve a neutral initial focus on initial mount or return from a child alertdialog.
    if (!dialog.contains(document.activeElement)) dialog.focus();
    return () => { restore(); };
  }, [active]);
  useEffect(() => () => { previousRef.current?.focus(); }, []);
  return <div className={`${styles.host} ${classNameHost}`} onClick={(event) => { event.stopPropagation(); if (event.target === event.currentTarget && active && !pending) onClose(); }}>
    {backdrop && <div className={styles.overlay} />}
    <div ref={ref} role={alert ? 'alertdialog' : 'dialog'} aria-label={label} aria-modal="true" aria-busy={pending || undefined} tabIndex={-1} className={`${styles.window} ${className}`} onKeyDown={(event) => {
      if (!active || !boardShortcutAllowed(event.nativeEvent, (event.target as Element).closest(BOARD_EDITING) !== null)) return;
      const target = event.target as Element;
      if (event.key === 'Enter' && boardEnterConfirms({ editing: target.closest(BOARD_EDITING) !== null, interactive: target.closest(BOARD_INTERACTIVE) !== null, scoreButton: target.matches('[data-score-keys] button[aria-pressed]') }) && alert && !pending) {
        event.preventDefault(); event.stopPropagation();
        const button = [...ref.current!.querySelectorAll<HTMLButtonElement>('button')].at(-1);
        if (button && !button.matches(':disabled')) button.click();
      }
      if (event.key === 'Escape') { event.stopPropagation(); if (!pending) onClose(); }
      if (event.key === 'Tab') {
        const items = [...ref.current!.querySelectorAll<HTMLElement>(focusable)];
        const index = items.indexOf(document.activeElement as HTMLElement);
        if (index < 0 || (!event.shiftKey && index === items.length - 1) || (event.shiftKey && index === 0)) { event.preventDefault(); (event.shiftKey ? items.at(-1) : items[0])?.focus(); }
      }
    }}>{children}</div>
  </div>;
}
