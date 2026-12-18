'use client';

import React from 'react';

/**
 * Toast — pill floating feedback banner with optional `復原`/action pill button (`D81`).
 */
export function Toast({
  open = true,
  message,
  children,
  actionLabel,
  onAction,
  onDismiss,
  shadow,
  role = 'status',
  as: Container = 'div',
  onKeyDown,
  style,
  ...rest
}) {
  if (!open) return null;

  const hasAction = Boolean(actionLabel && onAction);
  const boxShadow = shadow === undefined
    ? 'var(--shadow-surface-md)'
    : shadow === 'md' ? 'var(--shadow-md)' : 'var(--shadow-light-md)';

  const handleKeyDown = (e) => {
    if (e.key === 'Escape' && onDismiss) {
      e.stopPropagation();
      onDismiss();
    }
    if (onKeyDown) onKeyDown(e);
  };

  return (
    <Container
      role={role}
      aria-live={role === 'alert' ? 'assertive' : 'polite'}
      onKeyDown={handleKeyDown}
      style={{
        boxSizing: 'border-box',
        display: 'inline-flex',
        alignItems: 'center',
        gap: hasAction ? 14 : 8,
        padding: hasAction ? '8px 8px 8px 16px' : '10px 16px',
        background: 'var(--surface-3)',
        color: 'var(--text)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-pill)',
        boxShadow,
        ...style,
      }}
      {...rest}
    >
      <span
        style={{
          font: 'var(--fw-medium) var(--fs-2xs)/1.3 var(--font-sans)',
          color: 'var(--text)',
        }}
      >
        {message ?? children}
      </span>
      {hasAction && (
        <button
          type="button"
          onClick={onAction}
          style={{
            boxSizing: 'border-box',
            padding: '6px 10px',
            border: 'none',
            borderRadius: 'var(--radius-pill)',
            background: 'var(--accent-soft)',
            color: 'var(--accent)',
            font: 'var(--fw-bold) var(--fs-3xs)/1 var(--font-mono)',
            letterSpacing: 'var(--ls-wider)',
            textTransform: 'uppercase',
            cursor: 'pointer',
            flex: '0 0 auto',
          }}
        >
          {actionLabel}
        </button>
      )}
    </Container>
  );
}
