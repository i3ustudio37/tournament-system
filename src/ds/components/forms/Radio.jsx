'use client';

import React from 'react';
import styles from './native-choice.module.css';

/** Radio — single-select dot; crimson ring + fill when active. */
export function Radio(props) {
  if (props.native) {
    const { native, tone, className, ...input } = props;
    return <input type="radio" {...input} className={[styles.choice, styles.radio, className].filter(Boolean).join(' ')} data-tone={tone} />;
  }
  return <LegacyRadio {...props} />;
}

function LegacyRadio({ checked = false, onChange, label, name, value, disabled = false, style, ...rest }) {
  return (
    <label style={{
      display: 'inline-flex', alignItems: 'center', gap: 10,
      cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1,
      font: 'var(--fw-medium) var(--fs-sm)/1 var(--font-sans)', color: 'var(--text)',
      userSelect: 'none', ...style,
    }} {...rest}>
      <span
        onClick={() => !disabled && onChange && onChange(value ?? true)}
        style={{
          width: 20, height: 20, flex: '0 0 auto',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          borderRadius: 'var(--radius-pill)',
          borderWidth: '2px',
          borderStyle: 'solid',
          borderColor: checked ? 'var(--accent)' : 'var(--border-strong)',
          background: 'var(--surface-inset)',
          transition: 'border-color var(--dur-fade-fast) var(--ease-standard)',
        }}
      >
        <span style={{
          width: 9, height: 9, borderRadius: 'var(--radius-pill)',
          background: 'var(--accent)',
          transform: checked ? 'scale(1)' : 'scale(0)',
          transition: 'transform var(--dur-fast) var(--ease-out)',
        }} />
      </span>
      {label}
    </label>
  );
}
