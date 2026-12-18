import React from 'react';

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** Leading Lucide icon name. */
  iconLeft?: string;
  size?: 'sm' | 'md' | 'lg';
  /** Error state (crimson border). */
  invalid?: boolean;
  disabled?: boolean;
}

export function Input(props: InputProps): JSX.Element;
