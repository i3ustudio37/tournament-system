'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Icon } from '@/ds';
import styles from './FlowActionBar.module.css';

/**
 * Bottom action bar shared by every organizer setup step (#8).
 *
 * The status sits on the left and the step's actions on the right: autosaved
 * pages show「已自動儲存」with the next step; pages applied by hand (stages)
 * pass their own discard/apply buttons while there is an unapplied draft.
 */
export function FlowActionBar({ status, tone = 'saved', actions, label = '步驟操作' }: {
  status: ReactNode;
  tone?: 'saved' | 'pending';
  actions?: ReactNode;
  label?: string;
}) {
  return <div className={styles.bar} role="region" aria-label={label}>
    <span className={styles.status} data-tone={tone} role="status" aria-live="polite">
      {tone === 'pending'
        ? <span className={styles.dot} aria-hidden="true" />
        : <Icon name="check" size={16} color="var(--success)" />}
      {status}
    </span>
    {actions && <div className={styles.actions}>{actions}</div>}
  </div>;
}

type FlowLinkProps = { href: string; label: string; truncateLabel?: boolean };

/** The bar's accent link, for a step's way forward that is not 「下一步」. */
export function FlowLink({ href, label, truncateLabel = false }: FlowLinkProps) {
  return <Link className={truncateLabel ? `${styles.next} ${styles.truncateLabel}` : styles.next} href={href}>
    {truncateLabel ? <span>{label}</span> : label} <Icon name="arrow-right" size={16} />
  </Link>;
}

export function FlowNextLink({ href, label, truncateLabel }: FlowLinkProps) {
  return <FlowLink href={href} label={`下一步：${label}`} truncateLabel={truncateLabel} />;
}

const CLOCK = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * 「✓ 已自動儲存 · 14:32」for pages whose edits save themselves.  The time
 * appears once the server data (its `fingerprint`) changes during this visit,
 * i.e. after an edit on the page has been saved.
 */
export function AutosaveFlowBar({
  fingerprint,
  next,
  disabledNext,
  extraActions,
}: {
  fingerprint: string;
  next?: { href: string; label: string } | null;
  disabledNext?: { label: string; hint?: string };
  extraActions?: ReactNode;
}) {
  const first = useRef(fingerprint);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    if (fingerprint === first.current) return;
    first.current = fingerprint;
    setSavedAt(CLOCK.format(new Date()));
  }, [fingerprint]);

  const actions = next ? (
    <>
      {extraActions}
      <FlowNextLink href={next.href} label={next.label} />
    </>
  ) : disabledNext ? (
    <>
      {extraActions}
      {disabledNext.hint && (
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-muted)' }}>
          {disabledNext.hint}
        </span>
      )}
      <Button type="button" variant="primary" disabled iconRight="arrow-right">
        下一步：{disabledNext.label}
      </Button>
    </>
  ) : extraActions;

  return <FlowActionBar
    status={savedAt ? `已自動儲存 · ${savedAt}` : '已自動儲存'}
    actions={actions} />;
}
