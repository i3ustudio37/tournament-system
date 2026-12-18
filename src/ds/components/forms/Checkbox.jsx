'use client';

import React from 'react';
import styles from './native-choice.module.css';
import { Icon } from '../brand/Icon.jsx';

/** Checkbox — square, crimson when checked. */
export function Checkbox(props) {
  if (props.native) {
    return <NativeCheckbox {...props} />;
  }
  return <LegacyCheckbox {...props} />;
}

function NativeCheckbox({ native, tone, className, indeterminate = false, ref, ...input }) {
  const inputRef = React.useRef(null);
  React.useImperativeHandle(ref, () => inputRef.current, []);
  React.useLayoutEffect(() => {
    inputRef.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input type="checkbox" {...input} ref={inputRef}
    className={[styles.choice, styles.checkbox, className].filter(Boolean).join(' ')} data-tone={tone} />;
}

function LegacyCheckbox({ checked = false, onChange, label, disabled = false, style, ...rest }) {
  return (
    <label style={{
      display: 'inline-flex', alignItems: 'center', gap: 10,
      cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1,
      font: 'var(--fw-medium) var(--fs-sm)/1 var(--font-sans)', color: 'var(--text)',
      userSelect: 'none', ...style,
    }} {...rest}>
      <span
        onClick={() => !disabled && onChange && onChange(!checked)}
        style={{
          width: 20, height: 20, flex: '0 0 auto',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          borderRadius: 'var(--radius-xs)',
          borderWidth: '1px',
          borderStyle: 'solid',
          borderColor: checked ? 'var(--accent)' : 'var(--border-strong)',
          background: checked ? 'var(--accent)' : 'var(--surface-inset)',
          transition: 'background-color var(--dur-fade-fast) var(--ease-standard), border-color var(--dur-fade-fast) var(--ease-standard)',
        }}
      >
        {checked && <Icon name="check" size={14} color="#fff" strokeWidth={3} />}
      </span>
      {label}
    </label>
  );
}
