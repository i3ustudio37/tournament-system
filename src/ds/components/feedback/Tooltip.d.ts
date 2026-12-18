import React from 'react';

export interface TooltipProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'content'> {
  content: React.ReactNode;
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  placement?: 'top' | 'bottom' | 'left' | 'right';
  disabled?: boolean;
  bubbleStyle?: React.CSSProperties;
}

export function Tooltip(props: TooltipProps): React.ReactElement;
