import React from 'react';

export interface ChoiceCardProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'onSelect'> {
  variant?: 'tile' | 'row';
  selected?: boolean;
  tone?: 'accent' | 'ink';
  dashed?: boolean;
  disabled?: boolean;
  title?: React.ReactNode;
  description?: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  onSelect?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export function ChoiceCard(props: ChoiceCardProps): React.ReactElement;
