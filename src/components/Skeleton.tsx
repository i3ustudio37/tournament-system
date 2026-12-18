import type { CSSProperties } from 'react';
import styles from './Skeleton.module.css';

export interface SkeletonProps {
  height?: CSSProperties['height'];
  width?: CSSProperties['width'];
}

/** The containing region supplies aria-busy and a readable loading message. */
export function Skeleton({ height = 'var(--control-md)', width = '100%' }: SkeletonProps) {
  return <div aria-hidden="true" className={styles.root} style={{ height, width }} />;
}
