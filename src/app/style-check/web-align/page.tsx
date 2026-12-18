import { notFound } from 'next/navigation';
import { Page } from '@/components/layout';
import { PhoneBoard } from '@/app/p/[slug]/phone/PhoneBoard';
import { PhoneLiveProvider } from '@/app/p/[slug]/phone/live-context';
import { BoardRefresh } from '@/app/p/[slug]/BoardRefresh';
import type { PublicBoardView } from '@/lib/public/board';
import styles from '@/app/p/[slug]/phone/phone.module.css';
import boardStyles from '@/app/p/[slug]/board.module.css';
import { alignmentFixture } from './fixture';
import './fixture.css';
import { HomeFixture } from './HomeFixture';
import homeStyles from '@/app/_home/home.module.css';

export default async function AlignmentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (process.env.NODE_ENV === 'production') notFound();
  const query = await searchParams;
  const snapshot = alignmentFixture();
  if (query.view === 'home') return <main className={homeStyles.main} data-web-align-fixture><HomeFixture snapshot={snapshot} /></main>;
  const views: PublicBoardView[] = ['now', 'schedule', 'bracket', 'standings', 'info'];
  const view = views.find((v) => v === query.view) ?? 'schedule';
  const divisionId = snapshot.schedule.divisions.find((d) => String(d.divisionOrder) === query.d)?.id ?? null;
  const href = (v: string, d?: number) => `/style-check/web-align?view=${v}${d ? `&d=${d}` : ''}`;
  const hrefs = Object.fromEntries(views.map(v => [v, href(v)])) as Record<PublicBoardView, string>;
  const chips = { all: href(view), divisions: Object.fromEntries(snapshot.schedule.divisions.map(d => [d.id, href(view, d.divisionOrder)])) };
  return <Page className={`public-board ${boardStyles.board} ${styles.on}`} data-phone-shell data-web-align-fixture data-viewer-content>
    <PhoneLiveProvider><span hidden><BoardRefresh /></span><PhoneBoard snapshot={snapshot} view={view} hrefs={hrefs} divisionId={divisionId} divisionHrefs={chips} bracketDivisionHrefs={chips} infoDivisionHrefs={chips} /></PhoneLiveProvider>
  </Page>;
}
