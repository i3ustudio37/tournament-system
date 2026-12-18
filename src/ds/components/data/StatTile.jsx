'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

/**
 * StatTile — a single metric readout. Big display number + mono unit,
 * uppercase label, optional icon and delta. Core to the training UI.
 */
export function StatTile({
  value,
  unit,
  label,
  icon,
  delta,             // e.g. "+12%"
  deltaTone = 'success', // success | danger | neutral
  align = 'left',
  style,
  ...rest
}) {
  const deltaColor = { success: 'var(--success)', danger: 'var(--danger)', neutral: 'var(--text-muted)' }[deltaTone];
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', gap: 6,
      alignItems: align === 'center' ? 'center' : 'flex-start',
      textAlign: align, ...style,
    }} {...rest}>
      {(label || icon) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {icon && <Icon name={icon} size={14} color="var(--accent)" />}
          {label && <span style={{
            font: 'var(--fw-bold) var(--fs-3xs)/1 var(--font-mono)',
            letterSpacing: 'var(--ls-widest)', textTransform: 'uppercase',
            color: 'var(--text-subtle)',
          }}>{label}</span>}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span style={{
          font: 'var(--fw-bold) var(--fs-3xl)/0.95 var(--font-display)',
          letterSpacing: 'var(--ls-tight)', color: 'var(--text)',
          fontVariantNumeric: 'tabular-nums',
        }}>{value}</span>
        {unit && <span style={{
          font: 'var(--fw-medium) var(--fs-2xs)/1 var(--font-mono)',
          letterSpacing: 'var(--ls-wide)', textTransform: 'uppercase',
          color: 'var(--text-muted)',
        }}>{unit}</span>}
        {delta && <span style={{
          font: 'var(--fw-bold) var(--fs-2xs)/1 var(--font-mono)',
          color: deltaColor, marginLeft: 2,
        }}>{delta}</span>}
      </div>
    </div>
  );
}
