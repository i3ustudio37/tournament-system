'use client';

import { useDelayedFlag } from '@/lib/board/use-delayed-flag';

import { useState } from 'react';
import { Button, Icon } from '@/ds';
import type { BoardData, BoardMatch } from '@/lib/board/model';
import { disableCourtMatch, selectDisableCourt } from '@/lib/board/court-disable-flow';
import { BoardDialog } from './BoardDialog';
import windowStyles from './notices.module.css';
import styles from './court-disables.module.css';

export function CourtDisables({ data, offline, pending, error, onToggle, onMove, onClose, initialAwaitingMove = null }: {
  initialAwaitingMove?: number | null; data: BoardData; offline: boolean; pending: boolean; error: string | null;
  onToggle: (courtNo: number, disabled: boolean) => void; onMove: (match: BoardMatch) => void; onClose: () => void;
}) {
  const [awaitingMove, setAwaitingMove] = useState<number | null>(initialAwaitingMove);
  const [toggling, setToggling] = useState<number | null>(null);
  const loading = useDelayedFlag(pending);
  const available = data.courts.filter((court) => !court.disabled).length;
  return <BoardDialog label="場地停用" className={styles.window} pending={pending} onClose={onClose}>
    <header className={`${windowStyles.header} ${styles.header}`}>
      <h2>場地停用</h2><span className={styles.available} role="status">可使用 <b>{available}</b>／{data.courts.length}</span>
      <button className={windowStyles.close} aria-label="關閉" disabled={pending} onClick={onClose}><Icon name="x" size={20} /></button>
    </header>
    <div className={`${windowStyles.body} ${styles.body}`}><div className={styles.grid}>{data.courts.map((court) => {
      const match = disableCourtMatch(data, court.courtNo);
      const showMove = !court.disabled && match !== null && awaitingMove === court.courtNo;
      return <div key={court.courtNo} data-disable-court={court.courtNo} data-awaiting-move={showMove || undefined}
        onClick={() => setAwaitingMove((current) => current === court.courtNo ? current : null)} className={`${styles.cell} ${court.disabled ? styles.disabled : ''}`}>
        <div className={styles.row}><b>{court.courtNo}</b><span className={styles.status}>{court.disabled ? '已停用' : '可使用'}</span></div>
        <div className={styles.match}>
          {match && <><strong data-live={match.boardStatus === 'lv' || undefined}>{match.boardStatus === 'lv' ? '進行中' : '已叫場'}</strong><span>場次 {match.matchNo ?? '未編號'}</span></>}
          {!match && !court.disabled && <span className={styles.empty}>空場</span>}
        </div>
        <div className={styles.controls}>
          <Button loading={loading && toggling === court.courtNo} role="switch" aria-checked={!court.disabled} aria-label={`場地 ${court.courtNo}`} className={styles.switch} disabled={offline || pending} onClick={(event) => {
            event.stopPropagation();
            const next = selectDisableCourt(data, court.courtNo, awaitingMove, offline, pending);
            setAwaitingMove(next.awaitingMove);
            if (next.toggle) { setToggling(court.courtNo); onToggle(court.courtNo, !court.disabled); }
          }} />
          {showMove && <button className={styles.hint} disabled={offline || pending} onClick={(event) => { event.stopPropagation(); onMove(match); }}>先換場地</button>}
        </div>
      </div>;
    })}</div>{error && <p role="alert">{error}</p>}</div>
  </BoardDialog>;
}
