import React from 'react';

export type GlyphName =
  | '5071-back'
  | '5071-bell'
  | '5071-check'
  | '5071-chevron-down'
  | '5071-chevron-up'
  | '5071-close'
  | '5071-copy'
  | '5071-crown'
  | '5071-download'
  | '5071-eye-off'
  | '5071-finish-flag'
  | '5071-forward'
  | '5071-hash'
  | '5071-help'
  | '5071-home'
  | '5071-menu'
  | '5071-now-empty'
  | '5071-plus'
  | '5071-qr-code'
  | '5071-refresh'
  | '5071-schedule-empty'
  | '5071-search'
  | '5071-share'
  | '5071-star'
  | '5071-star-filled'
  | '5071-tab-bracket'
  | '5071-tab-info'
  | '5071-tab-now'
  | '5071-tab-schedule'
  | '5071-tab-standings';

export interface IconProps {
  /** A 5071 glyph (e.g. "5071-plus") or Lucide icon name (e.g. "activity"). */
  name?: GlyphName | (string & Record<never, never>);
  /** Pixel size (width & height). */
  size?: number;
  /** Stroke thickness. 5071 default is 2. */
  strokeWidth?: number;
  /** Use the 5071 selected stroke thickness of 2.4. */
  selected?: boolean;
  /** Icon color; defaults to currentColor. */
  color?: string;
  style?: React.CSSProperties;
  className?: string;
}

export function Icon(props: IconProps): JSX.Element;
