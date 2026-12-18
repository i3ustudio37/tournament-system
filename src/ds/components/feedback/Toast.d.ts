import React from 'react';

export interface ToastProps extends React.HTMLAttributes<HTMLDivElement> {
  open?: boolean;
  as?: 'div' | 'p';
  message?: React.ReactNode;
  actionLabel?: React.ReactNode;
  onAction?: () => void;
  onDismiss?: () => void;
  shadow?: 'md' | 'light-md';
  role?: 'status' | 'alert';
}

export function Toast(props: ToastProps): React.ReactElement | null;
