import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect, unstable_rethrow } from 'next/navigation';
import { Button, Icon } from '@/ds';
import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import { Skeleton } from '@/components/Skeleton';
import { ThemeToggle } from '@/components/ThemeToggle';
import { getCurrentUser } from '@/lib/supabase/auth';
import { listTournaments } from '@/lib/tournaments/queries';
import { taipeiToday } from '@/lib/tournaments/status';
import { signOut } from './login/actions';
import { RecoveryRedirect } from './login/RecoveryRedirect';
import { TournamentList } from './(app)/TournamentRow';
import listStyles from './(app)/TournamentList.module.css';
import { ViewerServiceWorker } from './_viewer/ViewerServiceWorker';
import { WatchPanel } from './_home/WatchPanel';
import { homeTabFor } from '@/lib/public/home-tabs';
import styles from './_home/home.module.css';

export const metadata: Metadata = { title: '賽事資訊' };
export const dynamic = 'force-dynamic';

/**
 * 網站首頁 `/`（#122、#452）。
 *
 * - 未登入：只有觀看賽事（沒有分頁列）；代碼卡下方小字「主辦方登入」連到 `/login`，
 *   舊書籤 `/?tab=login` 也導到 `/login`。
 * - 已登入：預設我的賽事；頁首小字連到觀看賽事。
 *
 * 分頁放在網址 `?tab=`，可書籤。這裡只決定「顯示哪一頁」：我的賽事的資料仍由
 * `listTournaments(user.id)` 依登入者讀取，建立／刪除等 action 各自 `requireUser()`，
 * 不靠這頁或 proxy 的路由規則（見 `src/proxy.ts`）。
 */
export default async function HomePage({ searchParams }: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const [{ tab: rawTab }, user] = await Promise.all([searchParams, getCurrentUser()]);
  if (user === null && (Array.isArray(rawTab) ? rawTab[0] : rawTab) === 'login') redirect('/login');
  const tab = homeTabFor(rawTab, user !== null);

  return <div className={styles.shell}>
    {/* 重設密碼信可能落在 `/#…type=recovery`：任何分頁、任何登入狀態都要接手並清掉網址上的 token。 */}
    <RecoveryRedirect />
    <header className={tab === 'mine' ? `${styles.header} ${listStyles.organizerHeader}` : styles.header}>
      <AppIdentity compact className={styles.identity} productName="賽事資訊" />
      <div className={styles.headerActions}>
        {user !== null && tab === 'watch' && <>
          <span className={styles.account} title={user.email}>{user.email}</span>
        </>}
        {tab === 'mine' && <Link className={listStyles.watchLink} href="/?tab=watch">觀看賽事</Link>}
        <ThemeToggle />
        {tab === 'watch' && user !== null && <Link className={styles.textButton} href="/">我的賽事</Link>}
        {user !== null && <form action={signOut}>
          <Button type="submit" variant="secondary" size={tab === 'mine' ? 'md' : 'sm'} iconLeft="log-out">登出</Button>
        </form>}
      </div>
    </header>
    <main className={tab === 'mine' ? listStyles.page : styles.watchMain}>
      {tab === 'watch' && <><ViewerServiceWorker /><WatchPanel signedIn={user !== null} /></>}
      {tab === 'mine' && user !== null && <>
        <p className={styles.desktopOnly}>
          <Icon name="monitor" size={18} />
          主辦方工作區需要至少 1024px 寬的視窗，請改用電腦開啟賽事。
        </p>
        <div className={styles.organizerOnly}>
          <Suspense fallback={<TournamentListLoading />}>
            <TournamentListContent ownerId={user.id} />
          </Suspense>
        </div>
      </>}
    </main>
    <BrandFooter className={styles.footer} />
  </div>;
}

async function TournamentListContent({ ownerId }: { ownerId: string }) {
  // Send one Taiwan calendar day to the client so SSR and hydration use identical bounds.
  const today = taipeiToday(new Date());
  let tournaments;
  try {
    tournaments = await listTournaments(ownerId, true);
  } catch (error) {
    unstable_rethrow(error);
    return <TournamentList tournaments={[]} today={today} failed />;
  }
  return <TournamentList tournaments={tournaments} today={today} />;
}

function TournamentListLoading() {
  return <>
    <div className={listStyles.heading}>
      <h1>我的賽事</h1>
    </div>
    <div className={listStyles.loading} aria-busy="true" aria-label="賽事列表載入中">
      {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} height="var(--space-20)" />)}
      <span role="status">載入中…</span>
    </div>
  </>;
}
