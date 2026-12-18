'use client';

import React from 'react';

/**
 * Card — the core surface container. Flat fill + hairline border;
 * shadow only on elevated/hover. Optional full-bleed media header.
 */
export function Card({
  children,
  elevated = false,
  interactive = false,
  media,            // url string for a cover image header
  mediaHeight = 140,
  padding = 'var(--space-5)',
  style,
  ...rest
}) {
  const [hover, setHover] = React.useState(false);
  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-card)',
        overflow: 'hidden',
        boxShadow: elevated || (interactive && hover) ? 'var(--shadow-surface-md)' : 'none',
        transform: interactive && hover ? 'translateY(-2px)' : 'none',
        transition: 'transform var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-standard)',
        cursor: interactive ? 'pointer' : 'default',
        ...style,
      }}
      {...rest}
    >
      {media && (
        <div style={{
          height: mediaHeight,
          backgroundImage: `linear-gradient(to top, rgba(22,15,13,0.85), rgba(22,15,13,0.05)), url(${media})`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
        }} />
      )}
      <div style={{ padding }}>{children}</div>
    </div>
  );
}
