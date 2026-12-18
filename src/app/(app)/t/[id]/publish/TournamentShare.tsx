'use client';

import { useId, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { Icon } from '@/ds';
import { shareOrigin } from '@/lib/public/site';
import { publicPath } from '@/lib/tournaments/format';
import { createPublicShare } from '@/lib/tournaments/share';
import { CopyLinkButton } from '../../../CopyLinkButton';
import { PublicQrCode } from '../../../PublicQrCode';
import styles from './share.module.css';

const subscribe = () => () => {};
const clientOrigin = () => shareOrigin(window.location.origin, process.env.NEXT_PUBLIC_DEPLOY_ENV);
const serverOrigin = () => null;

export function TournamentShare({ name, slug, layout = 'publish', codeAction, children }: {
  name: string;
  slug: string;
  layout?: 'publish' | 'dialog';
  codeAction?: ReactNode;
  children?: ReactNode;
}) {
  const origin = useSyncExternalStore(subscribe, clientOrigin, serverOrigin);
  const share = useMemo(() => origin === null ? null : createPublicShare(origin, slug), [origin, slug]);
  const path = publicPath(slug);
  const linkLabel = useId();
  const showLabels = layout === 'dialog';

  return <div className={styles.share} data-share-layout={layout}>
    <div className={styles.fields}>
      <div className={styles.field}>
        {showLabels && <span id={linkLabel} className={styles.label}>公開連結</span>}
        <div className={styles.linkRow}>
          <a href={path} className={styles.link} aria-label={showLabels ? undefined : '公開連結'}
            aria-describedby={showLabels ? linkLabel : undefined} title={share?.url ?? path}>
            <Icon name="link" size={16} />
            <span>{share?.url ?? path}</span>
          </a>
          <CopyLinkButton slug={slug} label={`複製「${name}」的公開連結`} />
        </div>
      </div>
      <div className={styles.codeField}>
        <span className={showLabels ? styles.label : styles.inlineLabel}>賽事代碼</span>
        <div className={styles.codeRow}>
          <code className={styles.code} data-app-code>{slug}</code>
          <CopyLinkButton slug={slug} kind="code" label={`複製「${name}」的賽事代碼`} />
          {codeAction}
        </div>
      </div>
      {children}
    </div>
    <div className={styles.qr}><PublicQrCode name={name} share={share} /></div>
  </div>;
}
