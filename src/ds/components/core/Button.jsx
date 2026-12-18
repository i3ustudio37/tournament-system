'use client';

import React from 'react';
import Link from 'next/link';
import styles from './press.module.css';
import { Icon } from '../brand/Icon.jsx';

/**
 * Button — 5071 action control. Athletic: bold label, tight tracking,
 * decisive press. Primary = crimson fill w/ accent lift.
 */
export function Button(props) {
  return <ButtonControl {...props} />;
}

export function ButtonLink(props) {
  return <ButtonControl {...props} />;
}

function ButtonControl({
  children,
  variant = 'primary',   // primary | secondary | ghost | danger
  size = 'md',           // sm | md | lg
  iconLeft,
  iconRight,
  iconSize,
  block = false,
  uppercase = false,
  disabled = false,
  loading = false,
  type = 'button',
  style,
  className = '',
  href,
  nativeLink = false,
  ...rest
}) {
  const sizes = {
    sm: { h: 'var(--control-sm)', px: '14px', fs: 'var(--fs-xs)', icon: 15, gap: 6 },
    md: { h: 'var(--control-md)', px: '20px', fs: 'var(--fs-sm)', icon: 18, gap: 8 },
    lg: { h: 'var(--control-lg)', px: '28px', fs: 'var(--fs-md)', icon: 20, gap: 10 },
  }[size];

  const base = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: sizes.gap,
    height: sizes.h,
    padding: `0 ${sizes.px}`,
    width: block ? '100%' : undefined,
    font: `var(--fw-bold) ${sizes.fs}/1 var(--font-sans)`,
    letterSpacing: uppercase ? 'var(--ls-wide)' : 'var(--ls-tight)',
    textTransform: uppercase ? 'uppercase' : 'none',
    borderRadius: 'var(--radius-md)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    cursor: disabled || loading ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.45 : 1,
    transition: 'background var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-out), box-shadow var(--dur-base) var(--ease-standard)',
    whiteSpace: 'nowrap',
    userSelect: 'none',
  };

  const variants = {
    primary: {
      background: 'var(--accent)',
      color: 'var(--on-accent)',
      boxShadow: 'var(--shadow-accent)',
    },
    secondary: {
      background: 'transparent',
      color: 'var(--text)',
      borderColor: 'var(--border-strong)',
    },
    ghost: {
      background: 'transparent',
      color: 'var(--text-muted)',
    },
    danger: {
      background: 'transparent',
      color: 'var(--danger)',
      borderColor: 'color-mix(in srgb, var(--danger) 45%, transparent)',
    },
    ink: {
      background: 'var(--n-900)',
      color: 'var(--on-accent)',
      borderColor: 'var(--n-900)',
    },
  }[variant];

  const onDown = (e) => { if (!disabled && !loading) { e.currentTarget.dataset.pressed = 'true'; if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); } };
  const onUp = (e) => { delete e.currentTarget.dataset.pressed; };
  const onEnter = (e) => {
    if (disabled || loading) return;
    if (variant === 'primary') e.currentTarget.style.background = 'var(--accent-hover)';
    else if (variant === 'secondary') e.currentTarget.style.borderColor = 'var(--accent)';
    else if (variant === 'ghost') e.currentTarget.style.color = 'var(--text)';
    else if (variant === 'danger') e.currentTarget.style.background = 'var(--accent-soft)';
    else if (variant === 'ink') e.currentTarget.style.background = 'var(--n-800)';
  };
  const onLeave = (e) => {
    delete e.currentTarget.dataset.pressed;
    if (variant === 'primary') e.currentTarget.style.background = 'var(--accent)';
    else if (variant === 'secondary') e.currentTarget.style.borderColor = 'var(--border-strong)';
    else if (variant === 'ghost') e.currentTarget.style.color = 'var(--text-muted)';
    else if (variant === 'danger') e.currentTarget.style.background = 'transparent';
    else if (variant === 'ink') e.currentTarget.style.background = 'var(--n-900)';
  };

  const Control = href === undefined ? 'button' : nativeLink ? 'a' : Link;
  return (
    <Control
      {...(href === undefined ? { type, disabled: disabled || loading } : { href })}
      className={`${styles.press} ${className}`}
      aria-busy={loading || undefined}
      onPointerDown={onDown}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={onLeave}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ ...base, ...variants, ...(href !== undefined ? { textDecoration: 'none' } : {}), ...style }}
      {...rest}
    >
      {loading && <Icon name="loader-circle" size={sizes.icon} className={styles.spinner} />}
      {!loading && iconLeft && <Icon name={iconLeft} size={iconSize ?? sizes.icon} />}
      {children}
      {!loading && iconRight && <Icon name={iconRight} size={iconSize ?? sizes.icon} />}
    </Control>
  );
}
