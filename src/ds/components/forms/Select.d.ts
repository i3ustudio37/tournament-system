import React from 'react';

export interface SelectOption { value: string; label: string; }

export interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  /** Options as strings or {value,label} objects. */
  options?: (string | SelectOption)[];
  size?: 'sm' | 'md' | 'lg';
  invalid?: boolean;
  disabled?: boolean;
  placeholder?: string;
}

export function Select(props: SelectProps): JSX.Element;
