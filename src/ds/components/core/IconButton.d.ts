import React from 'react';

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: React.Ref<HTMLButtonElement>;
  /** Lucide icon name. */
  icon?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  /** Fully round instead of rounded-square. */
  round?: boolean;
  disabled?: boolean;
  /** Let the caller's stylesheet control visibility. */
  useCssOpacity?: boolean;
  'aria-label'?: string;
}

export function IconButton(props: IconButtonProps): JSX.Element;
