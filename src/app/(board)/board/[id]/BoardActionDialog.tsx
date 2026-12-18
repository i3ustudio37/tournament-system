'use client';

import { useEffect, useRef, type ComponentProps } from 'react';
import styles from './BoardActionDialog.module.css';
import { Dialog } from '@/ds';
import { isolateDialog } from '@/components/isolateDialog';
import { BOARD_EDITING, BOARD_ESCAPE_EDITING, BOARD_INTERACTIVE, boardEnterConfirms, boardShortcutAllowed } from '@/lib/board/keyboard';

/** Keyboard behavior for the board's existing DS confirmation windows. */
export function BoardActionDialog({ pending = false, closeDisabled, onClose, ...props }: ComponentProps<typeof Dialog> & { pending?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!props.open || !ref.current) return;
    const dialog = ref.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const restore = isolateDialog(dialog);
    dialog.focus();
    return () => { restore(); previous?.focus(); };
  }, [props.open]);
  return <div ref={ref} className={styles.host} tabIndex={-1} onKeyDown={(event) => {
    if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]')];
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (index < 0 || (!event.shiftKey && index === items.length - 1) || (event.shiftKey && index === 0)) {
        event.preventDefault(); (event.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    }
    // Choice controls must not implicitly submit forms on Enter.
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && (event.target as Element).matches('input[type="checkbox"],input[type="radio"]')) {
      event.preventDefault(); return;
    }
    if (!boardShortcutAllowed(event.nativeEvent, (event.target as Element).closest(event.key === 'Escape' ? BOARD_ESCAPE_EDITING : BOARD_EDITING) !== null)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!pending) onClose?.(); }
    const target = event.target as Element;
    if (event.key === 'Enter' && boardEnterConfirms({ editing: target.closest(BOARD_EDITING) !== null, interactive: target.closest(BOARD_INTERACTIVE) !== null, scoreButton: target.matches('[data-score-keys] button[aria-pressed]') })) {
      event.preventDefault(); event.stopPropagation();
      const button = ref.current?.querySelectorAll<HTMLButtonElement>('button').item((ref.current?.querySelectorAll('button').length ?? 0) - 1);
      if (button && !button.matches(':disabled')) button.click();
    }
  }}><Dialog {...props} closeDisabled={closeDisabled ?? pending} aria-busy={pending || undefined} onClose={pending ? undefined : onClose} /></div>;
}
