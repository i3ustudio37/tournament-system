import styles from './SlantWaveLoader.module.css';

type SlantWaveLoaderProps = { active?: boolean } & (
  | { compact?: boolean; elapsedTenths: number }
  | { compact: true; elapsedTenths?: number }
);

export function SlantWaveLoader({ active = true, compact = false, elapsedTenths = 0 }: SlantWaveLoaderProps) {
  return (
    <div className={compact ? `${styles.loader} ${styles.compact}` : styles.loader} role="status" data-active={active || undefined}>
      <span className={styles.announcement}>{active ? '載入中' : ''}</span>
      <span className={styles.wave} aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
        <span />
      </span>
      {compact ? null : <span className={styles.caption} aria-hidden="true">載入中… {(elapsedTenths / 10).toFixed(1)} s</span>}
    </div>
  );
}
