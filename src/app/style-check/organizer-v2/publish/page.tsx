import Link from 'next/link';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Icon } from '@/ds';
import { generateScheduleHref, type OrganizerFlowSnapshot } from '@/lib/organizer-flow';
import type { PublishOverview } from '@/lib/tournaments/publication-overview';
import shellStyles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { PublishSpecimen, PublishSpecimenNavigation } from './PublishSpecimen';

const id = '00000000-0000-4000-8000-000000000495';
const name = '2026 星芽盃';
const divisions = [
  { id: 'open', name: '公開組', teamCount: 32, matchCount: 55 },
  { id: 'all-age', name: '全齡組', teamCount: 32, matchCount: 55 },
  { id: 'u13', name: 'U13', teamCount: 12, matchCount: 19 },
];

export default async function PublishSpecimenPage({ searchParams }: {
  searchParams: Promise<{ state?: string }>;
}) {
  const { state } = await searchParams;
  const isPublished = state === '499';
  const blocked = state === 'blocked';
  const snapshot: OrganizerFlowSnapshot = {
    tournamentId: id, isPublic: isPublished, eventDayCount: 2, courtCount: 8, matchCount: 129, completedMatchCount: 0,
    divisions: divisions.map((division, index) => ({
      ...division, divisionOrder: index + 1, stageCount: 2, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true,
    })),
  };
  const base = `/t/${id}`;
  const overview: PublishOverview = {
    isPublished, bracketHref: generateScheduleHref(id, 1, 'bracket'), publishedAt: isPublished ? '2026-12-01T05:29:00Z' : null,
    publicSlug: 'starfield-2026', divisionCount: 3, matchCount: 129, playableMatchCount: 129,
    eventDateLabel: '12/12（六） – 12/13（日）',
    conflictCount: blocked ? 2 : 0, unplacedMatchCount: 0, scoredMatchCount: 0,
    progress: { total: 129, done: 0, playing: 0, donePercent: 0, playingPercent: 0 },
    divisionMatchCounts: divisions.map((division) => ({ ...division, stageCount: 2, stagesWithMatches: 2 })),
    divisions,
    checklist: {
      ready: !blocked, passed: blocked ? 2 : 3, total: 3,
      items: [
        { key: 'generate-check', label: '賽程排得進', ready: true, detail: '3 個組別的隊伍、賽制、比賽日、場地與時間都已確認', href: `${base}?step=generate`, linkLabel: '回賽程' },
        { key: 'division-matches', label: '每個組別都有賽程', ready: true, detail: '公開組 55 場、全齡組 55 場、U13 19 場', href: generateScheduleHref(id, null, 'table'), linkLabel: '回賽程' },
        { key: 'schedule-conflicts', label: '沒有排程衝突', ready: !blocked,
          detail: blocked ? '有 2 個排程衝突，請先到賽程表調整。' : '手動調整過的場次沒有撞場地或撞隊伍',
          href: generateScheduleHref(id, null, 'table'), linkLabel: '前往賽程表處理' },
      ],
    },
  };

  return <div className={shellStyles.shell}>
    <div className={shellStyles.chrome}>
      <header className={shellStyles.orgHeader}>
        <AppIdentity compact className={shellStyles.productLink} />
        <div className={shellStyles.identity}>
          <div className={shellStyles.name}>{name}</div>
          <div className={shellStyles.meta}>
            <span className={shellStyles.metaItem}><Icon name="calendar" size={14} />12/12（六）、12/13（日）</span>
            <span className={shellStyles.metaItem}><Icon name="users" size={14} />76 隊</span>
            <StatusBadge semanticColor status={isPublished ? 'lifecycle.pub' : 'lifecycle.gen'} />
          </div>
        </div>
        <div className={shellStyles.account}>
          <Link href="/style-check/organizer-v2/home" className={shellStyles.accountLink}><Icon name="arrow-left" size={16} />回賽事列表</Link>
          <ThemeToggle />
          <button type="button" className={shellStyles.signOut}><Icon name="log-out" size={16} />登出</button>
        </div>
      </header>
      <PublishSpecimenNavigation snapshot={snapshot} />
    </div>
    <div className={shellStyles.workspace}><PublishSpecimen key={state} id={id} name={name}
      overview={overview} failDirectory={state === 'directory-error'} /></div>
  </div>;
}
