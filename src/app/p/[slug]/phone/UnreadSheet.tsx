'use client';

import { useEffect, useRef } from 'react';
import { usePhoneOverlay } from './PhoneChrome';
import { PausedVeil } from './PausedVeil';
import type { AnnouncementItem } from '@participant/push/announcements';
import { AnnouncementList } from './AnnouncementList';
import styles from './phone.module.css';

/**
 * 未讀公告列表（同 App `BottomSheet`）：從下方滑出，只列未讀的、新的在上；
 * 點背景、「完成」、Esc 都是關掉。用原生 `<dialog>`，焦點留在面板內、背景不能點。
 */
export function UnreadSheet({
  code,
  items,
  onClose,
}: {
  code: string;
  items: readonly AnnouncementItem[];
  onClose: () => void;
}) {
  usePhoneOverlay();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;

    if (element === null || element.open) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
  }, []);

  return (
    <dialog
      ref={dialog}
      className={styles.sheet}
      aria-label="未讀公告"
      onClose={onClose}
      onClick={(event) => {
        // The dialog has no padding of its own, so a click on it is a click on the backdrop.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.sheetPanel}>
        <div className={styles.grab} aria-hidden="true" />
        <div className={styles.sheetHeader}>
          <h2 className={styles.sheetTitle}>未讀公告</h2>
          <button type="button" className={styles.done} onClick={onClose}>
            完成
          </button>
        </div>
        <div className={styles.sheetBody}>
          <AnnouncementList code={code} items={items} />
        </div>
      </div>
      <PausedVeil />
    </dialog>
  );
}
