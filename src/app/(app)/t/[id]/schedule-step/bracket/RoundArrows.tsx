/* Source: src/app/(board)/board/[id]/charts/RoundArrows.tsx @ d96ea36a */
'use client';
import { Icon } from '@/ds';
import styles from './charts.module.css';

export function RoundArrows({ previous, next, top }: { top?: number; previous?: () => void; next?: () => void }) {
  return <>
    {previous && <button type="button" data-round-arrow style={{ top }} className={`${styles.roundArrow} ${styles.previous}`} aria-label="上一輪" onClick={previous}><Icon name="chevron-left" size={20} /></button>}
    {next && <button type="button" data-round-arrow style={{ top }} className={`${styles.roundArrow} ${styles.next}`} aria-label="下一輪" onClick={next}><Icon name="chevron-right" size={20} /></button>}
  </>;
}
