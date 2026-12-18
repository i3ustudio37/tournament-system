'use client';

import React from 'react';
import { Icon } from '../brand/Icon';

/**
 * CourtTile — 48×48 mono numbered tile for court count / court selection (`G09`, `D34`).
 */
export function CourtTile({
  label,
  children,
  selected = false,
  disabled = false,
  readOnly = false,
  onToggle,
  onClick,
  style,
  type = 'button',
  ...rest
}) {
  const content = label ?? children;
  const interactive = !readOnly && (onToggle || onClick);

  const sharedStyle = {
    position: 'relative',
    boxSizing: 'border-box',
    width: 'var(--control-lg)',
    height: 'var(--control-lg)',
    flex: '0 0 auto',
    padding: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 'var(--radius-md)',
    border: selected
      ? '1px solid var(--text)'
      : '1px solid color-mix(in srgb, var(--border-strong), var(--text-subtle) 45%)',
    background: selected ? 'var(--text)' : 'var(--surface)',
    color: selected ? 'var(--text-inverse)' : 'var(--text)',
    font: 'var(--fw-bold) var(--fs-sm)/1 var(--font-mono)',
    opacity: disabled ? 0.4 : 1,
    transition: 'background-color var(--dur-fade-fast) var(--ease-standard), border-color var(--dur-fade-fast) var(--ease-standard)',
    ...style,
  };

  const selectedBadge = selected ? (
    <span
      aria-hidden="true"
      data-selected-badge="true"
      style={{
        position: 'absolute',
        top: '-5px',
        right: '-5px',
        width: '16px',
        height: '16px',
        borderRadius: 'var(--radius-pill)',
        background: 'var(--success)',
        color: 'var(--on-accent)',
        boxShadow: '0 0 0 2px var(--surface)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        pointerEvents: 'none',
      }}
    >
      <Icon name="check" size={10} strokeWidth={3} color="var(--on-accent)" />
    </span>
  ) : null;

  if (!interactive) {
    return (
      <span
        aria-disabled={disabled || undefined}
        style={sharedStyle}
        {...rest}
      >
        {content}
        {selectedBadge}
      </span>
    );
  }

  return (
    <button
      type={type}
      aria-pressed={selected}
      disabled={disabled}
      onClick={(e) => {
        if (disabled) return;
        if (onClick) onClick(e);
        if (onToggle) onToggle();
      }}
      style={{
        ...sharedStyle,
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
      {...rest}
    >
      {content}
      {selectedBadge}
    </button>
  );
}
