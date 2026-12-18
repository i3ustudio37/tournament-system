import React from 'react';

export interface AvatarProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Image URL; falls back to initials from `name`. */
  src?: string;
  /** Full name, used for initials + alt text. */
  name?: string;
  /** Diameter in px. */
  size?: number;
  /** Crimson accent ring. */
  ring?: boolean;
  /** Presence dot. */
  status?: 'online' | 'busy' | 'away';
}

export function Avatar(props: AvatarProps): JSX.Element;
