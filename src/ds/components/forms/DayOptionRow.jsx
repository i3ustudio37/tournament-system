'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

/**
 * DayOptionRow — match-day option row with ink checkbox, title, hint, and trailing slot.
 */
export function DayOptionRow({
  checked = false,
  onChange,
  title,
  hint,
  trailing,
  disabled = false,
  inlineHint = false,
  style,
  ...rest
}) {
  const titleId = React.useId();

  const toggle = () => {
    if (disabled || !onChange) return;
    onChange(!checked);
  };

  return (
    <div
      style={{
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        minHeight: 48,
        padding: '12px 14px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--border)',
        background: 'var(--surface-2)',
        opacity: disabled ? 0.5 : 1,
        ...style,
      }}
      {...rest}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-labelledby={title ? titleId : undefined}
        disabled={disabled}
        onClick={toggle}
        style={{
          boxSizing: 'border-box',
          width: 20,
          height: 20,
          flex: '0 0 auto',
          padding: 0,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 'var(--radius-xs)',
          border: checked ? '1px solid var(--n-900)' : '1px solid var(--border-strong)',
          background: checked ? 'var(--n-900)' : 'var(--surface-inset)',
          color: 'var(--on-accent)',
          cursor: disabled ? 'not-allowed' : 'pointer',
          transition: 'background-color var(--dur-fade-fast) var(--ease-standard), border-color var(--dur-fade-fast) var(--ease-standard)',
        }}
      >
        {checked && <Icon name="check" size={14} strokeWidth={2.5} />}
      </button>
      <div
        onClick={toggle}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: inlineHint ? 'row' : 'column',
          alignItems: inlineHint ? 'baseline' : undefined,
          flexWrap: inlineHint ? 'wrap' : undefined,
          gap: inlineHint ? 10 : 2,
          cursor: disabled || !onChange ? 'default' : 'pointer',
        }}
      >
        {title && (
          <span
            id={titleId}
            style={{
              font: `${inlineHint ? 'var(--fw-bold)' : 'var(--fw-semibold)'} var(--fs-sm)/1.35 var(--font-sans)`,
              color: 'var(--text)',
              whiteSpace: inlineHint ? 'nowrap' : undefined,
            }}
          >
            {title}
          </span>
        )}
        {hint && (
          <span
            style={{
              font: 'var(--fw-regular) var(--fs-2xs)/1.35 var(--font-sans)',
              color: 'var(--text-subtle)',
              whiteSpace: inlineHint ? 'nowrap' : undefined,
            }}
          >
            {hint}
          </span>
        )}
      </div>
      {trailing && (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flex: '0 0 auto' }}>
          {trailing}
        </div>
      )}
    </div>
  );
}
