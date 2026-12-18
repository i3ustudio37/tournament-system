'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { usePhoneOverlay } from './PhoneChrome';
import { PausedVeil } from './PausedVeil';
import { useSheetMotion } from '@/lib/ui/sheet-motion';
import styles from './phone.module.css';

/**
 * 底部面板（同 App `BottomSheet`）：標題、右上「完成」、拉桿，從下方滑出。
 * 點背景、「完成」、Esc 都是關掉。用原生 `<dialog>`：開啟時焦點進面板、背景不能點；
 * 關閉後焦點要回到哪裡由呼叫端決定（它知道是哪個按鈕開的）。
 * 面板只在開著時才掛上，所以沒有「關著的面板」可被讀屏或 Tab 到。
 */
export function BottomSheet({
  title,
  accessory,
  onClose,
  children,
}: {
  title: string;
  /** 標題旁的小徽章（同 App 的 `accessory`），例如「進行中」。 */
  accessory?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  usePhoneOverlay();
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { close, leaving, finish } = useSheetMotion(panel, onClose, true, 120);

  // Layout effect: the content measures itself (the stage row scrolls to the chosen stage) once the dialog is shown.
  useLayoutEffect(() => {
    const element = dialog.current;

    if (element === null) return;
    if (!element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.setAttribute('open', '');
    }
    panel.current?.focus({ preventScroll: true });
  }, []);

  return (
    <dialog
      ref={dialog}
      className={styles.sheet}
      data-sheet-host
      data-leaving={leaving || undefined}
      aria-label={title}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onClick={(event) => {
        // The dialog has no padding of its own, so a click on it is a click on the backdrop.
        if (event.target === event.currentTarget) close();
      }}
    >
      <div ref={panel} data-sheet-panel tabIndex={-1} className={styles.sheetPanel} onAnimationEnd={(event) => { if (event.target === event.currentTarget && leaving) finish(); }}>
        <div className={styles.grab} aria-hidden="true" />
        <div className={styles.sheetHeader}>
          {accessory === undefined || accessory === null
            ? <h2 className={styles.sheetTitle}>{title}</h2>
            : <div className={styles.sheetTitleRow}><h2 className={styles.sheetTitle}>{title}</h2>{accessory}</div>}
          <button type="button" className={styles.done} onClick={close}>
            完成
          </button>
        </div>
        <div className={styles.sheetBody}>{children}</div>
      </div>
      <PausedVeil />
    </dialog>
  );
}
