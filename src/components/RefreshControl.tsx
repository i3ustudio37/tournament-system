'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { installPullRefresh, PULL_THRESHOLD } from '@/lib/ui/pull-refresh';
import { Icon } from '@/ds';
import styles from './RefreshControl.module.css';

/**
 * 重新整理按鈕＋下拉重新整理（#123）。
 *
 * 加到主畫面以全螢幕（standalone）開啟時，iOS 沒有瀏覽器自己的下拉重整，所以頁面自己做：
 * 只在捲到最上面時往下拉才算，放開時超過門檻就呼叫 `onRefresh`。一般瀏覽器裡瀏覽器
 * 自己的下拉重整仍在（`overscroll-behavior` 不改），兩者都會重新讀取，結果相同。
 * 按鈕在任何模式都可用（鍵盤、滑鼠、不能下拉的裝置）。
 */
export function RefreshControl({
  onRefresh,
  label = '重新整理',
  className,
  pullScope,
}: {
  onRefresh: () => Promise<void> | void;
  label?: string;
  className?: string;
  /** false: button only; selector: pulls must start in this region. */
  pullScope?: string | false;
}) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const [indicatorHost, setIndicatorHost] = useState<HTMLElement | null>(null);
  const busyRef = useRef(false);
  const refreshRef = useRef(onRefresh);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  const run = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await refreshRef.current();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });

  useEffect(() => installPullRefresh(pullScope, setPull, () => { void runRef.current(); }), [pullScope]);
  useEffect(() => {
    const locate = () => setIndicatorHost(document.querySelector<HTMLElement>('.public-board [data-schedule-controls] [data-phone-control-row], .public-board [data-bracket-controls] [data-phone-control-row]'));
    locate();
    const observer = new MutationObserver(locate);
    const board = document.querySelector('.public-board');
    if (board) observer.observe(board, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  const ready = pull >= PULL_THRESHOLD;

  const indicator = (pull > 0 || busy) && (
      <div
        className={styles.indicator}
        data-control-row={indicatorHost !== null || undefined}
        style={{ transform: `translate(-50%, ${indicatorHost ? 0 : busy ? PULL_THRESHOLD / 2 : pull / 2}px)` }}
        role="status"
        aria-live="polite"
        data-pull-indicator
      >
        <Icon name="rotate-cw" size={18} className={busy ? styles.spinning : undefined}
          style={busy ? undefined : { transform: `rotate(${Math.round((pull / PULL_THRESHOLD) * 270)}deg)` }} />
        <span>{busy ? '更新中…' : ready ? '放開以重新整理' : '下拉重新整理'}</span>
      </div>
    );
  return <>
    {indicatorHost && indicator ? createPortal(indicator, indicatorHost) : indicator}
    <button
      type="button"
      className={`${styles.button} ${className ?? ''}`}
      onClick={() => void run()}
      disabled={busy}
      aria-label={label}
      title={label}
      data-refresh-button
    >
      <Icon name="rotate-cw" size={20} className={busy ? styles.spinning : undefined} />
    </button>
  </>;
}
