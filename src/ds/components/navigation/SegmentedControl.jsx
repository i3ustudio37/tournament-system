'use client';

import { SegmentIndicator, useSegmentIndicator } from '@/components/SegmentIndicator';

import React from 'react';
import Link from 'next/link';

/**
 * SegmentedControl — 2–4 exclusive options in a track (the
 * BADGES / HISTORY / STATS switcher). Active pill uses crimson and the shared 480ms B jelly spring (120ms fade with reduced motion).
 */
export function SegmentedControl({
  options = [],       // string[] or [{value,label}]
  value,
  onChange,
  size = 'md',        // sm | md
  tone = 'accent',    // accent | ink
  staticIndicator = false,
  disabled = false,
  as: Track = 'div',
  style,
  ...rest
}) {
  const pillBg = style?.['--segmented-selected-bg'] ?? (tone === 'ink' ? 'var(--n-900)' : 'var(--accent)');
  const { trackRef, indicatorRef, ready } = useSegmentIndicator(value, 'var(--on-accent)', staticIndicator);
  const opts = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  const h = size === 'sm' ? 30 : 38;
  const fs = size === 'sm' ? 'var(--fs-2xs)' : 'var(--fs-xs)';
  return (
    <Track ref={trackRef} data-indicator-ready={ready || undefined} style={{
      display: 'inline-flex', gap: 4, padding: 4,
      background: 'var(--surface-inset)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--radius-md)',
      ...style, position: 'relative', overflow: staticIndicator ? style?.overflow : 'hidden', isolation: 'isolate',
    }} {...rest}>
      {!staticIndicator && <SegmentIndicator indicatorRef={indicatorRef} style={{ background: pillBg, borderRadius: 'var(--radius-sm)' }} />}
      {opts.map((o) => {
        const selected = o.value === value;
        const active = (staticIndicator || !ready) && selected;
        const Item = o.href ? Link : 'button';
        return (
          <Item
            key={o.value}
            {...(o.href ? { href: o.href, 'aria-current': selected ? 'page' : undefined } :
              { type: 'button', disabled: disabled || undefined, 'aria-disabled': disabled || undefined, 'aria-pressed': selected, onClick: () => onChange?.(o.value) })}
            style={{
              height: h, padding: '0 16px', border: 'none',
              borderRadius: 'var(--radius-sm)', cursor: disabled ? 'not-allowed' : 'pointer',
              position: 'relative', background: active ? pillBg : 'transparent',
              color: active ? 'var(--on-accent)' : 'var(--text-muted)',
              font: `var(--fw-bold) ${fs}/1 var(--font-sans)`,
              letterSpacing: 'var(--ls-wide)', textTransform: 'uppercase',
              ...(o.href ? { display: 'inline-flex', alignItems: 'center', textDecoration: 'none' } : {}),
            }}
            {...o.props}
          >
            {o.label}
          </Item>
        );
      })}
    </Track>
  );
}
