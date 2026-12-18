import type { ComponentPropsWithoutRef } from 'react';

import styles from './layout.module.css';

type StackDirection = 'row' | 'column';
type StackGap = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12;
type StackAlign = 'start' | 'center' | 'end' | 'stretch' | 'baseline';

export interface StackProps extends ComponentPropsWithoutRef<'div'> {
  direction?: StackDirection;
  gap?: StackGap;
  align?: StackAlign;
  wrap?: boolean;
}

const directionClass: Record<StackDirection, string> = {
  row: styles.stackRow,
  column: styles.stackColumn,
};

const gapClass: Record<StackGap, string> = {
  0: styles.gap0,
  1: styles.gap1,
  2: styles.gap2,
  3: styles.gap3,
  4: styles.gap4,
  5: styles.gap5,
  6: styles.gap6,
  8: styles.gap8,
  10: styles.gap10,
  12: styles.gap12,
};

const alignClass: Record<StackAlign, string> = {
  start: styles.alignStart,
  center: styles.alignCenter,
  end: styles.alignEnd,
  stretch: styles.alignStretch,
  baseline: styles.alignBaseline,
};

export function Stack({
  direction = 'column',
  gap = 4,
  align = 'stretch',
  wrap = false,
  className,
  ...props
}: StackProps) {
  return (
    <div
      className={[
        styles.stack,
        directionClass[direction],
        gapClass[gap],
        alignClass[align],
        wrap ? styles.stackWrap : null,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    />
  );
}
