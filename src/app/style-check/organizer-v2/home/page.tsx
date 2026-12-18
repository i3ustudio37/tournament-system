import Link from 'next/link';
import { AppIdentity, BrandFooter } from '@/components/AppIdentity';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Button } from '@/ds';
import { TournamentList } from '@/app/(app)/TournamentRow';
import listStyles from '@/app/(app)/TournamentList.module.css';
import homeStyles from '@/app/_home/home.module.css';
import type { TournamentSummary } from '@/lib/tournaments/queries';
import { organizerListProgress } from '@/lib/tournaments/organizer-list';
import type { OrganizerFlowSnapshot } from '@/lib/organizer-flow';

const draft: OrganizerFlowSnapshot = {
  tournamentId: 'moon', isPublic: false, eventDayCount: 2, courtCount: 8, matchCount: 0, completedMatchCount: 0,
  divisions: [{
    id: 'open', name: '公開組', divisionOrder: 1, resourcesReady: true,
    rosterConfirmed: true, teamCount: 76, stageCount: 0, matchCount: 0, completedMatchCount: 0,
  }],
};

const tournaments: TournamentSummary[] = [
  { id: 'moon', name: '2026 星芽盃', eventDate: '2026-12-12', eventEndDate: '2026-12-13', venue: '○○運動公園滾球場', publicSlug: 'starfield-2026', isPublic: false, createdAt: '', teamCount: 76, setupProgress: organizerListProgress(draft) },
  { id: 'winter', name: '2026 冬季邀請賽', eventDate: '2026-12-20', eventEndDate: '2026-12-20', venue: '市立滾球場', publicSlug: 'winter-2026', isPublic: true, createdAt: '', teamCount: 24 },
  { id: 'spring', name: '2026 新春盃', eventDate: null, eventEndDate: null, venue: null, publicSlug: 'spring-2027', isPublic: false, createdAt: '', teamCount: 0,
    setupProgress: organizerListProgress({ ...draft, tournamentId: 'spring', divisions: [] }) },
  { id: 'autumn', name: '2026 秋季聯賽', eventDate: '2026-10-17', eventEndDate: '2026-10-18', venue: '市立滾球場', publicSlug: 'autumn-2026', isPublic: true, createdAt: '', teamCount: 40 },
];

export default async function OrganizerHomeSpecimenPage({ searchParams }: {
  searchParams: Promise<{ state?: string }>;
}) {
  const { state } = await searchParams;
  return <div className={homeStyles.shell}>
    <header className={`${homeStyles.header} ${listStyles.organizerHeader}`}>
      <AppIdentity compact className={homeStyles.identity} productName="賽事資訊" />
      <div className={homeStyles.headerActions}>
        <Link className={listStyles.watchLink} href="/?tab=watch">觀看賽事</Link>
        <ThemeToggle />
        <Button type="button" variant="secondary" size="md" iconLeft="log-out">登出</Button>
      </div>
    </header>
    <main className={listStyles.page}>
      <TournamentList tournaments={tournaments} today="2026-12-12" initialFilter="all"
        initialShareId={state === '500' ? 'winter' : undefined} specimen />
    </main>
    <BrandFooter className={homeStyles.footer} />
  </div>;
}
