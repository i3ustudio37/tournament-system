import React from 'react';

export interface FieldProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Uppercase mono label above the control. */
  label?: string;
  /** Helper text below (hidden when error is set). */
  hint?: string;
  /** Error message below, in crimson. */
  error?: string;
  required?: boolean;
  htmlFor?: string;
  children?: React.ReactNode;
}

export function Field(props: FieldProps): JSX.Element;
