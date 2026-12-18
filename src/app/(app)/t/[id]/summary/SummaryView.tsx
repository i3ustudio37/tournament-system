import type { TournamentRenderSnapshot } from '@/lib/organizer-flow-data';
import Link from 'next/link';
import { EmptyState } from '@/components/EmptyState';

import { FormatSummary } from '@/components/FormatSummary';
import { Page, Section, Stack } from '@/components/layout';
import { formatClock } from '@/lib/stages/config';
import { buildDivisionSummaries, buildTournamentSummary, summaryForWeb } from '@/lib/stages/summary';
import { formatEventDate } from '@/lib/tournaments/format';

import { PrintButton } from './PrintButton';
import { SummaryPrint } from './SummaryPrint';
import styles from './summary.module.css';

type SummarySnapshot = Pick<TournamentRenderSnapshot, 'schedule' | 'stages'> & {
  tournament: Pick<TournamentRenderSnapshot['tournament'], 'id' | 'name' | 'teamCount'>;
  teams: readonly Pick<TournamentRenderSnapshot['teams'][number], 'divisionId'>[];
};

export function SummaryView({ renderSnapshot }: { renderSnapshot: SummarySnapshot }) {
  const { tournament, stages, schedule, teams } = renderSnapshot;
  const divisionSummaries = buildDivisionSummaries(schedule.divisions, stages);
  const openingHours = schedule.days.length === 0
    ? '未設定'
    : schedule.days.map((day) => {
        const end = day.endMinute === 24 * 60 ? '24:00' : formatClock(day.endMinute);
        return `第 ${day.dayOrder} 天 ${formatClock(day.startMinute)}–${end}`;
      }).join('、');

  const firstDay = schedule.days[0];
  const firstDayLabel = firstDay ? `比賽日 · 首日 ${formatEventDate(firstDay.date)} ${formatClock(firstDay.startMinute)}` : '比賽日 · 首日尚未設定';

  return (
    <Page className={`summary-page ${styles.page}`}>
      <header className={styles.toolbar}>
        <div><h1 className={styles.title}>賽制摘要</h1></div>
        <PrintButton />
      </header>

      <div aria-label="賽事概況">
        <Stack direction="row" gap={3} wrap className={styles.stats}>
          <div className={styles.stat}>
            <span className={styles.statValue}>{schedule.days.length}</span>
            <span className={styles.statUnit}>天</span>
            <span className={styles.statLabel}>{firstDayLabel}</span>
          </div>
          <div className={styles.stat}>
            <span className={styles.statValue}>{schedule.courts.length}</span>
            <span className={styles.statUnit}>面</span>
            <span className={styles.statLabel}>場地</span>
          </div>
          <div className={styles.stat}>
            <span className={styles.statValue}>{divisionSummaries.length}</span>
            <span className={styles.statUnit}>組</span>
            <span className={styles.statLabel}>組別</span>
          </div>
          <div className={styles.stat}>
            <span className={styles.statValue}>{tournament.teamCount}</span>
            <span className={styles.statUnit}>隊</span>
            <span className={styles.statLabel}>隊伍</span>
          </div>
        </Stack>
        <p className={styles.openingHours}>{openingHours}</p>
      </div>

      {stages.length === 0 ? (
        <div className={styles.emptyState}><EmptyState icon="file-text" title="尚無階段" body="各組別設定階段規劃後，這裡會列出每個組別的階段與規則摘要。" action={<Link href={`/t/${tournament.id}/stages`}>前往賽制</Link>} /></div>
      ) : divisionSummaries.length === 0 ? (
        <Section title="賽制階段" className={styles.summaryContent}>
          <FormatSummary
            summary={summaryForWeb(buildTournamentSummary(stages))}
            stageRecords={stages}
            emptyMessage="尚未設定任何賽制階段。到「賽制」新增階段之後，這裡就會列出每個階段的規則。"
          />
        </Section>
      ) : (
        <Stack gap={10} className={styles.summaryList}>
          {divisionSummaries.map((summary) => (
            <section key={summary.divisionId} className={styles.summaryContent}>
              <header className={styles.divisionHeader}>
                <h2>組別 {summary.divisionOrder} · {summary.divisionName}</h2>
                <span className={styles.divisionCount}>{teams.filter((team) => team.divisionId === summary.divisionId).length} 隊 · {summary.stages.length} 個階段</span>
              </header>
              <FormatSummary
                summary={summaryForWeb(summary)}
                stageRecords={stages}
                emptyMessage="這個組別尚未設定任何賽制階段。到「賽制」新增階段之後，這裡就會列出規則。"
              />
            </section>
          ))}
        </Stack>
      )}
      <SummaryPrint
        eventName={tournament.name}
        overview={{ schedule, teamCount: tournament.teamCount, divisionCount: divisionSummaries.length }}
        divisions={divisionSummaries.length > 0
          ? divisionSummaries.map(({ divisionId, divisionName, divisionOrder }) => ({
            id: divisionId,
            title: `組別 ${divisionOrder} · ${divisionName}`,
            teamCount: teams.filter((team) => team.divisionId === divisionId).length,
            records: stages.filter((stage) => stage.divisionId === divisionId),
          }))
          : [{ id: tournament.id, title: '', teamCount: tournament.teamCount, records: stages }]}
      />
    </Page>
  );
}
