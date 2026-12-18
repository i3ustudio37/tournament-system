'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './bracket.module.css';
export function ChartPageDots({ count, active, kind = 'tree', labels }: { count: number; active: number; kind?: 'tree' | 'swiss' | 'group'; labels?: readonly string[] }) {
  const marker = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const locate = () => setHost(marker.current?.closest('[data-phone-bracket]')?.querySelector<HTMLElement>('[data-chart-page-slot]') ?? null);
    locate();
  }, []);
  if (count <= 1 && kind !== 'swiss') return null;
  const dots = <div role="group" aria-label={kind === 'group' ? '分組頁點' : '輪次'} data-chart-page-dots data-tree-dots={kind === 'tree' || undefined} data-swiss-dots={kind === 'swiss' || undefined}>
    <div className={styles.dots} role="img" aria-label={`第 ${active + 1} ${kind === 'group' ? '組' : '輪'}，共 ${count} ${kind === 'group' ? '組' : '輪'}`}>
      {Array.from({ length: count }, (_, index) => <span key={index} className={styles.dot} data-page-dot aria-label={labels?.[index] ?? `第 ${index + 1} 輪`} aria-current={index === active ? 'step' : undefined} data-active={index === active || undefined} />)}
    </div>
  </div>;
  return <><span ref={marker} hidden />{host ? createPortal(dots, host) : dots}</>;
}
