'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Drawer — right-docked modal drawer (`D82`) with focus trap, Esc close, and focus restoration.
 */
export function Drawer({
  open,
  onClose,
  title,
  eyebrow,
  children,
  footer,
  width = 900,
  topOffset = 0,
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
      const panel = panelRef.current;
      if (panel) {
        const focusables = panel.querySelectorAll(FOCUSABLE_SELECTOR);
        if (focusables.length > 0 && focusables[0] instanceof HTMLElement) {
          focusables[0].focus();
        } else {
          panel.focus();
        }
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
    if (!open) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && onClose) {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(panelRef.current.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
          (el) => el instanceof HTMLElement
        );
        if (focusables.length === 0) {
          e.preventDefault();
          panelRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        top: topOffset,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: 1000,
        display: 'flex',
        justifyContent: 'flex-end',
        background: 'var(--overlay)',
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        style={{
          boxSizing: 'border-box',
          width,
          maxWidth: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-elevated)',
          borderLeft: '1px solid var(--border)',
          boxShadow: 'var(--shadow-surface-lg)',
          outline: 'none',
          ...style,
        }}
        {...rest}
      >
        {(title || eyebrow || onClose) && (
          <div
            style={{
              display: 'flex',
              alignItems: eyebrow ? 'flex-start' : 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '18px 20px',
              borderBottom: '1px solid var(--border)',
              flex: '0 0 auto',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
              {eyebrow && (
                <div
                  style={{
                    font: 'var(--fw-bold) var(--fs-3xs)/1 var(--font-mono)',
                    color: 'var(--text-subtle)',
                    textTransform: 'uppercase',
                    letterSpacing: 'var(--ls-wider)',
                  }}
                >
                  {eyebrow}
                </div>
              )}
              {title && (
                <h2
                  id={titleId}
                  style={{
                    margin: 0,
                    font: 'var(--fw-semibold) var(--fs-lg)/1.2 var(--font-sans)',
                    color: 'var(--text)',
                  }}
                >
                  {title}
                </h2>
              )}
            </div>
            {onClose && (
              <button
                type="button"
                aria-label={closeLabel}
                onClick={onClose}
                style={{
                  width: 44,
                  height: 44,
                  padding: 0,
                  flex: '0 0 auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: 'none',
                  borderRadius: 'var(--radius-md)',
                  background: 'transparent',
                  color: 'var(--text-subtle)',
                  cursor: 'pointer',
                }}
              >
                <Icon name="x" size={20} strokeWidth={2} />
              </button>
            )}
          </div>
        )}
        <div
          style={{
            padding: '24px 28px',
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
          }}
        >
          {children}
        </div>
        {footer && (
          <div
            style={{
              padding: '14px 20px',
              borderTop: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 10,
              flex: '0 0 auto',
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
