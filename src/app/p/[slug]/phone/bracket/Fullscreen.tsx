'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useSheetMotion } from '@/lib/ui/sheet-motion';
import { usePhoneOverlay } from '../PhoneChrome';
import { PausedVeil } from '../PausedVeil';
import styles from './bracket.module.css';

/**
 * 全螢幕（同 App 的 pageSheet）：頂部把手、置中標題、右側「關閉」。用原生 `<dialog>`：開啟時焦點進面板、
 * 背景不能點，Esc 或「關閉」都能關。只在開著時才掛上；關閉後焦點回到哪裡由呼叫端決定。
 */
export interface FullArea { width: number; height: number; portrait: boolean }

export function Fullscreen({ title, onClose, children, table = false }: {
  title: string; onClose: () => void; table?: boolean;
  children: ReactNode | ((area: FullArea) => ReactNode);
}) {
  usePhoneOverlay();
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { close, leaving, finish } = useSheetMotion(panel, onClose, true, 120);
  const content = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<FullArea>({ width: 0, height: 0, portrait: true });

  useLayoutEffect(() => {
    const element = dialog.current;

    if (element === null) return;
    const x = window.scrollX, y = window.scrollY;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!element.open) {
      if (typeof element.showModal === 'function') element.showModal();
      else element.setAttribute('open', '');
    }
    panel.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      if (window.scrollX !== x || window.scrollY !== y) window.scrollTo({ left: x, top: y, behavior: 'instant' });
    };
  }, []);

  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight, portrait: window.innerHeight > window.innerWidth };
      setArea((previous) => previous.width === next.width && previous.height === next.height && previous.portrait === next.portrait ? previous : next);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={styles.full}
      aria-label={title}
      data-bracket-fullscreen
      data-full-table={table || undefined}
      data-sheet-host data-leaving={leaving || undefined}
      onCancel={event => { event.preventDefault(); close(); }}
      onClose={onClose}
      onKeyDown={(event) => {
        // 疊在上面的比賽／隊伍面板自己處理 Esc（已 preventDefault），不連帶關掉這一層。
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        close();
      }}
    >
      <div ref={panel} tabIndex={-1} data-sheet-panel className={styles.fullPanel} onAnimationEnd={event => { if (event.target === event.currentTarget && leaving) finish(); }}>
        <div className={styles.grabber} aria-hidden="true"><span /></div>
        <div className={styles.fullHeader}>
          <h2 className={styles.fullTitle}>{title}</h2>
          <button type="button" className={styles.fullClose} onClick={close}>關閉</button>
        </div>
        <div ref={content} className={styles.fullArea} data-full-area>
          {typeof children === 'function' ? children(area) : children}
        </div>
      </div>
      <PausedVeil />
    </dialog>
  );
}
