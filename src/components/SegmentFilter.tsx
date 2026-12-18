'use client';

import { SegmentIndicator, useSegmentIndicator } from '@/components/SegmentIndicator';

import styles from './SegmentFilter.module.css';

export function SegmentFilter<T extends string>({ options, value, onChange, label, className = '' }: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  const { trackRef, indicatorRef, ready } = useSegmentIndicator(value);
  return <div ref={trackRef} data-indicator-ready={ready || undefined} className={`${styles.track} ${className}`} role="group" aria-label={label}>
    <SegmentIndicator indicatorRef={indicatorRef} className={styles.indicator} />
    {options.map((option) => <button key={option.value} type="button" aria-pressed={value === option.value} data-visual-selected={!ready && value === option.value}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}
