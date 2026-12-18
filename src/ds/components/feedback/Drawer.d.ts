import React from 'react';

export interface DrawerProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  open: boolean;
  onClose?: () => void;
  title?: React.ReactNode;
  eyebrow?: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  topOffset?: number;
  closeLabel?: string;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

export function Drawer(props: DrawerProps): React.ReactElement | null;
