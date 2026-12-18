import React from 'react';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual weight. primary=crimson fill, secondary=outline, ghost=text, danger=destructive, ink=near-black solid. */
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'ink';
  size?: 'sm' | 'md' | 'lg';
  /** Lucide icon name rendered before the label. */
  iconLeft?: string;
  /** Lucide icon name rendered after the label. */
  iconRight?: string;
  iconSize?: number;
  /** Stretch to container width. */
  block?: boolean;
  /** UPPERCASE + wide tracking (use for hero CTAs / in-workout actions). */
  uppercase?: boolean;
  disabled?: boolean;
  /** Show a spinner and block interaction. */
  loading?: boolean;
}

type ButtonLinkProps = Omit<ButtonProps, keyof React.ButtonHTMLAttributes<HTMLButtonElement> | 'disabled' | 'loading'> &
  React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; nativeLink?: boolean };

export function Button(props: ButtonProps): JSX.Element;
export function ButtonLink(props: ButtonLinkProps): JSX.Element;
