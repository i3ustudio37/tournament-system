'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

/**
 * Popover — elevated floating panel (`D78`, `G06`) with Esc dismiss and focus return.
 */
export function Popover({
  open,
  onClose,
  title,
  children,
  width = 440,
  closeLabel = '關閉',
  returnFocusRef,
  style,
  ...rest
}) {
  const titleId = React.useId();
  const panelRef = React.useRef(null);
  const previousFocusRef = React.useRef(null);
  const wasOpenRef = React.useRef(false);

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      wasOpenRef.current = true;
      if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
        panelRef.current.focus();
      }
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const target = returnFocusRef?.current || previousFocusRef.current;
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
      previousFocusRef.current = null;
    }
  }, [open, returnFocusRef]);

  React.useEffect(() => {
    if (!open || !onClose) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-labelledby={title ? titleId : undefined}
      style={{
        boxSizing: 'border-box',
        width,
        maxWidth: '100%',
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-lg)',
        boxShadow: 'var(--shadow-surface-xl)',
        outline: 'none',
        ...style,
      }}
      {...rest}
    >
      {(title || onClose) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '16px 18px 6px',
          }}
        >
          {title ? (
            <h3
              id={titleId}
              style={{
                margin: 0,
                font: 'var(--fw-semibold) var(--fs-md)/1.3 var(--font-sans)',
                color: 'var(--text)',
              }}
            >
              {title}
            </h3>
          ) : <span />}
          {onClose && (
            <button
              type="button"
              aria-label={closeLabel}
              onClick={onClose}
              style={{
                width: 28,
                height: 28,
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: 'none',
                borderRadius: 'var(--radius-sm)',
                background: 'transparent',
                color: 'var(--text-muted)',
                cursor: 'pointer',
              }}
            >
              <Icon name="x" size={18} strokeWidth={2} />
            </button>
          )}
        </div>
      )}
      <div
        style={{
          padding: '6px 18px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {children}
      </div>
    </div>
  );
}
