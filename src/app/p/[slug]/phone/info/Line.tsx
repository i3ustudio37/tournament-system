import styles from './info.module.css';

/** 標籤＋值一列（同 App `InfoTab` 的 `Line`）。 */
export function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.line}>
      <span className={styles.label}>{label}</span>
      <span className={styles.value}>{value}</span>
    </div>
  );
}
