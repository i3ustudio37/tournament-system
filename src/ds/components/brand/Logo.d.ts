import React from 'react';

export interface LogoProps {
  /** "mark" = square glyph, "horizontal" = wordmark lockup. */
  variant?: 'mark' | 'horizontal';
  /** Color treatment matching available artwork. */
  tone?: 'white' | 'ink' | 'crimson';
  /** Rendered height in px. */
  height?: number;
  /** Relative path from the current page to the design-system root
   *  (so the PNG resolves). e.g. "" , "..", "_ds/5071". */
  base?: string;
  alt?: string;
  style?: React.CSSProperties;
  className?: string;
}

export function Logo(props: LogoProps): JSX.Element;
