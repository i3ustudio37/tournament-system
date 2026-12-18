'use client';

import React from 'react';

/** Switch — on/off toggle; crimson track when on (`tone="ink"` for near-black). */
export function Switch({ checked = false, onChange, disabled = false, size = 'md', tone = 'accent', style, ...rest }) {
  const dims = size === 'sm'
    ? { w: 36, h: 20, knob: 14 }
    : { w: 46, h: 26, knob: 20 };
  const activeColor = tone === 'ink' ? 'var(--n-900)' : 'var(--accent)';
  return (
    <button
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange && onChange(!checked)}
      style={{
        position: 'relative',
        width: dims.w, height: dims.h, flex: '0 0 auto',
        borderRadius: 'var(--radius-pill)',
        borderWidth: '1px',
        borderStyle: 'solid',
        borderColor: checked ? activeColor : 'var(--border-strong)',
        background: checked ? activeColor : 'var(--surface-2)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        padding: 0,
        transition: 'background-color var(--dur-fade-base) var(--ease-standard), border-color var(--dur-fade-base)',
        ...style,
      }}
      {...rest}
    >
      <span style={{
        position: 'absolute', top: '50%', left: 3,
        width: dims.knob, height: dims.knob, borderRadius: '50%',
        background: '#fff',
        transform: `translate(${checked ? dims.w - dims.knob - 7 : 0}px, -50%)`,
        transition: 'transform var(--dur-base) var(--ease-out)',
        boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
      }} />
    </button>
  );
}
