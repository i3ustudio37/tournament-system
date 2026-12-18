import type { ReactNode } from 'react';
import type { MatchBadge } from '@participant/model/labels';
import type { PendingSwissRound } from '@participant/model/now';
import { Card, ListItem } from '@/ds';
import styles from './now.module.css';

/** 追蹤標籤（同 App `FollowMark`）。 */
export function FollowMark() {
  return <span className={styles.badge} data-kind="follow">追蹤</span>;
}

/** 場次狀態標籤（同 App `Badge`）。 */
export function Badge({ kind, label }: { kind: MatchBadge | 'final' | 'provisional'; label: string }) {
  return <span className={styles.badge} data-kind={kind}>{label}</span>;
}

/** 空狀態卡（同 App `Empty`）。 */
export function Empty({ children }: { children: ReactNode }) {
  return <div className={styles.card}><p className={styles.note}>{children}</p></div>;
}

export function PendingSwissList({ rounds }: { rounds: readonly PendingSwissRound[] }) {
  if (rounds.length === 0) return null;
  return (
    <Card padding="0" className={styles.pendingSwiss}>
      {rounds.map((round) => <ListItem key={round.stageId} title={round.title} meta={round.when} />)}
    </Card>
  );
}
