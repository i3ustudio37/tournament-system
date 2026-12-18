import React from 'react';

export interface CheckboxProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  /** Inline label to the right of the box. */
  label?: React.ReactNode;
  disabled?: boolean;
  style?: React.CSSProperties;
}

type NativeCheckboxProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  native: true;
  tone?: 'accent' | 'ink';
  indeterminate?: boolean;
  ref?: React.Ref<HTMLInputElement>;
};

export function Checkbox(props: (CheckboxProps & { native?: false }) | NativeCheckboxProps): JSX.Element;
