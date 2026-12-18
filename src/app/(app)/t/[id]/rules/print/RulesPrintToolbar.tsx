'use client';

import Link from 'next/link';

import { Button, Icon } from '@/ds';

import styles from './print.module.css';

/** Screen-only controls for previewing and printing the organizer rules. */
export function RulesPrintToolbar({ tournamentId, draft }: { tournamentId: string; draft: boolean }) {
  return (
    <div className={`no-print ${styles.toolbar}`}>
      <div>
        <h1>競賽規程列印預覽</h1>
        <p>下方是列印出來的樣子（A4 直式，隱藏的章節不會出現）。在列印視窗選「另存為 PDF」即可存成檔案。</p>
        {draft && <p className={styles.draft}>草稿（未公開）</p>}
      </div>
      <div className={styles.actions}>
        <Link href={`/t/${tournamentId}/rules`} className={styles.back}><Icon name="arrow-left" size={16} />返回編輯</Link>
        <Button type="button" variant="primary" iconLeft="printer" onClick={() => window.print()}>列印／另存 PDF</Button>
      </div>
    </div>
  );
}
