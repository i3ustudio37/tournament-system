'use client';

import Link from 'next/link';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { PublicQrCode } from '@/app/(app)/PublicQrCode';
import { deployment } from '@/lib/deployment';
import { shareOrigin } from '@/lib/public/site';
import { Button, Icon } from '@/ds';
import { displayUrl } from '@/lib/tournaments/publication-stats';
import { createAppStoreShare, createPublicShare } from '@/lib/tournaments/share';

import styles from './poster.module.css';

const subscribe = () => () => {};
const getOrigin = () => shareOrigin(window.location.origin, process.env.NEXT_PUBLIC_DEPLOY_ENV);
const getServerOrigin = () => null;
const appStoreShare = createAppStoreShare();

// A4 content width, with the QR column, column gap and code frame subtracted for the code.
const paperTitleWidth = 174 * 96 / 25.4;
const paperCodeWidth = (174 - 43 - 6 - 6 - 0.8) * 96 / 25.4;

function fitLine(line: HTMLElement | null, minimumPt: number, printWidth?: number) {
  const text = line?.firstElementChild;
  if (!(text instanceof HTMLElement) || !line) return;
  const available = printWidth ?? line.getBoundingClientRect().width;
  if (available <= 0) return;
  text.style.removeProperty('font-size');
  text.style.removeProperty('transform');
  text.removeAttribute('data-compressed');
  const width = () => text.getBoundingClientRect().width;
  if (width() <= available) return;

  const setSize = (size: number) => { text.style.fontSize = `${size}px`; };
  let max = parseFloat(getComputedStyle(line).fontSize);
  let min = minimumPt * 96 / 72;
  setSize(min);
  const minimumWidth = width();
  if (minimumWidth > available) {
    // Long legal names can exceed even the minimum. Keep all characters on the paper.
    text.style.transform = `scaleX(${available / minimumWidth})`;
    text.setAttribute('data-compressed', '');
    return;
  }
  for (let pass = 0; pass < 8; pass++) {
    const size = (min + max) / 2;
    setSize(size);
    if (width() <= available) min = size;
    else max = size;
  }
  setSize(min);
}

/** A4 venue poster with the public board and participant App QR codes. */
export function PosterSheet({ tournamentId, name, slug, subtitle }: {
  tournamentId: string;
  name: string;
  slug: string;
  subtitle: string;
}) {
  const origin = useSyncExternalStore(subscribe, getOrigin, getServerOrigin);
  const share = origin === null ? null : createPublicShare(origin, slug);
  const url = share ? displayUrl(share.url) : ' ';
  const title = useRef<HTMLHeadingElement>(null);
  const code = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    function fit() {
      fitLine(title.current, 20);
      fitLine(code.current, 8);
    }
    function fitPrint() {
      fitLine(title.current, 20, paperTitleWidth);
      fitLine(code.current, 8, paperCodeWidth);
    }
    let mounted = true;
    fit();
    void document.fonts?.ready.then(() => { if (mounted) fit(); });
    window.addEventListener('resize', fit);
    window.addEventListener('beforeprint', fitPrint);
    window.addEventListener('afterprint', fit);
    return () => {
      mounted = false;
      window.removeEventListener('resize', fit);
      window.removeEventListener('beforeprint', fitPrint);
      window.removeEventListener('afterprint', fit);
    };
  }, [name, slug]);

  return <div className={styles.page} data-poster-page>
    <div className={`no-print ${styles.toolbar}`}>
      <div>
        <h1>QR 海報</h1>
        <p>下方就是列印出來的樣子（A4 直式）。</p>
      </div>
      <div className={styles.toolbarActions}>
        <Link href={`/t/${tournamentId}/publish`} className={styles.back}><Icon name="arrow-left" size={16} />返回發布</Link>
        <Button type="button" variant="primary" iconLeft="printer" onClick={() => window.print()}>列印海報</Button>
      </div>
    </div>
    <section className={styles.sheet} aria-label="QR 海報預覽">
      <div className={styles.bar} aria-hidden="true" />
      <div className={styles.heading}>
        <h2 className={styles.title} ref={title}><span className={styles.lineText}>{name}</span></h2>
        {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      </div>
      <div className={styles.mainScan}>
        <p className={styles.mainLabel}>掃描看賽程與成績</p>
        <div className={styles.qr}><PublicQrCode name={name} share={share} variant="poster" /></div>
      </div>
      <div className={styles.fallback}>
        <span>掃不到時，請輸入網址</span>
        <span className={styles.url}>{url}</span>
      </div>
      {appStoreShare && <section className={styles.appStrip} aria-label="下載 App">
        <div className={styles.appScan}>
          <p>掃描下載 App</p>
          <div className={`${styles.qr} ${styles.appQr}`}>
            <PublicQrCode name={deployment.appName} share={appStoreShare} variant="poster" posterLabel="下載 App QR code" />
          </div>
        </div>
        <div className={styles.appDetails}>
          <h3>下載 App，比賽通知不漏接</h3>
          <p>關注隊伍，開賽、比分即時推播</p>
          <p>App Store 搜尋「{deployment.appName}」，開啟後輸入下方賽事代碼，或在 App「新增賽事」點「QR Code」掃描上方賽事 QR code。</p>
          <div className={styles.appCode}>
            <span>賽事代碼</span>
            <code className={styles.appCodeValue} ref={code} data-app-code><span className={styles.lineText}>{slug}</span></code>
          </div>
          <p className={styles.devices}>iPhone／iPad 適用，Android 請掃上方 QR 用網頁看</p>
        </div>
      </section>}
    </section>
  </div>;
}
