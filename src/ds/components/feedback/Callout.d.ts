import React from 'react';

export interface CalloutProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  role?: 'status' | 'alert';
  icon?: string;
  title?: React.ReactNode;
  body?: React.ReactNode;
  action?: React.ReactNode;
  iconSize?: number;
  inlineAction?: boolean;
}

export function Callout(props: CalloutProps): React.ReactElement;
