'use client';

/**
 * Copies the absolute public URL to the clipboard — or, with `kind="code"`, the
 * bare slug, which the participant app accepts as its 賽事代碼.
 *
 * Production links use the canonical domain; local and preview links use
 * the current origin, read at click time.
 *
 * `navigator.clipboard` is unavailable on an insecure origin and can be refused
 * by permission, so the failure path says so and leaves the link visible beside
 * this button to be copied by hand.
 */

import { shareOrigin } from '@/lib/public/site';
import { Button } from '@/ds';
import { absolutePublicUrl } from '@/lib/tournaments/format';
import { useCopyFeedback } from './useCopyFeedback';
import styles from './ShareControls.module.css';

export function CopyLinkButton({ slug, label, prominent = false, kind = 'link' }: {
  slug: string;
  label: string;
  prominent?: boolean;
  /** `code` copies the slug itself instead of the URL built from it. */
  kind?: 'link' | 'code';
}) {
  const { result, copy } = useCopyFeedback();

  return (
    <>
      <Button
        type="button"
        variant={prominent ? 'primary' : 'secondary'}
        size="sm"
        iconLeft={result === 'copied' ? 'check' : 'copy'}
        onClick={() => copy(kind === 'code' ? slug : absolutePublicUrl(shareOrigin(window.location.origin, process.env.NEXT_PUBLIC_DEPLOY_ENV), slug))}
        aria-label={label}
        className={styles.shareButton}
      >
        {result === 'copied' ? <span className={styles.copySuccess}>已複製</span> : kind === 'code' ? '複製代碼' : '複製連結'}
      </Button>

      {/*
        Announced rather than only shown — the button keeps focus, so its label
        change is the only other signal and screen readers do not reliably
        report it.
      */}
      <span role="status" aria-live="polite" className={`${styles.copyFeedback} ${result === 'failed' ? styles.copyError : ''}`}>
        {result === 'copied' && '已複製到剪貼簿'}
        {result === 'failed' && (kind === 'code' ? '無法複製，請手動選取代碼' : '無法複製，請手動選取上方連結')}
      </span>
    </>
  );
}
