'use client';

import React from 'react';

/** Badge — compact status/count pill. Mono label, wide tracking. */
export function Badge({
  children,
  tone = 'accent',   // accent | neutral | success | warning | danger | info
  variant = 'soft',  // soft | solid | outline
  size = 'md',       // sm | md
  style,
  ...rest
}) {
  const hue = {
    accent: 'var(--accent)',
    neutral: 'var(--text-muted)',
    success: 'var(--success)',
    warning: 'var(--warning)',
    danger: 'var(--danger)',
    info: 'var(--info)',
  }[tone];

  const looks = {
    soft: { background: `color-mix(in srgb, ${hue} 16%, transparent)`, color: hue, border: '1px solid transparent' },
    solid: { background: hue, color: '#fff', border: '1px solid transparent' },
    outline: { background: 'transparent', color: hue, border: `1px solid color-mix(in srgb, ${hue} 45%, transparent)` },
  }[variant];

  const dims = size === 'sm'
    ? { padding: '2px 7px', fs: 'var(--fs-3xs)' }
    : { padding: '3px 9px', fs: 'var(--fs-2xs)' };

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: dims.padding,
        font: `var(--fw-bold) ${dims.fs}/1 var(--font-mono)`,
        letterSpacing: 'var(--ls-wide)',
        textTransform: 'uppercase',
        borderRadius: 'var(--radius-sm)',
        whiteSpace: 'nowrap',
        ...looks, ...style,
      }}
      {...rest}
    >
      {children}
    </span>
  );
}
