'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';
import styles from './Dialog.module.css';

export function DialogClose({ label, onClose, disabled, className, style }) {
  return (
    <button type="button" aria-label={label} className={className} onClick={onClose} disabled={disabled}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 28, height: 28, padding: 4, flex: '0 0 auto',
        border: 'none', borderRadius: 'var(--radius-sm)',
        background: 'transparent', color: 'var(--text-subtle)', cursor: 'pointer',
        ...style,
      }}
    >
      <Icon name="x" size={20} />
    </button>
  );
}

/**
 * Dialog — centered modal over a scrim. Controlled via `open`.
 */
export function Dialog({
  open,
  onClose,
  title,
  eyebrow,
  children,
  footer,
  width = 440,
  compactClose = false,
  footerCompact = false,
  closeLabel = 'Close',
  closeDisabled,
  style,
  ...rest
}) {
  const titleId = React.useId();
  const pressedScrim = React.useRef(null);

  if (!open) return null;
  const hasHeader = !!(title || eyebrow);
  return (
    <div
      className={styles.scrim}
      onPointerDownCapture={(event) => {
        pressedScrim.current = event.target === event.currentTarget && event.button === 0 ? event.currentTarget : null;
      }}
      onPointerUpCapture={(event) => {
        if (event.target !== event.currentTarget) pressedScrim.current = null;
      }}
      onPointerCancelCapture={() => { pressedScrim.current = null; }}
      onClick={(event) => {
        const close = event.target === event.currentTarget && pressedScrim.current === event.currentTarget;
        pressedScrim.current = null;
        if (close) onClose?.(event);
      }}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 24,
        background: 'var(--overlay)',
        backdropFilter: 'blur(3px)',
        animation: 'fade-in var(--dur-base) var(--ease-out)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        style={{
          width, maxWidth: '100%',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-xl)',
          boxShadow: 'var(--shadow-surface-xl)',
          overflow: 'hidden',
          animation: 'pop-in var(--dur-base) var(--ease-out)',
          ...style,
        }}
        {...rest}
      >
        {hasHeader && (
          <div style={{
            display: 'flex',
            alignItems: eyebrow ? 'flex-start' : 'center',
            justifyContent: 'space-between',
            ...(eyebrow ? { gap: 12 } : undefined),
            padding: '18px 20px',
            borderBottom: '1px solid var(--border)',
          }}>
            {eyebrow ? (
              <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: 8 }}>
                <span style={{
                  color: 'var(--text-muted)',
                  font: 'var(--fw-bold) var(--fs-3xs)/1.5 var(--font-mono)',
                  letterSpacing: 'var(--ls-widest)',
                }}>{eyebrow}</span>
                {title && (
                  <h3 id={titleId} style={{ font: 'var(--fw-semibold) var(--fs-lg)/var(--lh-normal) var(--font-sans)', color: 'var(--text)' }}>{title}</h3>
                )}
              </div>
            ) : (
              <h3 id={titleId} style={{ font: 'var(--fw-semibold) var(--fs-lg)/1 var(--font-sans)', color: 'var(--text)' }}>{title}</h3>
            )}
            {compactClose ? (
              <DialogClose onClose={onClose} label={closeLabel} disabled={closeDisabled} />
            ) : (
              <button onClick={onClose} aria-label={closeLabel} style={{
                display: 'inline-flex', border: 'none', background: 'transparent',
                color: 'var(--text-subtle)', cursor: 'pointer', padding: 4,
              }}><Icon name="x" size={18} /></button>
            )}
          </div>
        )}
        <div style={{ padding: 20, color: 'var(--text)', font: 'var(--text-body)' }}>{children}</div>
        {footer && (
          <div
            data-footer-compact={footerCompact || undefined}
            style={{
              display: 'flex', justifyContent: 'flex-end',
              ...(footerCompact ? { alignItems: 'center', gap: 8 } : { gap: 10 }),
              padding: '14px 20px', borderTop: '1px solid var(--border)',
              background: 'var(--surface)',
            }}
          >{footer}</div>
        )}
      </div>
    </div>
  );
}
