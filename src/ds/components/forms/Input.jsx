'use client';

import React, { useState } from 'react';
import { Icon } from '../brand/Icon.jsx';

/** Input — text field. Optional leading icon + label/hint via Field. */
export function Input({
  iconLeft,
  size = 'md',      // sm | md | lg
  invalid = false,
  disabled = false,
  style,
  onFocus,
  onBlur,
  ...rest
}) {
  const [focus, setFocus] = useState(false);
  const h = { sm: 'var(--control-sm)', md: 'var(--control-md)', lg: 'var(--control-lg)' }[size];
  const fs = { sm: 'var(--fs-xs)', md: 'var(--fs-sm)', lg: 'var(--fs-md)' }[size];

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        height: h,
        padding: `0 14px`,
        background: 'var(--surface-inset)',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: invalid ? 'var(--danger)' : focus ? 'var(--accent)' : 'var(--border)',
        borderRadius: 'var(--radius-md)',
        boxShadow: focus ? `0 0 0 3px var(--focus-ring)` : 'none',
        opacity: disabled ? 0.5 : 1,
        transition: 'border-color var(--dur-fade-fast), box-shadow var(--dur-fast)',
      }}
    >
      {iconLeft && <Icon name={iconLeft} size={16} color="var(--text-subtle)" />}
      <input
        disabled={disabled}
        onFocus={(e) => { setFocus(true); onFocus && onFocus(e); }}
        onBlur={(e) => { setFocus(false); onBlur && onBlur(e); }}
        style={{
          flex: 1, minWidth: 0,
          border: 'none', outline: 'none', background: 'transparent',
          color: 'var(--text)',
          font: `var(--fw-medium) ${fs}/1 var(--font-sans)`,
          ...style,
        }}
        {...rest}
      />
    </div>
  );
}
