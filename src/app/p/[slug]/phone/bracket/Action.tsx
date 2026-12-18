import type { MouseEvent } from 'react';
import styles from './bracket.module.css';

/**
 * 細框膠囊按鈕（同 App `Action`）：「圖」「表」「排名」「全螢幕」與組別字母。選中＝底色 text、字色 surface。
 */
export function Action({ label, accessibilityLabel = label, onClick, selected }: {
  label: string;
  accessibilityLabel?: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /** 有值才是可切換的（`aria-pressed`）。 */
  selected?: boolean;
}) {
  return (
    // 名稱和文字一樣就不另外設 aria-label（全站的 `.page button[aria-label]` 會把最小寬度撐到 48）。
    <button type="button" className={styles.action} aria-label={accessibilityLabel === label ? undefined : accessibilityLabel} aria-pressed={selected} onClick={onClick}>
      {label}
    </button>
  );
}
