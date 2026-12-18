'use client';

import { useState } from 'react';
import { shareOrigin } from '@/lib/public/site';
import { Button } from '@/ds';
import { ProductDialog as Dialog } from '@/components/ProductDialog';
import { Skeleton } from '@/components/Skeleton';

import { createPublicShare } from '@/lib/tournaments/share';
import type { PublicShare } from '@/lib/tournaments/share';
import styles from './ShareControls.module.css';

function downloadSvg(share: PublicShare) {
  const href = URL.createObjectURL(
    new Blob([share.svg], { type: 'image/svg+xml;charset=utf-8' }),
  );
  const anchor = document.createElement('a');

  anchor.href = href;
  anchor.download = share.downloadName;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 0);
}

export function PublicQrCode({ name, share, variant = 'panel', posterLabel = '公開連結 QR code' }: {
  name: string;
  share: PublicShare | null;
  /** `poster` is the bare code for the A4 sheet: no frame, caption or download button. */
  variant?: 'panel' | 'poster';
  posterLabel?: string;
}) {
  if (variant === 'poster') {
    return <figure className={styles.posterQr} aria-label={posterLabel} aria-busy={share === null}>
      {share
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={share.downloadHref} alt={`${name}${posterLabel}`} width={420} height={420} />
        : <Skeleton width="100%" height="100%" />}
    </figure>;
  }
  return <section className={styles.qrPanel} aria-label="公開連結 QR code" aria-busy={share === null}>
    {share ? <figure className={styles.inlineQrFigure}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={share.downloadHref} alt={`${name}公開連結 QR code`} width={420} height={420} className={styles.qrImage} />
      <figcaption>掃描開啟公開頁</figcaption>
    </figure> : <><Skeleton width="calc(var(--space-24) * 2)" height="calc(var(--space-24) * 2)" /><span role="status">正在準備 QR code…</span></>}
    <Button type="button" variant="secondary" size="sm" iconLeft="download" disabled={share === null}
      onClick={() => { if (share) downloadSvg(share); }} data-download-name={share?.downloadName}>下載 QR code</Button>
  </section>;
}

export function PublicQrDialog({
  name,
  onClose,
  open,
  share,
}: {
  name: string;
  onClose: () => void;
  open: boolean;
  share: PublicShare;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        <span className={styles.qrDialogTitle}>
          <span className={styles.dialogTitle}>{name}公開連結 QR Code</span>
          <span className={styles.qrDialogSubtitle}>
            讓觀眾使用手機相機掃描，或下載 SVG 列印張貼。
          </span>
        </span>
      }
      width={440}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            關閉
          </Button>
          <Button
            type="button"
            variant="primary"
            iconLeft="download"
            onClick={() => downloadSvg(share)}
            data-download-name={share.downloadName}
          >
            下載 SVG
          </Button>
        </>
      }
    >
      <figure className={styles.qrFigure}>
        {/* SVG stays an image rather than injected markup; the same bytes are downloaded below. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={share.downloadHref}
          alt={`${name}公開連結 QR Code`}
          width={420}
          height={420}
          className={styles.qrImage}
        />
      </figure>
      <div className={styles.qrLinkRow}>
        <code className={styles.qrUrl}>{share.url}</code>
      </div>
    </Dialog>
  );
}

export function PublicQrCodeButton({ name, slug }: { name: string; slug: string }) {
  const [share, setShare] = useState<PublicShare | null>(null);

  function openDialog() {
    setShare(createPublicShare(shareOrigin(window.location.origin, process.env.NEXT_PUBLIC_DEPLOY_ENV), slug));
  }

  function closeDialog() {
    setShare(null);
  }

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        iconLeft="qr-code"
        onClick={openDialog}
        className={styles.shareButton}
      >
        顯示 QR Code
      </Button>
      {share ? (
        <PublicQrDialog
          name={name}
          open
          share={share}
          onClose={closeDialog}
        />
      ) : null}
    </>
  );
}
