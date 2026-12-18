'use client';

import React from 'react';

/**
 * ProgressRing — circular progress / timer readout (the in-workout ring).
 * SVG track + crimson arc + centered content. Functional data-viz.
 */
export function ProgressRing({
  value = 0,          // 0..100
  size = 160,
  thickness = 10,
  color = 'var(--accent)',
  track = 'var(--surface-3)',
  label,              // centered primary (e.g. "07:29")
  sublabel,           // centered secondary (e.g. "1/8")
  children,
  style,
  ...rest
}) {
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, value));
  const offset = c * (1 - pct / 100);

  return (
    <div style={{ position: 'relative', width: size, height: size, ...style }} {...rest}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={thickness} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={color} strokeWidth={thickness} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset var(--dur-slow) var(--ease-out)' }}
        />
      </svg>
      <div style={{
        position: 'absolute', inset: 0,
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 2,
      }}>
        {children ?? (
          <>
            {label && <span style={{
              font: 'var(--fw-bold) var(--fs-2xl)/1 var(--font-display)',
              letterSpacing: 'var(--ls-tight)', color: 'var(--text)',
              fontVariantNumeric: 'tabular-nums',
            }}>{label}</span>}
            {sublabel && <span style={{
              font: 'var(--fw-medium) var(--fs-2xs)/1 var(--font-mono)',
              letterSpacing: 'var(--ls-wide)', textTransform: 'uppercase',
              color: 'var(--text-muted)',
            }}>{sublabel}</span>}
          </>
        )}
      </div>
    </div>
  );
}
