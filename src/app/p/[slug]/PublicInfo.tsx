import { Fragment, type ReactNode } from 'react';

import { FormatSummary } from '@/components/FormatSummary';
import { Section } from '@/components/layout';
import type { TournamentSummary } from '@/lib/stages/summary';
import { listTournamentUnits, type TournamentUnits } from '@/lib/tournaments/units';

import { PublicInfoTabs } from './PublicInfoTabs';
import { PublicRoster, type PublicRosterDivisionPill, type PublicRosterTeam } from './PublicRoster';
import styles from './board.module.css';

export interface PublicInfoSummary {
  divisionId: string | null;
  divisionOrder: number | null;
  divisionName: string | null;
  summary: TournamentSummary;
}

export interface PublicInfoProps {
  /** `2026 年 10 月 10 日 – 2026 年 10 月 11 日`, or `日期待定`. */
  dateLabel: string;
  venue: string | null;
  teamCount: number;
  divisionNames: readonly string[];
  summaries: readonly PublicInfoSummary[];
  /** 賽事單位, already in display order (`readTournamentUnits`). */
  units: TournamentUnits;
  /** The selected division's teams (`d`), in roster order. */
  rosterTeams: readonly PublicRosterTeam[];
  rosterDivisionPills: readonly PublicRosterDivisionPill[];
  rosterGroupByDivision: boolean;
  /** #14 the 競賽規程 section, or null when the rules are not public. */
  rules?: ReactNode;
}

/**
 * The 資訊 tab: 隊職員名單, 競賽規程 (#14, when public) and 賽事資訊.
 *
 * 賽事資訊 lists the dates, the venue and the tournament units in the order of
 * `UNIT_CATEGORIES` (指導、主辦、承辦、協辦、贊助); a category left empty is
 * not shown. The format summary stays below it.
 */
export function PublicInfo({
  dateLabel,
  venue,
  teamCount,
  divisionNames,
  summaries,
  units,
  rosterTeams,
  rosterDivisionPills,
  rosterGroupByDivision,
  rules = null,
}: PublicInfoProps) {
  const unitLines = listTournamentUnits(units);

  return (
    <PublicInfoTabs
      roster={
        <section aria-labelledby="public-info-roster">
          <h2 id="public-info-roster" className="sr-only">隊職員名單</h2>
          <PublicRoster teams={rosterTeams} divisionPills={rosterDivisionPills} groupByDivision={rosterGroupByDivision} />
        </section>
      }
      rules={rules}
      event={<>
        <section className={styles.infoCard} aria-labelledby="public-info-event">
          <h2 id="public-info-event" className={styles.infoTitle}>賽事資訊</h2>
          <dl className={styles.infoList}>
            <dt>日期</dt><dd className="tnum">{dateLabel}</dd>
            {venue && <><dt>地點</dt><dd>{venue}</dd></>}
            <dt>隊數</dt><dd className="tnum">{teamCount} 隊</dd>
            {divisionNames.length > 0 && <><dt>組別</dt><dd>{divisionNames.join('、')}</dd></>}
            {unitLines.map((line) => (
              <Fragment key={line.category}>
                <dt>{line.label}</dt><dd>{line.names.join('、')}</dd>
              </Fragment>
            ))}
          </dl>
        </section>

        <Section
          title="賽制摘要"
          description="以下規則依主辦單位的階段設定自動產生，和會場公布的內容相同。"
          className={`board-summary ${styles.summary}`}
        >
          {summaries.map((entry) => (
            <section key={entry.divisionId ?? 'all'} className={styles.summaryDivision}>
              {entry.divisionName !== null && (
                <h3 className={styles.summaryDivisionTitle}>
                  {entry.divisionName}
                </h3>
              )}
              <FormatSummary summary={entry.summary} emptyMessage="主辦單位尚未公布賽制。" />
            </section>
          ))}
        </Section>
      </>}
    />
  );
}
