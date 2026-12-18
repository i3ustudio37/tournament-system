import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import styles from '../not-found.module.css';

export default function IntroNotFound() {
  return <div className={styles.page}>
    <header className={styles.brand}><AppIdentity compact /></header>
    <main className={styles.message}>
      {/* eslint-disable-next-line @next/next/no-img-element -- shared, pre-sized local artwork. */}
      <img className={styles.productIcon} src="/app-icons/tournament-manager.png" alt="" width={512} height={512} />
      <span className={styles.code}>404</span>
      <h1 className={styles.title}>找不到這場賽事</h1>
      <p className={styles.description}>這個連結目前無法開啟。請向主辦單位確認最新的公開連結。</p>
    </main>
    <BrandFooter />
  </div>;
}
