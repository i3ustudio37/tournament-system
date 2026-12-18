'use client';

import React from 'react';

/**
 * ChoiceCard — selectable card (`variant="tile"`) or radio option row (`variant="row"`).
 */
export function ChoiceCard({
  variant = 'tile',
  selected = false,
  tone = 'accent',
  dashed = false,
  disabled = false,
  title,
  description,
  leading,
  trailing,
  children,
  onClick,
  onSelect,
  style,
  type = 'button',
  ...rest
}) {
  const handleClick = (e) => {
    if (disabled) return;
    if (onClick) onClick(e);
    if (onSelect) onSelect(e);
  };

  const borderColor = selected
    ? (tone === 'ink' ? 'var(--n-900)' : 'var(--accent)')
    : dashed
      ? 'var(--border-strong)'
      : 'var(--border)';

  const borderStyle = !selected && dashed ? 'dashed' : 'solid';
  const borderWidth = selected ? 2 : 1;
  const background = selected && tone === 'accent' ? 'var(--accent-soft)' : 'var(--surface)';

  if (variant === 'row') {
    const labelContent = title ?? children;
    return (
      <button
        type={type}
        aria-pressed={selected}
        disabled={disabled}
        onClick={handleClick}
        style={{
          boxSizing: 'border-box',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          minHeight: 'var(--control-md)',
          padding: selected ? '0 11px' : '0 12px',
          borderRadius: 'var(--radius-md)',
          borderWidth,
          borderStyle,
          borderColor,
          background,
          color: 'var(--text)',
          font: 'var(--fw-medium) var(--fs-sm)/1.2 var(--font-sans)',
          textAlign: 'left',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.45 : 1,
          transition: 'background-color var(--dur-fade-fast) var(--ease-standard), border-color var(--dur-fade-fast) var(--ease-standard)',
          ...style,
        }}
        {...rest}
      >
        <span
          aria-hidden="true"
          style={{
            boxSizing: 'border-box',
            width: 20,
            height: 20,
            borderRadius: '50%',
            flex: '0 0 auto',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderWidth: 2,
            borderStyle: 'solid',
            borderColor: selected ? 'var(--accent)' : 'var(--border-strong)',
            background: selected ? 'var(--surface)' : 'var(--surface-inset)',
          }}
        >
          {selected && (
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: 'var(--accent)',
              }}
            />
          )}
        </span>
        {leading && <span style={{ display: 'inline-flex', flex: '0 0 auto' }}>{leading}</span>}
        <span style={{ flex: 1, minWidth: 0 }}>{labelContent}</span>
        {trailing && <span style={{ display: 'inline-flex', flex: '0 0 auto' }}>{trailing}</span>}
      </button>
    );
  }

  return (
    <button
      type={type}
      aria-pressed={selected}
      disabled={disabled}
      onClick={handleClick}
      style={{
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 4,
        width: '100%',
        padding: selected ? '11px 13px' : '12px 14px',
        borderRadius: 'var(--radius-md)',
        borderWidth,
        borderStyle,
        borderColor,
        background,
        color: 'var(--text)',
        textAlign: 'left',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        transition: 'background-color var(--dur-fade-fast) var(--ease-standard), border-color var(--dur-fade-fast) var(--ease-standard)',
        ...style,
      }}
      {...rest}
    >
      {(leading || title || trailing) && (
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
          {leading && <span style={{ display: 'inline-flex', flex: '0 0 auto' }}>{leading}</span>}
          {title && (
            <span
              style={{
                flex: 1,
                minWidth: 0,
                font: 'var(--fw-semibold) var(--fs-sm)/1.4 var(--font-sans)',
                color: 'var(--text)',
              }}
            >
              {title}
            </span>
          )}
          {trailing && <span style={{ display: 'inline-flex', flex: '0 0 auto' }}>{trailing}</span>}
        </span>
      )}
      {description && (
        <span
          style={{
            font: 'var(--fw-regular) var(--fs-xs)/1.45 var(--font-sans)',
            color: 'var(--text-muted)',
          }}
        >
          {description}
        </span>
      )}
      {children}
    </button>
  );
}
