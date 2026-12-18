'use client';

import React from 'react';

/** Field — label + hint/error wrapper for any control. */
export function Field({ label, hint, error, required, htmlFor, children, style, ...rest }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, ...style }} {...rest}>
      {label && (
        <label
          htmlFor={htmlFor}
          style={{
            font: `var(--fw-bold) var(--fs-2xs)/1 var(--font-mono)`,
            letterSpacing: 'var(--ls-wide)',
            textTransform: 'uppercase',
            color: 'var(--text-muted)',
          }}
        >
          {label}
          {required && <span style={{ color: 'var(--accent)', marginLeft: 4 }}>*</span>}
        </label>
      )}
      {children}
      {(error || hint) && (
        <span style={{
          font: `var(--fw-regular) var(--fs-xs)/1.3 var(--font-sans)`,
          color: error ? 'var(--danger)' : 'var(--text-subtle)',
        }}>
          {error || hint}
        </span>
      )}
    </div>
  );
}
