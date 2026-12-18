'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { shareOrigin } from '@/lib/public/site';
import { Icon } from '@/ds';
import { publicPath } from '@/lib/tournaments/format';
import { createPublicShare } from '@/lib/tournaments/share';

import { CopyLinkButton } from './CopyLinkButton';
import { PublicQrCode, PublicQrCodeButton } from './PublicQrCode';
import styles from './ShareControls.module.css';

const subscribe = () => () => {};
const getOrigin = () => shareOrigin(window.location.origin, process.env.NEXT_PUBLIC_DEPLOY_ENV);
const getServerOrigin = () => null;

export function PublishShareActions({
  isPublic,
  name,
  slug,
  expanded = false,
  previewHref,
  codeAction,
}: {
  isPublic: boolean;
  name: string;
  slug: string;
  expanded?: boolean;
  previewHref?: string;
  /** Expanded only: placed after the code's copy button (the publish page's 修改). */
  codeAction?: ReactNode;
}) {
  const origin = useSyncExternalStore(subscribe, getOrigin, getServerOrigin);
  if (!isPublic) return null;

  const path = publicPath(slug);

  if (expanded) {
    const share = origin === null ? null : createPublicShare(origin, slug);
    return <div className={styles.expandedShare}>
      <div className={styles.linkPanel}>
        <div className={styles.expandedLinkRow}>
          <a href={path} className={styles.linkField} aria-label="公開連結"><Icon name="link" size={16} /><span>{share?.url ?? path}</span></a>
          <CopyLinkButton slug={slug} label={`複製「${name}」的公開連結`} />
        </div>
        <div className={styles.appCodeRow}>
          <span className={styles.appCodeLabel}>賽事代碼：</span>
          <code className={styles.appCode} data-app-code>{slug}</code>
          <CopyLinkButton slug={slug} kind="code" label={`複製「${name}」的賽事代碼`} />
          {codeAction}
        </div>
        <div className={styles.linkActions}>
          {previewHref && <Link href={previewHref} className={styles.previewLink}><Icon name="eye" size={16} />前往公開頁預覽</Link>}
        </div>
      </div>
      <PublicQrCode name={name} share={share} />
    </div>;
  }

  return (
    <div className={styles.shareActions}>
      <a
        href={path}
        className={styles.publicUrl}
      >
        {path}
      </a>
      <CopyLinkButton slug={slug} label={`複製「${name}」的公開連結`} />
      <PublicQrCodeButton name={name} slug={slug} />
    </div>
  );
}
