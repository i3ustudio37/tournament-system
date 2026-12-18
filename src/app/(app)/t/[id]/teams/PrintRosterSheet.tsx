'use client';

import { useRef, useState, type ReactNode } from 'react';
import { PrintPage } from '@/ds';
import { rangeText } from '@/lib/print/page-range';
import { PrintDocument, usePrintMeasurement } from '@/lib/print/PrintDocument';
import { truncateTeamName } from '@/lib/print/team-name';
import { TEAM_STAFF_LABELS_DISPLAY, teamMembers } from '@/lib/teams/staff';
import type { EditableTeam } from './TeamDialog';
import styles from './teams.module.css';

const staffFields = ['leader', 'manager', 'coach'] as const;

function rosterValue(value: string | null) {
  const text = value?.trim();
  return text === '無' ? undefined : text;
}

function RosterList({ teams, showSeeds }: { teams: readonly EditableTeam[]; showSeeds: boolean }) {
  return <ol className={styles.printRosterList}>
    {teams.map(team => {
      const name = (team.name.match(/\p{Script=Han}/gu)?.length ?? 0) > 10
        ? truncateTeamName(team.name)
        : team.name;
      const org = rosterValue(team.org);
      const staff = staffFields.flatMap(field => {
        const value = rosterValue(team[field]);
        return value ? [{ field, value }] : [];
      });
      return <li key={team.id} className={styles.printRosterTeam} data-print-roster-team={team.id}>
        <div className={styles.printRosterNumber}>
          {team.teamNo}
          {showSeeds && team.seed !== null && <span className={styles.printRosterSeed}>種子 {team.seed}</span>}
        </div>
        <div className={styles.printRosterFirstLine}>
          <span className={styles.printRosterName}>{name}</span>
          <div className={styles.printRosterMembers}>
            {teamMembers(team).map((member, index) => {
              const value = rosterValue(member);
              return value ? <span key={index}>{value}</span> : null;
            })}
          </div>
        </div>
        {(org || staff.length > 0) && <div className={styles.printRosterMeta}>
          {org && <span className={styles.printRosterUnit}>{org}</span>}
          {staff.map(({ field, value }) => <span className={styles.printRosterStaff} key={field}>
            <span>{TEAM_STAFF_LABELS_DISPLAY[field]}</span><span>{value}</span>
          </span>)}
        </div>}
      </li>;
    })}
  </ol>;
}

function RosterMeasurement({ read, children }: {
  read: Parameters<typeof usePrintMeasurement>[0];
  children: ReactNode;
}) {
  usePrintMeasurement(read);
  return children;
}

export function PrintRosterSheet({ tournamentName, divisionName, teams }: {
  tournamentName: string;
  divisionName: string;
  teams: readonly EditableTeam[];
}) {
  const probe = useRef<HTMLDivElement>(null);
  const [measuredPages, setMeasuredPages] = useState<EditableTeam[][]>();
  const orderedTeams = [...teams].sort((a, b) => a.teamNo - b.teamNo);
  const showSeeds = orderedTeams.some(team => team.seed !== null);
  const pageProps = {
    eventName: tournamentName,
    documentName: `隊伍名單 · ${divisionName}`,
    detail: `${teams.length} 隊 · 依編號排序`,
    className: styles.printRosterPage,
    repeatEventName: true,
  };

  const measure = () => {
    const container = probe.current;
    if (!container) return;
    const [first, continuation] = Array.from(container.querySelectorAll('[data-roster-budget]'),
      element => element.getBoundingClientRect().height);
    if (!first || !continuation) return;

    const pages: EditableTeam[][] = [];
    let page: EditableTeam[] = [];
    let used = 0;
    const rows = container.querySelectorAll<HTMLElement>('[data-print-roster-team]');
    for (const [index, row] of Array.from(rows).entries()) {
      const height = row.getBoundingClientRect().height;
      if (page.length && used + height > (pages.length ? continuation : first)) {
        pages.push(page);
        page = [];
        used = 0;
      }
      // The divider only appears between teams on the same page.
      used += page.length ? height : height - row.clientTop;
      page.push(orderedTeams[index]);
    }
    pages.push(page);
    return () => setMeasuredPages(pages);
  };

  return <PrintDocument measure={
    <RosterMeasurement read={measure}>
      <div className={styles.printRosterProbe} ref={probe}>
        <PrintPage {...pageProps}>
          <div className={styles.printRosterBudget} data-roster-budget="">
            <RosterList teams={orderedTeams} showSeeds={showSeeds} />
          </div>
        </PrintPage>
        <PrintPage {...pageProps} data-print-continuation>
          <div className={styles.printRosterBudget} data-roster-budget="" />
        </PrintPage>
      </div>
    </RosterMeasurement>
  }>
    {(measuredPages ?? [orderedTeams]).map((page, index) => <PrintPage key={index} {...pageProps}
      range={page.length ? `編號 ${rangeText(page[0].teamNo, page[page.length - 1].teamNo)}` : undefined}>
      <RosterList teams={page} showSeeds={showSeeds} />
    </PrintPage>)}
  </PrintDocument>;
}
