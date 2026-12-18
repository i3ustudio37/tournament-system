import React from 'react';

export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Optional Lucide icon before the label. */
  icon?: string;
  /** Selected/active state (crimson outline + soft fill). */
  selected?: boolean;
  /** Show an × and call this when clicked. */
  onDismiss?: () => void;
  onClick?: (e: React.MouseEvent) => void;
}

export function Tag(props: TagProps): JSX.Element;
