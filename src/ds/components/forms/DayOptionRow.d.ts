import React from 'react';

export interface DayOptionRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange' | 'title'> {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  title?: React.ReactNode;
  hint?: React.ReactNode;
  trailing?: React.ReactNode;
  disabled?: boolean;
  inlineHint?: boolean;
}

export function DayOptionRow(props: DayOptionRowProps): React.ReactElement;
