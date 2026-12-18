import type { CSSProperties } from 'react';
import type { CourtRow } from '@/lib/board/model';
import { Icon } from '@/ds';
import styles from './ops.module.css';

export function CourtStrip({ courts, onReturn }: { courts: CourtRow[]; onReturn: () => void }) {
  return <button className={styles.cst} style={{ '--court-count': courts.length || 1 } as CSSProperties} aria-label="場地狀態，點一下回現場" onClick={onReturn}>
    {courts.map((court) => <span key={court.courtNo} className={`${styles.q} ${styles[court.disabled ? 'ps' : court.status]}`} data-strip-state={court.disabled ? 'ps' : court.status}>
      {!court.disabled && court.status !== 'gy' && <Icon className={styles.si} name={court.status === 'lv' ? 'play' : 'pause'} size={44} />}<b>{court.courtNo}</b>
    </span>)}
  </button>;
}
