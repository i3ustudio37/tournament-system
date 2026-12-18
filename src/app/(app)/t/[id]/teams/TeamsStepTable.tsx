'use client';

import { useId, useState, type MouseEvent, type ReactNode } from 'react';
import { Icon } from '@/ds';
import { TEAM_STAFF_LABELS_DISPLAY, type TeamStaffField } from '@/lib/teams/staff';
import type { EditableTeam } from './TeamDialog';
import { TeamRosterFeedback, useAddedTeam } from './TeamRosterFeedback';
import feedback from '../../../feedback.module.css';
import styles from './TeamsStep.module.css';

const DETAIL_FIELDS = ['leader', 'manager', 'coach', 'seed', 'member1', 'member2', 'member3', 'member4'] as const;

function TeamsStepRow({
  team,
  controls,
  isLast,
  defaultOpen = false,
}: {
  team: EditableTeam;
  controls: ReactNode;
  isLast: boolean;
  defaultOpen?: boolean;
}) {
  const added = useAddedTeam(team.id);
  const [open, setOpen] = useState(defaultOpen);
  const detailId = useId();

  const toggleFromRow = (event: MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement).closest('button, a, input')) return;
    setOpen((value) => !value);
  };

  const groupClass = [
    open ? styles.rowGroupOpen : '',
    isLast ? styles.rosterGroupLast : '',
  ].filter(Boolean).join(' ') || undefined;

  return (
    <tbody className={groupClass}>
      <tr
        className={`${styles.summaryRow}${added ? ` ${feedback.rowSuccess}` : ''}`}
        onClick={toggleFromRow}
      >
        <td className={styles.noCell}>{team.teamNo}</td>
        <td className={team.org ? styles.orgCell : styles.mutedCell} title={team.org ?? undefined}>
          {team.org ?? '—'}
        </td>
        <td className={styles.nameCell}>
          <button
            type="button"
            className={styles.rowToggleButton}
            aria-expanded={open}
            aria-controls={detailId}
            aria-label={`${open ? '收合' : '展開'}「${team.name}」的完整資料`}
            onClick={() => setOpen((value) => !value)}
          >
            <span>{team.name}</span>
            <Icon name="chevron-down" size={14} className={styles.rowChevron} aria-hidden="true" />
          </button>
        </td>
        <td className={team.seed !== null ? styles.seedCell : styles.mutedCell}>
          {team.seed ?? '—'}
        </td>
      </tr>
      <tr id={detailId} className={styles.detailRow} hidden={!open}>
        <td aria-hidden="true" />
        <td colSpan={3}>
          <div className={styles.detailBody}>
            <dl className={styles.detailList}>
              {DETAIL_FIELDS.map((field) => {
                const value = field === 'seed' ? team.seed : team[field as TeamStaffField];
                return (
                  <div key={field}>
                    <dt>{field === 'seed' ? '種子序' : TEAM_STAFF_LABELS_DISPLAY[field as TeamStaffField]}</dt>
                    <dd className={value === null ? styles.emptyValue : undefined}>{value ?? '—'}</dd>
                  </div>
                );
              })}
            </dl>
            {controls}
          </div>
        </td>
      </tr>
    </tbody>
  );
}

/**
 * 隊伍步驟名單表（畫板 450／456 四欄：編號、單位、隊伍名稱、種子序），
 * 點擊列展開隊職員與編輯／刪除操作；不動主控板共用的 `TeamRoster.tsx`。
 */
export function TeamsStepTable({
  teams,
  divisionName,
  renderControls,
}: {
  teams: readonly EditableTeam[];
  divisionName: string;
  renderControls: (team: EditableTeam) => ReactNode;
}) {
  return (
    <div className={styles.tableCard}>
      <div
        className={styles.tableScroll}
        tabIndex={0}
        role="region"
        aria-label={`${divisionName}隊伍名單`}
      >
        <TeamRosterFeedback ids={teams.map((team) => team.id)}>
          <table className={styles.rosterTable}>
            <colgroup>
              <col className={styles.colNo} />
              <col className={styles.colOrg} />
              <col className={styles.colName} />
              <col className={styles.colSeed} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">編號</th>
                <th scope="col">單位</th>
                <th scope="col">隊伍名稱</th>
                <th scope="col">種子序</th>
              </tr>
            </thead>
            {teams.map((team, index) => (
              <TeamsStepRow
                key={team.id}
                team={team}
                isLast={index === teams.length - 1}
                controls={renderControls(team)}
              />
            ))}
          </table>
        </TeamRosterFeedback>
      </div>
    </div>
  );
}
