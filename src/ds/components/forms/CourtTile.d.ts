import React from 'react';

export interface CourtTileProps extends React.HTMLAttributes<HTMLElement> {
  label?: React.ReactNode;
  selected?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  onToggle?: () => void;
  type?: 'button' | 'submit' | 'reset';
}

export function CourtTile(props: CourtTileProps): React.ReactElement;
