'use client';

import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react';
import { Icon } from '@/ds';
import { usePhoneOverlay } from './PhoneChrome';
import { startsAtEdge, shouldSwipeBack } from './layers';
import styles from './phone.module.css';

interface Drag {
  x0: number;
  y0: number;
  t0: number;
  active: boolean;
}

/**
 * 蓋在賽事頁上的一層（設定頁、全部公告），同 App `SettingsScreen` 的版面：
 * 從右滑入、左上返回鈕、置中標題。返回有三條路，都走瀏覽器上一頁：
 * 返回鈕、瀏覽器／系統的上一頁，以及左緣右滑（跟手，過 1/3 寬或夠快就返回）。
 * 關閉時先滑出再卸載；左緣右滑已經滑出去了，直接卸載。
 */
export function PhoneLayer({
  open,
  title,
  onBack,
  inert = false,
  children,
}: {
  open: boolean;
  title: string;
  onBack: () => void;
  /** A layer above this one is on top: this one stays visible but untouchable. */
  inert?: boolean;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const [swiped, setSwiped] = useState(false);
  const element = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  if (open && (!shown || leaving)) {
    setShown(true);
    setLeaving(false);
    setSwiped(false);
  } else if (!open && shown && !leaving) {
    if (swiped) {
      setShown(false);
      setSwiped(false);
    } else {
      setLeaving(true);
    }
  }

  useEffect(() => {
    if (open) element.current?.querySelector<HTMLElement>('[data-layer-back]')?.focus({ preventScroll: true });
  }, [open]);

  usePhoneOverlay(shown);

  if (!shown) return null;

  const onTouchStart = (event: TouchEvent) => {
    if (window.matchMedia?.('(width >= 40rem)').matches) return;
    const touch = event.touches[0];

    drag.current = touch !== undefined && startsAtEdge(touch.clientX)
      ? { x0: touch.clientX, y0: touch.clientY, t0: event.timeStamp, active: false }
      : null;
  };

  const onTouchMove = (event: TouchEvent) => {
    const state = drag.current;
    const touch = event.touches[0];
    const layer = element.current;

    if (state === null || touch === undefined || layer === null) return;

    const dx = touch.clientX - state.x0;

    if (!state.active) {
      if (dx > 10 && dx > Math.abs(touch.clientY - state.y0)) state.active = true;
      else return;
    }

    layer.style.animation = 'none';
    layer.style.transition = 'none';
    layer.style.transform = `translateX(${Math.max(0, dx)}px)`;
  };

  const settle = (back: boolean) => {
    const layer = element.current;

    if (layer === null) return;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    layer.style.transition = reduced ? 'none' : 'transform 180ms ease-out';
    layer.style.transform = back ? 'translateX(100%)' : '';

    const done = () => {
      layer.removeEventListener('transitionend', done);
      layer.style.transition = '';

      if (back) {
        setSwiped(true);
        onBack();
      } else {
        layer.style.animation = '';
        layer.style.transform = '';
      }
    };

    if (reduced) done();
    else layer.addEventListener('transitionend', done);
  };

  const onTouchEnd = (event: TouchEvent) => {
    const state = drag.current;
    const touch = event.changedTouches[0];

    drag.current = null;

    if (state === null || !state.active || touch === undefined) return;

    const dx = touch.clientX - state.x0;
    const velocity = dx / Math.max(1, event.timeStamp - state.t0);

    settle(shouldSwipeBack(dx, velocity, window.innerWidth));
  };

  return (
    <div
      ref={element}
      className={styles.layer}
      data-phone-layer={title}
      data-leaving={leaving || undefined}
      role="dialog"
      aria-label={title}
      inert={inert || leaving}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && leaving) {
          setShown(false);
          setLeaving(false);
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && window.matchMedia?.('(width >= 40rem)').matches) onBack();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && window.matchMedia?.('(width >= 40rem)').matches) {
          event.preventDefault();
          onBack();
        }
      }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={() => {
        const wasActive = drag.current?.active === true;

        drag.current = null;
        if (wasActive) settle(false);
      }}
    >
      <div className={styles.layerPanel}>
        <div className={styles.layerHeader}>
          <button type="button" className={styles.back} onClick={onBack} data-layer-back>
            <Icon name="5071-back" size={18} />返回
          </button>
          <h2 className={styles.layerTitle}>{title}</h2>
        </div>
        <div className={styles.layerBody}>{children}</div>
      </div>
    </div>
  );
}
