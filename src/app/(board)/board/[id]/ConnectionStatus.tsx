'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/ds';
import styles from './board.module.css';

export function ConnectionStatus({ offline, time }: { offline: boolean; time: string }) {
  const [display, setDisplay] = useState({ offline, time });
  const [previous, setPrevious] = useState<typeof display | null>(null);
  if (display.offline !== offline || (offline && display.time !== time)) {
    setPrevious(display); setDisplay({ offline, time });
  }
  useEffect(() => {
    if (!previous) return;
    const timer = setTimeout(() => setPrevious(null), 120);
    return () => clearTimeout(timer);
  }, [previous]);
  const content = (value: typeof display) => value.offline ? <><Icon name="wifi-off" size={16} />離線・資料停在 {value.time}</> : <><i />已連線</>;
  return <span className={styles.connection} data-connection aria-live="polite">
    {previous && <span aria-hidden="true" className={`${styles.connectionContent} ${styles.connectionOld}`}>{content(previous)}</span>}
    <span key={`${display.offline}-${display.time}`} className={`${styles.connectionContent} ${previous ? styles.connectionNew : ''}`}>{content(display)}</span>
  </span>;
}
