import React from 'react';

export interface StatTileProps extends React.HTMLAttributes<HTMLDivElement> {
  /** The metric value (number or string). */
  value: React.ReactNode;
  /** Unit shown in mono after the value, e.g. "kg", "min", "cm". */
  unit?: string;
  /** Uppercase mono label. */
  label?: string;
  /** Optional Lucide icon by the label. */
  icon?: string;
  /** Change indicator, e.g. "+12%". */
  delta?: string;
  deltaTone?: 'success' | 'danger' | 'neutral';
  align?: 'left' | 'center';
}

export function StatTile(props: StatTileProps): JSX.Element;
