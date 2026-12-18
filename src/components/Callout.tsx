import type { ReactNode } from 'react';
import { Icon } from '@/ds';
import styles from './Callout.module.css';

export interface CalloutProps {
  tone: 'info' | 'success' | 'warning' | 'danger';
  role?: 'status' | 'alert';
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
}

const ICONS = { info: 'info', success: 'circle-check', warning: 'triangle-alert', danger: 'circle-x' };

export function Callout({ tone, role = tone === 'danger' ? 'alert' : 'status', title, body, action }: CalloutProps) {
  return (
    <div role={role} className={`${styles.root} ${styles[tone]}`}>
      <Icon name={ICONS[tone]} className={styles.icon} />
      <div className={styles.content}>
        <strong className={styles.title}>{title}</strong>
        {body && <div className={styles.body}>{body}</div>}
        {action && <div className={styles.action}>{action}</div>}
      </div>
    </div>
  );
}
