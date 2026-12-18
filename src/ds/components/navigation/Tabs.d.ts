import React from 'react';

export interface TabItem { value: string; label: string; icon?: string; }

export interface TabsProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
  items?: (string | TabItem)[];
  value?: string;
  onChange?: (value: string) => void;
}

export function Tabs(props: TabsProps): JSX.Element;
