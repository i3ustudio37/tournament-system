import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from '@/ds';
import { StatusBadge, type StatusBadgeProps } from '@/components/StatusBadge';
import styles from './ReadinessList.module.css';

/** One line of detail under a check: the text, optional small print, and an action. */
export interface ReadinessDetail {
  key: string;
  /** Bold lead-in, shown when a check has several details (e.g. a division name). */
  title?: ReactNode;
  text: ReactNode;
  extra?: ReactNode;
  action?: ReactNode;
}

export interface ReadinessItem {
  key: string;
  label: string;
  status: StatusBadgeProps['status'];
  /** `warn` tints the row yellow: a check that needs the director's attention. */
  tone?: 'warn';
  details: ReadinessDetail[];
}

/**
 * The check list shared by 產生賽程 and 發布: a label with its status badge on
 * the left, what was found with a link to fix it on the right. It stays one
 * column on a phone.
 */
export function ReadinessList({ items, compact = false, label }: {
  items: readonly ReadinessItem[];
  compact?: boolean;
  label?: string;
}) {
  return <ul className={`${styles.list} ${compact ? styles.compact : ''}`} aria-label={label}>
    {items.map(item => <li key={item.key} className={styles.item} data-tone={item.tone}>
      <div className={styles.heading}>
        <strong>{item.label}</strong>
        <StatusBadge status={item.status} />
      </div>
      <div className={styles.details}>
        {item.details.map(detail => <div key={detail.key} className={styles.detail}>
          <div className={styles.copy}>
            {detail.title && <strong>{detail.title}</strong>}
            <span>{detail.text}</span>
            {detail.extra && <small>{detail.extra}</small>}
          </div>
          {detail.action}
        </div>)}
      </div>
    </li>)}
  </ul>;
}

/** The standard 「前往 / 修改 →」 link used in a check's detail row. */
export function ReadinessLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className={styles.link}>{children}<Icon name="arrow-up-right" size={14} /></Link>;
}

/** The same look as a button, for actions that open a dialog or run an analysis. */
export function ReadinessButton({ onClick, children, disabled = false }: {
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return <button type="button" className={styles.link} onClick={onClick} disabled={disabled}>{children}</button>;
}
