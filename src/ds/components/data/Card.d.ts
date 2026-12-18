import React from 'react';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Always show a drop shadow (default: flat, border only). */
  elevated?: boolean;
  /** Lift + shadow on hover; sets pointer cursor. */
  interactive?: boolean;
  /** Cover image URL rendered as a media header (with protection gradient). */
  media?: string;
  mediaHeight?: number;
  /** Inner padding (CSS value). */
  padding?: string;
  children?: React.ReactNode;
}

export function Card(props: CardProps): JSX.Element;
