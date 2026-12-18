import styles from './feedback.module.css';

export function MatchFeedback({ generation }: { generation?: number }) {
  return generation === undefined ? null : <span key={generation} aria-hidden="true" data-match-feedback={generation} className={styles.highlight} />;
}
