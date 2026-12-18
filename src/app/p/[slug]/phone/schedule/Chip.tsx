import styles from './schedule.module.css';

/** 篩選選項（同 App `Chip`）：選中＝反白。 */
export function Chip({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  return (
    <button type="button" className={styles.chip} aria-pressed={selected} onClick={onClick}>
      {label}
    </button>
  );
}
