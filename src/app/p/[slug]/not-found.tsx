import type { Metadata } from 'next';
import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import styles from './not-found.module.css';
import { NotFoundOfflineSnapshot } from './OfflineSnapshot';

export const metadata: Metadata = {
  title: '找不到這場賽事 · 賽事資訊',
  robots: { index: false, follow: false },
};

/**
 * One page for three different misses.
 *
 * A slug that does not exist, a slug that was never published, and a slug that
 * has just been unpublished under a spectator all land here, and the wording
 * must not let anybody tell them apart — "尚未公開" would confirm to whoever
 * guessed a slug that the tournament is real, which is the one fact `is_public
 * = false` is hiding. So this says the link does not work and nothing about why.
 *
 * It also has to read as an answer rather than an error, because the most likely
 * visitor is not an attacker: it is a player who was given the link before the
 * director published it, standing at the venue wondering whether their phone is
 * broken.
 */
export default function PublicBoardNotFound() {
  return (
    <div className={styles.page}>
      <NotFoundOfflineSnapshot />
      <header className={styles.brand}>
        <AppIdentity compact />
      </header>
      <main className={styles.message}>
        {/* eslint-disable-next-line @next/next/no-img-element -- local app artwork is already sized and needs no image optimization. */}
        <img className={styles.productIcon} src="/app-icons/tournament-manager.png" alt="" width={512} height={512} aria-hidden="true" />
        <span className={styles.code}>404</span>
        <h1 className={styles.title}>找不到這場賽事</h1>
        <p className={styles.description}>
          這個連結目前看不到賽況。請向主辦單位確認最新的公開連結。
        </p>
      </main>
      <BrandFooter />
    </div>
  );
}
