'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

/**
 * Menu — action/option menu list (`D80`, `G06`) with Arrow/Home/End/Esc keyboard navigation.
 */
export function Menu({
  open = true,
  items = [],
  onSelect,
  onClose,
  width = 240,
  onKeyDown,
  style,
  ...rest
}) {
  const menuRef = React.useRef(null);

  if (!open) return null;

  const handleKeyDown = (e) => {
    const container = menuRef.current;
    if (container && ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(e.key)) {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (onClose) onClose();
        if (onKeyDown) onKeyDown(e);
        return;
      }
      const buttons = Array.from(
        container.querySelectorAll('[role="menuitem"]:not([disabled])')
      );
      if (buttons.length > 0) {
        const idx = buttons.indexOf(document.activeElement);
        let nextIdx = 0;
        if (e.key === 'ArrowDown') {
          nextIdx = idx >= 0 ? (idx + 1) % buttons.length : 0;
        } else if (e.key === 'ArrowUp') {
          nextIdx = idx >= 0 ? (idx - 1 + buttons.length) % buttons.length : buttons.length - 1;
        } else if (e.key === 'Home') {
          nextIdx = 0;
        } else if (e.key === 'End') {
          nextIdx = buttons.length - 1;
        }
        e.preventDefault();
        buttons[nextIdx].focus();
      }
    }
    if (onKeyDown) onKeyDown(e);
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      onKeyDown={handleKeyDown}
      style={{
        boxSizing: 'border-box',
        width,
        maxWidth: '100%',
        padding: 'var(--space-2)',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--border)',
        background: 'var(--bg-elevated)',
        boxShadow: 'var(--shadow-surface-lg)',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        ...style,
      }}
      {...rest}
    >
      {items.map((item) => {
        if (item.divider) {
          return (
            <hr
              key={item.id}
              role="separator"
              style={{
                width: '100%',
                height: 1,
                border: 'none',
                background: 'var(--border)',
                margin: '4px 0',
              }}
            />
          );
        }

        const renderIcon = () => {
          if (!item.icon) return null;
          if (typeof item.icon === 'string') {
            return <Icon name={item.icon} size={16} strokeWidth={2} />;
          }
          return item.icon;
        };

        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            aria-current={item.selected ? 'true' : undefined}
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return;
              if (item.onSelect) item.onSelect();
              if (onSelect) onSelect(item);
            }}
            style={{
              boxSizing: 'border-box',
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 12px',
              border: 'none',
              borderRadius: 'var(--radius-sm)',
              background: item.selected ? 'var(--surface-3)' : 'transparent',
              color: item.disabled ? 'var(--text-subtle)' : 'var(--text)',
              font: `${item.selected ? 'var(--fw-bold)' : 'var(--fw-medium)'} var(--fs-sm)/1.2 var(--font-sans)`,
              textAlign: 'left',
              cursor: item.disabled ? 'not-allowed' : 'pointer',
              opacity: item.disabled ? 0.45 : 1,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
              {renderIcon()}
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span>{item.label}</span>
                {item.description && (
                  <span
                    style={{
                      font: 'var(--fw-regular) var(--fs-2xs)/1.3 var(--font-sans)',
                      color: 'var(--text-subtle)',
                    }}
                  >
                    {item.description}
                  </span>
                )}
              </span>
            </span>
            {item.meta && (
              <span
                style={{
                  font: 'var(--fw-medium) var(--fs-2xs)/1 var(--font-mono)',
                  color: 'var(--text-subtle)',
                  flex: '0 0 auto',
                }}
              >
                {item.meta}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
