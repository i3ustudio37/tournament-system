import React from 'react';

interface ListItemContent {
  /** Let the caller supply the row layout and selection colors. */
  customLayout?: boolean;
  /** Secondary line under the title. */
  meta?: React.ReactNode;
  /** Leading node: icon, thumbnail, or date block. */
  leading?: React.ReactNode;
  /** Trailing node (replaces the chevron), e.g. a Badge or count. */
  trailing?: React.ReactNode;
  /** Show a trailing chevron when no `trailing` node. */
  chevron?: boolean;
  /** Selected row highlight (`var(--surface-3)`). */
  selected?: boolean;
  /** Row padding preset (`compact` and `default` both use 12/14). */
  padding?: 'default' | 'compact' | 'spacious';
}

export type ListItemProps = ListItemContent & (
  | (Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & { title: React.ReactNode; href?: never })
  | (Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'title'> & { href: string; title?: React.ReactNode })
);

export function ListItem(props: ListItemProps): JSX.Element;
