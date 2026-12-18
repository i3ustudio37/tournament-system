import React from 'react';

export interface StepperProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
  value: number;
  onChange?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: React.ReactNode;
  disabled?: boolean;
  valueWidth?: number | string;
  decrementLabel?: string;
  incrementLabel?: string;
}

export function Stepper(props: StepperProps): React.ReactElement;
