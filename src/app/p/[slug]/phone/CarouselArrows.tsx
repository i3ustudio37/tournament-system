'use client';

import { useSyncExternalStore } from 'react';
import { Icon } from '@/ds';
import styles from './carousel-arrows.module.css';

const MEDIA = '(hover: hover) and (pointer: fine)';
function subscribe(listener: () => void) {
  const media = window.matchMedia?.(MEDIA);
  media?.addEventListener('change', listener);
  return () => media?.removeEventListener('change', listener);
}
const finePointer = () => window.matchMedia?.(MEDIA).matches ?? false;
export const useFinePointer = () => useSyncExternalStore(subscribe, finePointer, () => false);

/** 寬版父元件才掛載；觸控不建立箭頭，SSR也不先閃出滑鼠控制。 */
export function CarouselArrows({ previous, next, onPrevious, onNext, kind }: {
  previous: boolean; next: boolean; onPrevious: () => void; onNext: () => void; kind: 'group' | 'round';
}) {
  const mouse = useFinePointer();
  if (!mouse) return null;
  return <div className={styles.arrows} data-carousel-arrows={kind}>
    {previous && <button type="button" className={`${styles.arrow} ${styles.previous}`} aria-label={kind === 'group' ? '上一組' : '上一輪'} onClick={onPrevious}><Icon name="5071-back" size={18} /></button>}
    {next && <button type="button" className={`${styles.arrow} ${styles.next}`} aria-label={kind === 'group' ? '下一組' : '下一輪'} onClick={onNext}><Icon name="5071-forward" size={18} /></button>}
  </div>;
}
