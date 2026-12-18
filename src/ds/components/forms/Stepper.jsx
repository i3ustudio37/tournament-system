'use client';

import React from 'react';
import { Icon } from '../brand/Icon.jsx';

/**
 * Stepper — 48px control-lg decrement/increment stepper with tabular display value box.
 */
export function Stepper({
  value,
  onChange,
  min = 0,
  max,
  step = 1,
  unit,
  disabled = false,
  valueWidth = 160,
  decrementLabel = '減少',
  incrementLabel = '增加',
  style,
  ...rest
}) {
  const canDecrement = !disabled && (min === undefined || value > min);
  const canIncrement = !disabled && (max === undefined || value < max);

  const handleDecrement = () => {
    if (!canDecrement || !onChange) return;
    const next = min !== undefined ? Math.max(min, value - step) : value - step;
    onChange(next);
  };

  const handleIncrement = () => {
    if (!canIncrement || !onChange) return;
    const next = max !== undefined ? Math.min(max, value + step) : value + step;
    onChange(next);
  };

  const buttonStyle = (enabled) => ({
    boxSizing: 'border-box',
    width: 'var(--control-lg)',
    height: 'var(--control-lg)',
    padding: 0,
    flex: '0 0 auto',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 'var(--radius-md)',
    border: '1px solid var(--border-strong)',
    background: 'var(--surface)',
    color: 'var(--text)',
    font: 'var(--fw-bold) var(--fs-xl)/1 var(--font-sans)',
    cursor: enabled ? 'pointer' : 'not-allowed',
    opacity: enabled ? 1 : 0.4,
    transition: 'background-color var(--dur-fade-fast) var(--ease-standard), border-color var(--dur-fade-fast) var(--ease-standard)',
  });

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        ...style,
      }}
      {...rest}
    >
      <button
        type="button"
        aria-label={decrementLabel}
        disabled={!canDecrement}
        onClick={handleDecrement}
        style={buttonStyle(canDecrement)}
      >
        <Icon name="minus" size={20} strokeWidth={2} />
      </button>
      <div
        style={{
          boxSizing: 'border-box',
          height: 'var(--control-lg)',
          minWidth: valueWidth,
          padding: '0 14px',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          background: 'var(--surface-inset)',
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-md)',
        }}
      >
        <span
          style={{
            font: 'var(--fw-bold) var(--fs-xl)/1 var(--font-display)',
            fontVariantNumeric: 'tabular-nums',
            color: disabled ? 'var(--text-subtle)' : 'var(--text)',
          }}
        >
          {value}
        </span>
        {unit && (
          <span
            style={{
              font: 'var(--fw-medium) var(--fs-sm)/1 var(--font-sans)',
              color: 'var(--text-muted)',
            }}
          >
            {unit}
          </span>
        )}
      </div>
      <button
        type="button"
        aria-label={incrementLabel}
        disabled={!canIncrement}
        onClick={handleIncrement}
        style={buttonStyle(canIncrement)}
      >
        <Icon name="plus" size={20} strokeWidth={2} />
      </button>
    </div>
  );
}
