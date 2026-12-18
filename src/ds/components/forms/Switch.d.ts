import React from 'react';

export interface SwitchProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  tone?: 'accent' | 'ink';
  style?: React.CSSProperties;
}

export function Switch(props: SwitchProps): JSX.Element;
