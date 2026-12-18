'use client';

import { Button, Icon } from '@/ds';

import styles from './rules.module.css';

/**
 * Screen-only bar above the sheet. The download button opens `window.print()`.
 * The way back is a
 * plain `<a>` (full load), so this page's `@page` never lingers on the board.
 */
export function PublicRulesPrintToolbar({ boardHref }: { boardHref: string }) {
  return (
    <div className={`no-print ${styles.toolbar}`}>
      <div>
        <h1>競賽規程</h1>
        <p>按「下載 PDF」後，在列印視窗選「另存為 PDF」即可存成檔案。</p>
      </div>
      <div className={styles.actions}>
        <a href={boardHref} className={styles.back}><Icon name="5071-back" size={18} />回到賽事頁</a>
        <Button type="button" variant="primary" iconLeft="download" onClick={() => window.print()}>下載 PDF</Button>
      </div>
    </div>
  );
}
