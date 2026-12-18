import React from 'react';

export interface RadioProps {
  checked?: boolean;
  onChange?: (value: any) => void;
  label?: React.ReactNode;
  name?: string;
  value?: any;
  disabled?: boolean;
  style?: React.CSSProperties;
}

type NativeRadioProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  native: true;
  tone?: 'accent' | 'ink';
};

export function Radio(props: (RadioProps & { native?: false }) | NativeRadioProps): JSX.Element;
