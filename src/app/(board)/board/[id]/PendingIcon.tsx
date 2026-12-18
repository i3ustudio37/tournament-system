import { Icon } from '@/ds';
import styles from './notices.module.css';

export function PendingIcon({ pending }: { pending: boolean }) {
  return pending ? <Icon name="loader-circle" size={20} className={styles.spinner} /> : null;
}
