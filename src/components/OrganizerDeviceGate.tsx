import type { ReactNode } from 'react';
import { Icon } from '@/ds';
import { BrandFooter } from './AppIdentity';
import styles from './OrganizerDeviceGate.module.css';

/** Presentation only. Every protected page/action still verifies its owner.
 * CSS keeps drafts mounted when a tablet rotates and blocks controls before JS loads.
 * Dialogs must stay inside this tree (ProductDialog already does).
 */
export function OrganizerDeviceGate({ children, minWidth = 1024 }: { children: ReactNode; minWidth?: 744 | 1024 }) {
  return <>
    <div className={`${styles.notice} ${minWidth === 744 ? styles.narrowNotice : ''}`} data-organizer-notice>
      <header className={styles.header}>
        <div className={styles.identity}>
          {/* eslint-disable-next-line @next/next/no-img-element -- local app artwork is already sized and needs no image optimization. */}
          <img className={styles.productIcon} src="/app-icons/tournament-manager.png" alt="" width={512} height={512} aria-hidden="true" />
          <span className={styles.productName}>賽事資訊</span>
        </div>
      </header>
      <main className={styles.message}>
        <div className={styles.copy}>
          <Icon name="monitor" className={styles.deviceIcon} />
          <h1>請改用電腦</h1>
          <p>主辦者工作區需要至少 {minWidth}px 寬的視窗，才能完整顯示賽程、對戰圖與記分台。請改用電腦開啟，或把瀏覽器視窗拉寬。</p>
          <span className={styles.hint}>需要至少 {minWidth}px 寬的視窗</span>
        </div>
        <section className={styles.publicHelp} aria-labelledby="device-gate-public-title">
          <h2 id="device-gate-public-title">要在手機上看比賽？</h2>
          <p>觀眾用的公開頁可以在手機和平板上使用，不需要登入。賽事發布後，主辦者可在電腦上的「發布」頁複製公開連結或顯示 QR code，分享給隊伍與觀眾。觀看賽況請開啟主辦分享的公開連結。</p>
        </section>
      </main>
      <BrandFooter className={styles.footer} />
    </div>
    <div className={`${styles.workspace} ${minWidth === 744 ? styles.narrowWorkspace : ''}`} data-organizer-workspace>{children}</div>
  </>;
}
