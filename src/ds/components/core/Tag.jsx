'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

/** Tag — selectable/filter chip. Sentence-case label, optional icon + dismiss. */
export function Tag({
  children,
  icon,
  selected = false,
  onDismiss,
  onClick,
  style,
  ...rest
}) {
  const interactive = !!onClick;
  return (
    <span
      onClick={onClick}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 12px',
        font: `var(--fw-semibold) var(--fs-xs)/1 var(--font-sans)`,
        letterSpacing: 'var(--ls-normal)',
        borderRadius: 'var(--radius-pill)',
        cursor: interactive ? 'pointer' : 'default',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: selected ? 'var(--accent)' : 'var(--border-strong)',
        background: selected ? 'var(--accent-soft)' : 'transparent',
        color: selected ? 'var(--accent)' : 'var(--text-muted)',
        transition: 'background-color var(--dur-fade-fast) var(--ease-standard), border-color var(--dur-fade-fast) var(--ease-standard), color var(--dur-fade-fast) var(--ease-standard)',
        whiteSpace: 'nowrap',
        ...style,
      }}
      {...rest}
    >
      {icon && <Icon name={icon} size={14} />}
      {children}
      {onDismiss && (
        <span
          onClick={(e) => { e.stopPropagation(); onDismiss(); }}
          style={{ display: 'inline-flex', marginRight: -2, opacity: 0.7, cursor: 'pointer' }}
        >
          <Icon name="x" size={13} />
        </span>
      )}
    </span>
  );
}
