'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useSheetMotion } from '@/lib/ui/sheet-motion';
import { usePhoneOverlay } from '../PhoneChrome';
import { PausedVeil } from '../PausedVeil';
import phoneStyles from '../phone.module.css';
import styles from './standings.module.css';

/**
 * 全螢幕面板（同 App 排名卡的展開 `Modal`）：標題、右上「完成」。
 * 用原生 `<dialog>`：開啟時焦點進面板、背景不能點，Esc 或「完成」關閉。
 * 只在開著時才掛上；焦點回到哪裡由呼叫端決定。
 */
export function RankFullscreen({ title, status, onClose, children }: { title: string; status?: string; onClose: () => void; children: ReactNode }) {
  usePhoneOverlay();
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { close, leaving, finish } = useSheetMotion(panel, onClose, true, 120);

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
      className={styles.full}
      aria-label={title}
      data-rank-fullscreen
      data-sheet-host data-leaving={leaving || undefined}
      onCancel={event => { event.preventDefault(); close(); }}
      onClose={onClose}
      onKeyDown={(event) => {
        // 疊在上面的小組面板自己處理 Esc（已 preventDefault），不連帶關掉這一層。
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        close();
      }}
    >
      <div ref={panel} tabIndex={-1} data-sheet-panel className={styles.fullPanel} onAnimationEnd={event => { if (event.target === event.currentTarget && leaving) finish(); }}>
        <div className={styles.fullHeader} data-fullscreen-header>
          <div className={styles.mobileTitle}><h2 className={styles.title}>{title}</h2>{status && <span className={styles.rankStatus} data-rank-status>{status}</span>}</div>
          <button type="button" className={phoneStyles.done} onClick={close}>完成</button>
        </div>
        {children}
      </div>
      <PausedVeil />
    </dialog>
  );
}
