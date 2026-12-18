import React from 'react';

export interface MenuItem {
  id: string;
  label?: React.ReactNode;
  description?: React.ReactNode;
  meta?: React.ReactNode;
  icon?: string | React.ReactNode;
  selected?: boolean;
  disabled?: boolean;
  divider?: boolean;
  onSelect?: () => void;
}

export interface MenuProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  open?: boolean;
  items: MenuItem[];
  onSelect?: (item: MenuItem) => void;
  onClose?: () => void;
  width?: number;
}

export function Menu(props: MenuProps): React.ReactElement | null;
