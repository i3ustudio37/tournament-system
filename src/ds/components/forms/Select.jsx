'use client';

import React, { useState } from 'react';
import { Icon } from '../brand/Icon.jsx';

/** Select — native-backed dropdown styled to match Input. */
export function Select({
  children,
  options = [],       // [{value,label}] or string[]
  size = 'md',
  invalid = false,
  disabled = false,
  placeholder,
  style,
  ...rest
}) {
  const [focus, setFocus] = useState(false);
  const h = { sm: 'var(--control-sm)', md: 'var(--control-md)', lg: 'var(--control-lg)' }[size];
  const fs = { sm: 'var(--fs-xs)', md: 'var(--fs-sm)', lg: 'var(--fs-md)' }[size];
  const opts = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));

  return (
    <div style={{
      position: 'relative',
      display: 'flex', alignItems: 'center',
      height: h, padding: '0 12px 0 14px',
      background: 'var(--surface-inset)',
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: invalid ? 'var(--danger)' : focus ? 'var(--accent)' : 'var(--border)',
      borderRadius: 'var(--radius-md)',
      boxShadow: focus ? '0 0 0 3px var(--focus-ring)' : 'none',
      opacity: disabled ? 0.5 : 1,
      transition: 'border-color var(--dur-fade-fast), box-shadow var(--dur-fast)',
    }}>
      <select
        disabled={disabled}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        style={{
          flex: 1, appearance: 'none', border: 'none', outline: 'none',
          background: 'transparent', color: 'var(--text)',
          font: `var(--fw-medium) ${fs}/1 var(--font-sans)`,
          paddingRight: 20, cursor: 'pointer', ...style,
        }}
        {...rest}
      >
        {placeholder && <option value="" disabled>{placeholder}</option>}
        {children ?? opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <span style={{ position: 'absolute', right: 12, pointerEvents: 'none', display: 'inline-flex' }}>
        <Icon name="chevron-down" size={16} color="var(--text-subtle)" />
      </span>
    </div>
  );
}
