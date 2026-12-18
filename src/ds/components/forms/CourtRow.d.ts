import React from 'react';

export interface CourtRowProps extends React.HTMLAttributes<HTMLDivElement> {
  courtNo: number | string;
  value: string;
  onChange?: React.ChangeEventHandler<HTMLInputElement>;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  placeholder?: string;
  maxLength?: number;
  inputId?: string;
  inputLabel?: string;
  invalid?: boolean;
  disabled?: boolean;
  deleteDisabled?: boolean;
  deleteLabel?: string;
  onDelete?: () => void;
  status?: React.ReactNode;
}

export function CourtRow(props: CourtRowProps): React.ReactElement;
