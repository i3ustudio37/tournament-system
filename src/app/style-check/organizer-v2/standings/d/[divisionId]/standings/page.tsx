import { notFound } from 'next/navigation';
import OrganizerLayout from '@/app/(app)/layout';
import { OrganizerFlowShell } from '@/app/(app)/t/[id]/OrganizerFlowShell';
import styles from '@/app/(app)/t/[id]/OrganizerFlowShell.module.css';
import { DivisionStandingsView } from '@/app/(app)/t/[id]/d/[divisionId]/standings/DivisionStandingsView';
import { AppIdentity } from '@/components/AppIdentity';
import { StatusBadge } from '@/components/StatusBadge';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Icon } from '@/ds';
import { divisions, entries, flow, snapshot, tournament } from '../../../fixture';
import { SpecimenNavigation } from '../../../SpecimenNavigation';

export default async function StandingsSpecimen({ params }: { params: Promise<{ divisionId: string }> }) {
  const { divisionId } = await params;
  const division = divisions.find(division => division.id === divisionId);
  if (!division) notFound();

  return (
    <OrganizerLayout>
      <SpecimenNavigation tournamentId={tournament.id}>
        <OrganizerFlowShell snapshot={flow} header={
          <header className={styles.orgHeader}>
            <AppIdentity compact className={styles.productLink} />
            <div className={styles.identity}>
              <h1 className={styles.name}>{tournament.name}</h1>
              <div className={styles.meta}>
                <span className={styles.metaItem}><Icon name="calendar" size={14} />12/12（六）</span>
                <span className={styles.metaItem}><Icon name="map-pin" size={14} />{tournament.venue}</span>
                <StatusBadge semanticColor status="lifecycle.live" />
              </div>
            </div>
            <div className={styles.account}><ThemeToggle /></div>
          </header>
        }>
          <DivisionStandingsView tieRevision={snapshot.revision} key={division.id} tournament={tournament} division={division} snapshot={snapshot}
            entries={entries.filter(entry => entry.stageId === `${division.id}-rr`)} tieResolutions={[]}
            overrides={[]} overrideAudits={[]} awardSettings={[]} manualRankings={[]} redrawSnapshots={new Map()} />
        </OrganizerFlowShell>
      </SpecimenNavigation>
    </OrganizerLayout>
  );
}
