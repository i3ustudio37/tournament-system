import styles from './PlaceBox.module.css';

export function PlaceBox({ label, children, className, ...rest }) {
  return (
    <div {...rest} className={[styles.box, className].filter(Boolean).join(' ')}>
      <span className={styles.label}>{label}</span>
      <strong className={styles.team}>{children}</strong>
    </div>
  );
}
