'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

const TONE_META = {
  info: { hue: 'var(--info)', icon: 'info' },
  success: { hue: 'var(--success)', icon: 'circle-check' },
  warning: { hue: 'var(--warning)', icon: 'triangle-alert' },
  danger: { hue: 'var(--danger)', icon: 'circle-x' },
};

/**
 * Callout — semantic status/alert callout with color-mix 10% tint and 45% border (`D83`).
 */
export function Callout({
  tone = 'info',
  role,
  icon,
  iconSize = 20,
  title,
  body,
  children,
  action,
  inlineAction = false,
  style,
  ...rest
}) {
  const meta = TONE_META[tone] || TONE_META.info;
  const resolvedRole = role ?? (tone === 'danger' ? 'alert' : 'status');
  const resolvedIcon = icon ?? meta.icon;
  const bodyContent = body ?? children;

  return (
    <div
      role={resolvedRole}
      style={{
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: inlineAction ? 'center' : 'flex-start',
        gap: 12,
        padding: 'var(--space-4)',
        borderRadius: 'var(--radius-lg)',
        background: `color-mix(in srgb, ${meta.hue} 10%, var(--surface))`,
        border: `1px solid color-mix(in srgb, ${meta.hue} 45%, transparent)`,
        ...style,
      }}
      {...rest}
    >
      <span
        style={{
          display: 'inline-flex',
          flex: '0 0 auto',
          marginTop: 1,
          color: meta.hue,
        }}
      >
        <Icon name={resolvedIcon} size={iconSize} strokeWidth={2} />
      </span>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {title && (
          <strong
            style={{
              font: 'var(--fw-semibold) var(--fs-sm)/1.5 var(--font-sans)',
              color: 'var(--text)',
            }}
          >
            {title}
          </strong>
        )}
        {bodyContent && (
          <div
            style={{
              font: 'var(--fw-regular) var(--fs-xs)/1.6 var(--font-sans)',
              color: 'var(--text-muted)',
            }}
          >
            {bodyContent}
          </div>
        )}
        {action && !inlineAction && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {action}
          </div>
        )}
      </div>
      {action && inlineAction && <div style={{ flex: '0 0 auto' }}>{action}</div>}
    </div>
  );
}
