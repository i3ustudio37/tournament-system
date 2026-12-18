import React from 'react';

export interface ProgressRingProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Percent complete, 0–100. */
  value?: number;
  /** Outer diameter in px. */
  size?: number;
  /** Ring stroke width. */
  thickness?: number;
  /** Arc color (default crimson accent). */
  color?: string;
  /** Track color. */
  track?: string;
  /** Centered primary text, e.g. a timer "07:29". */
  label?: string;
  /** Centered secondary text, e.g. "1/8". */
  sublabel?: string;
  children?: React.ReactNode;
}

export function ProgressRing(props: ProgressRingProps): JSX.Element;
