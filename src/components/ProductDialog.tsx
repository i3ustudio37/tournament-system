'use client';

import { useEffect, useId, useRef, type CSSProperties, type ReactNode, type KeyboardEvent } from 'react';
import { Dialog, Icon } from '@/ds';
import { Callout } from './Callout';
import styles from './ProductDialog.module.css';
import { isolateDialog } from './isolateDialog';
import { BOARD_EDITING, BOARD_INTERACTIVE, boardEnterConfirms, boardShortcutAllowed } from '@/lib/board/keyboard';
import { useSheetMotion } from '@/lib/ui/sheet-motion';

const FOCUSABLE = 'button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]';

export interface ProductDialogProps {
  open: boolean;
  boardKeyboard?: boolean;
  pending?: boolean;
  onClose?: () => void;
  title: ReactNode;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Existing callers supply a numeric width; it caps the fluid dialog. */
  width?: number;
  animateWidth?: boolean;
  maxWidth?: CSSProperties['maxWidth'];
  descriptionId?: string;
  /**
   * A failed submit's message. Pinned above the footer instead of the end of
   * the scrolling body, and focused once the submit settles, so it is seen
   * right where the save button was pressed however long the form is.
   */
  error?: string | null;
  /** `sheet`: below 40rem the dialog rises from the bottom edge, full width. */
  placement?: 'center' | 'sheet';
  /** Opt-in `--surface-inset` token override for organizer dialogs rendered outside OrganizerFlowShell. */
  surfaceInset?: 'well';
  compactControls?: boolean;
}

/** Product-owned keyboard/scroll behavior without changing the copied DS. */
export function ProductDialog({ boardKeyboard = false, open, pending = false, onClose, title, eyebrow, subtitle, children, footer, width, animateWidth = false, maxWidth, descriptionId, error = null, placement = 'center', surfaceInset, compactControls = false }: ProductDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const previousWidth = useRef({ open, width, maxWidth });
  useEffect(() => {
    const previous = previousWidth.current;
    previousWidth.current = { open, width, maxWidth };
    if (!animateWidth || !open || !previous.open || (previous.width === width && previous.maxWidth === maxWidth)) return;
    const animation = panel.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: getComputedStyle(panel.current).getPropertyValue('--ease-standard').trim() || 'ease-in-out' });
    return () => animation?.cancel();
  }, [animateWidth, open, width, maxWidth]);
  const motion = useSheetMotion(panel, pending ? undefined : onClose, placement === 'sheet' && open);
  const close = pending || !onClose ? undefined : placement === 'sheet' ? motion.close : onClose;
  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current?.querySelector<HTMLElement>('[role="dialog"]');
    const restore = dialog ? isolateDialog(dialog) : undefined;
    (dialog?.querySelector<HTMLElement>(boardKeyboard ? '[data-score-keys] button[tabindex="0"]' : FOCUSABLE) ?? dialog?.querySelector<HTMLElement>(FOCUSABLE) ?? dialog)?.focus();
    return () => { restore?.(); trigger?.focus(); };
  }, [open, boardKeyboard]);

  useEffect(() => {
    if (!open) return;
    const dialog = ref.current?.querySelector<HTMLElement>('[role="dialog"]');
    const active = document.activeElement;
    if (!dialog?.contains(active) || active?.matches(':disabled')) {
      (dialog?.querySelector<HTMLElement>(FOCUSABLE) ?? dialog)?.focus();
    }
  }, [open, pending, onClose]);

  // Runs after the pending effect above, which parks focus on the first field
  // while the submit button is disabled; a settled failure takes it from there.
  useEffect(() => {
    if (open && !pending && error) errorRef.current?.focus();
  }, [open, pending, error]);

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (boardKeyboard && !boardShortcutAllowed(event.nativeEvent, (event.target as Element).closest(BOARD_EDITING) !== null)) return;
    const target = event.target as Element;
    if (boardKeyboard && event.key === 'Enter' && boardEnterConfirms({ editing: target.closest(BOARD_EDITING) !== null, interactive: target.closest(BOARD_INTERACTIVE) !== null, scoreButton: target.matches('[data-score-keys] button[aria-pressed]') })) {
      event.preventDefault(); event.stopPropagation();
      const buttons = ref.current?.querySelectorAll<HTMLButtonElement>('[data-board-dialog-footer] button');
      const primary = buttons?.item(buttons.length - 1);
      if (primary && !primary.matches(':disabled')) primary.click();
      return;
    }

    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close?.(); }
    if (event.key !== 'Tab') return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = items[0];
    const last = items.at(-1);
    if (!first) { event.preventDefault(); ref.current?.querySelector<HTMLElement>('[role="dialog"]')?.focus(); return; }
    if (!items.some((item) => item === document.activeElement)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
      return;
    }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  const hostClassName = [
    styles.dialogHost,
    placement === 'sheet' ? styles.sheetHost : '',
    surfaceInset === 'well' ? styles.wellInset : '',
    compactControls ? styles.compactControls : '',
  ].filter(Boolean).join(' ');

  return <div ref={ref} data-sheet-host data-leaving={motion.leaving || undefined} className={hostClassName} onKeyDown={keyboard}>
    <Dialog
      open={open}
      onClose={close}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={pending || undefined}
      tabIndex={-1}
      className={(placement === 'sheet' ? `${styles.dialog} ${styles.sheet}` : styles.dialog) + (animateWidth ? ` ${styles.animateWidth}` : '')}
      style={{ width: '100%', maxWidth: maxWidth ?? width ?? 'calc(var(--space-32) * 4 + var(--space-12))' }}
    >
      <div ref={panel} className={styles.dialogContent}>
        <div className={styles.dialogHeader}>
          <div className={styles.dialogHeading}>
            {eyebrow && <span className={styles.eyebrow}>{eyebrow}</span>}
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
          </div>
          <button type="button" className={styles.close} aria-label="關閉" disabled={!close} onClick={close}><Icon name="x" className={styles.closeIcon} /></button>
        </div>
        <div className={styles.dialogBody}>{children}</div>
        {error && <div ref={errorRef} className={styles.dialogError} tabIndex={-1} data-dialog-error="">
          <Callout tone="danger" title="操作未完成" body={error} />
        </div>}
        {footer && <div data-board-dialog-footer={boardKeyboard || undefined} className={styles.dialogFooter}>{footer}</div>}
      </div>
    </Dialog>
  </div>;
}
