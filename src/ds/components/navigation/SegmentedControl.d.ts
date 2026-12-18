import React from 'react';

export interface SegmentedControlProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
  options?: (string | { value: string; label: React.ReactNode; href?: string; props?: React.HTMLAttributes<HTMLElement> })[];
  value?: string;
  onChange?: (value: string) => void;
  size?: 'sm' | 'md';
  tone?: 'accent' | 'ink';
  staticIndicator?: boolean;
  disabled?: boolean;
  as?: 'div' | 'nav';
}

export function SegmentedControl(props: SegmentedControlProps): JSX.Element;
