'use client';

/**
 * One team in the roster: a compact row that expands to the full record.
 *
 * The row stays scannable — 編號、單位、隊伍名稱、隊員、種子序 — and the
 * staff, every member slot and the edit/delete controls live one click down.
 * The whole row toggles on click for the mouse; the chevron is the real button,
 * with `aria-expanded`, so the keyboard and screen readers get the same thing.
 *
 * `controls` is rendered by the caller (on the server for the real page) and
 * passed in as a slot, which is why this is a separate client component rather
 * than the whole table becoming one.
 */

import { useId, useState, type MouseEvent, type ReactNode } from 'react';
import { Icon } from '@/ds';

import { TEAM_STAFF_LABELS_DISPLAY, teamMembers, type TeamStaffField } from '@/lib/teams/staff';

import type { EditableTeam } from './TeamDialog';
import { useAddedTeam } from './TeamRosterFeedback';
import feedback from '../../../feedback.module.css';
import styles from './teams.module.css';

const DETAIL_FIELDS = ['leader', 'manager', 'coach', 'seed', 'member1', 'member2', 'member3', 'member4'] as const;

/** Members joined with 、 for the compact column, or `null` when there are none. */
export function memberSummary(team: EditableTeam): string | null {
  const members = teamMembers(team);
  return members.length > 0 ? members.join('、') : null;
}

export function TeamRosterRow({ team, controls, defaultOpen = false, showMembers = true }: {
  team: EditableTeam;
  controls: ReactNode;
  defaultOpen?: boolean;
  /** False when no team in the division has a member: the column is left out (#199). */
  showMembers?: boolean;
}) {
  const added = useAddedTeam(team.id);
  const [open, setOpen] = useState(defaultOpen);
  const detailId = useId();
  const members = memberSummary(team);

  // A click anywhere on the summary row toggles it, except on something that
  // already handles its own clicks — the chevron itself, or a link.
  const toggleFromRow = (event: MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement).closest('button, a, input')) return;
    setOpen((value) => !value);
  };

  return <tbody className={open ? styles.rosterGroupOpen : undefined}>
    <tr className={`${styles.rosterSummary} ${added ? feedback.rowSuccess : ''}`} onClick={toggleFromRow}>
      <td className={styles.number}>{team.teamNo}</td>
      <td className={styles.mutedCell} title={team.org ?? undefined}>{team.org ?? '—'}</td>
      <td className={styles.teamName} title={team.name}>{team.name}</td>
      {showMembers && <td className={styles.memberCell} title={members ?? undefined}>{members ?? '—'}</td>}
      <td className={`${styles.number} ${styles.alignRight}`}>{team.seed ?? '—'}</td>
      <td className={styles.alignRight}>
        <button type="button" className={styles.expandButton} aria-expanded={open} aria-controls={detailId}
          aria-label={`${open ? '收合' : '展開'}「${team.name}」的完整資料`} onClick={() => setOpen(!open)}>
          <Icon name="chevron-down" size={18} />
        </button>
      </td>
    </tr>
    <tr id={detailId} className={styles.rosterDetail} hidden={!open}>
      <td aria-hidden="true" />
      <td colSpan={showMembers ? 5 : 4}>
        <div className={styles.rosterDetailBody}>
          <dl className={styles.rosterDetailList}>
            {DETAIL_FIELDS.map((field) => {
              const value = field === 'seed' ? team.seed : team[field as TeamStaffField];
              return <div key={field}>
                <dt>{field === 'seed' ? '種子序' : TEAM_STAFF_LABELS_DISPLAY[field as TeamStaffField]}</dt>
                <dd className={value === null ? styles.emptyValue : undefined}>{value ?? '—'}</dd>
              </div>;
            })}
          </dl>
          {controls}
        </div>
      </td>
    </tr>
  </tbody>;
}
