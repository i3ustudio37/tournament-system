import type { ReactNode } from 'react';
import { Icon } from '@/ds';
import styles from './EmptyState.module.css';

export interface EmptyStateProps {
  icon: string;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ icon, title, body, action }: EmptyStateProps) {
  return (
    <section className={styles.root} aria-label={title}>
      <Icon name={icon} size={40} className={styles.icon} />
      <h3 className={styles.title}>{title}</h3>
      {body && <div className={styles.body}>{body}</div>}
      {action && <div className={styles.action}>{action}</div>}
    </section>
  );
}
