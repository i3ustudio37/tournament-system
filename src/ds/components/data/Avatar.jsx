'use client';

import React from 'react';

/** Avatar — user image or initials, optional crimson ring + status dot. */
export function Avatar({ src, name = '', size = 44, ring = false, status, style, ...rest }) {
  const initials = name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const statusColor = { online: 'var(--success)', busy: 'var(--danger)', away: 'var(--warning)' }[status];
  return (
    <span style={{ position: 'relative', display: 'inline-flex', flex: '0 0 auto', ...style }} {...rest}>
      <span style={{
        width: size, height: size, borderRadius: '50%',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        overflow: 'hidden', background: 'var(--surface-3)',
        color: 'var(--text)',
        font: `var(--fw-bold) ${Math.round(size * 0.36)}px/1 var(--font-display)`,
        border: ring ? '2px solid var(--accent)' : '2px solid transparent',
        boxSizing: 'border-box',
      }}>
        {src ? <img src={src} alt={name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : initials}
      </span>
      {status && (
        <span style={{
          position: 'absolute', right: 0, bottom: 0,
          width: size * 0.28, height: size * 0.28, borderRadius: '50%',
          background: statusColor, border: '2px solid var(--surface)',
        }} />
      )}
    </span>
  );
}
