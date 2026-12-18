import { Fragment, type ReactNode } from 'react';
import { teamMembers } from '@/lib/teams/staff';
import type { EditableTeam } from './TeamDialog';
import { TeamRosterFeedback } from './TeamRosterFeedback';
import { TeamRosterRow } from './TeamRosterRow';
import styles from './teams.module.css';

/** The screen roster stays compact and each row expands to the full record. */
export function TeamRoster({ teams, divisionName, renderControls }: {
  teams: readonly EditableTeam[];
  divisionName: string;
  renderControls: (team: EditableTeam) => ReactNode;
}) {
  // The 隊員 column is only useful when someone is in it; an empty one is left out (#199).
  // `memberSummary` lives in the client row, so this server component checks the members itself.
  const showMembers = teams.some((team) => teamMembers(team).length > 0);

  return <div className={`${styles.scrollRegion} ${styles.screenRoster}`} tabIndex={0} role="region" aria-label={`${divisionName}隊伍名單`}>
    <TeamRosterFeedback ids={teams.map((team) => team.id)}><table className={styles.rosterTable}>
      <thead><tr>
        <th scope="col">編號</th><th scope="col">單位</th><th scope="col">隊伍名稱</th>{showMembers && <th scope="col">隊員</th>}
        <th scope="col" className={styles.alignRight}>種子序</th>
        <th scope="col" className={styles.alignRight}><span className="sr-only">展開</span></th>
      </tr></thead>
      {teams.map((team) => <TeamRosterRow key={team.id} team={team} showMembers={showMembers}
        // The slot is created inside this map, so the RSC payload marks it as a
        // list child; without its own key React warns from TeamRosterRow (#48).
        controls={<Fragment key={team.id}>{renderControls(team)}</Fragment>} />)}
    </table></TeamRosterFeedback>
  </div>;
}
