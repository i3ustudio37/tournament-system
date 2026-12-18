import { Badge } from '@/ds';
import styles from './home.module.css';

export function StatusBadge({ status }: { status: 'playing' | 'ongoing' | 'upcoming' | 'finished' | 'registration' }) {
  if (status === 'registration') return <Badge tone="success" data-status={status}>報名中</Badge>;
  const ongoing = status === 'playing' || status === 'ongoing';
  return <Badge tone={ongoing ? 'accent' : 'neutral'} className={styles.statusBadge} data-status={ongoing ? 'playing' : status}>
    {ongoing && <span className={styles.liveDot} aria-hidden="true" />}
    {ongoing ? '進行中' : status === 'upcoming' ? '即將開始' : '已結束'}
  </Badge>;
}
