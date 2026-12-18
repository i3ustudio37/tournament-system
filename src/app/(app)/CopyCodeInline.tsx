'use client';

import { Icon } from '@/ds';
import { useCopyFeedback } from './useCopyFeedback';
import feedback from './feedback.module.css';
import styles from './TournamentList.module.css';

export function CopyCodeInline({ slug, name }: { slug: string; name: string }) {
  const { result, copy } = useCopyFeedback();

  return <>
    <button type="button" className={styles.code} title={slug}
      aria-label={`複製「${name}」的賽事代碼`} onClick={() => copy(slug)}>
      <Icon key={result} className={result === 'copied' ? feedback.copySuccess : undefined} name={result === 'copied' ? 'check' : 'copy'} size={14} />
      <span>{slug}</span>
    </button>
    <span role="status" aria-live="polite" className={styles.codeFeedback}>
      {result === 'copied' && '已複製到剪貼簿'}
      {result === 'failed' && '無法複製，請手動選取代碼'}
    </span>
  </>;
}
