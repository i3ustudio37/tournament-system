import React from 'react';

export interface PopoverProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  open: boolean;
  onClose?: () => void;
  title?: React.ReactNode;
  width?: number;
  closeLabel?: string;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

export function Popover(props: PopoverProps): React.ReactElement | null;
