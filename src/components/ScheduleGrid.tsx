/**
 * The wall chart: time down the side, courts across the top.
 *
 * This is the artefact that gets pinned up at the venue and photographed by
 * every team on the field, so it is built for a glance from two metres away
 * rather than for density. Each cell carries the three things a player standing
 * in front of it needs — which round this is, who is playing, the score, and
 * whether it has been played.
 *
 * A cell holds a *list*, not a match. A referee may double-book a court on
 * purpose, and a grid that silently kept one of the two would be lying about the
 * day. Both are drawn, and the cell is marked.
 *
 * Presentational and server-renderable. The adjust control for a cell arrives as
 * a node; controls and timing badges remain client leaves.
 */

import { StartTimingBadge, type StartTimingBadgeProps } from '@/components/StartTimingBadge';
import type React from 'react';
import { StatusBadge } from './StatusBadge';
import { ST, type StatusKey } from '@/lib/ui/status';
import { splitScheduleGridLabel } from '@/lib/schedule-grid-label';

import { DataTable, type DataTableColumn } from './DataTable';
import styles from './ScheduleGrid.module.css';

export interface ScheduleGridMatch {
  id: string;
  /** `A 組 · 第 1 輪`, `勝部 · 第 2 輪 第 1 場`. */
  label: string;
  /** `場次 N`; null for an unnumbered bye. */
  matchNoLabel?: string | null;
  teamA: string;
  teamB: string;
  /** Marks the names with `data-team-id` for the public board's my-team highlight. */
  teamAId?: string | null;
  teamBId?: string | null;
  scoreA?: number | null;
  scoreB?: number | null;
  /** `未開始`, `進行中`, `已結束`. */
  status: string;
  timing?: Extract<StatusKey, 'early' | 'late' | 'overdue'> | null;
  overdueWindow?: StartTimingBadgeProps['overdueWindow'];
  actualClock?: string | null;
  statusTone: 'neutral' | 'success' | 'info' | 'warning';
  /** Why result entry is unavailable, when this fixture is waiting. */
  statusDetail?: string | null;
  /** Reserved Swiss time, not a paired fixture. */
  reserved?: boolean;
  /** The second grand final, which may turn out not to be needed. */
  conditional: boolean;
  /** This match cannot be played as scheduled. */
  conflicted: boolean;
  /** The division label, shown when one event has multiple divisions. */
  divisionLabel?: string | null;
  /** A non-focused division remains visible but uses a quieter treatment. */
  dimmed?: boolean;
  /** The control that moves it, or nothing on a read-only view. */
  action?: React.ReactNode;
}

export interface ScheduleGridRow {
  minute: number;
  /** `10:30`, or `約 10:30` where the clock is a planning estimate. */
  label: string;
  /** The first slot not entirely over, labelled 目前 on the public board. */
  current?: boolean;
  /** One list per court, in the order of `courts`. */
  cells: ScheduleGridMatch[][];
}

const TEAM: React.CSSProperties = {
  color: 'var(--text)',
  overflowWrap: 'anywhere',
};

function Cell({ match, estimated, finishedLabel }: { match: ScheduleGridMatch; estimated: boolean; finishedLabel?: string }) {
  const label = splitScheduleGridLabel(match.label);
  const statusScore = /^(\d+)\s*:\s*(\d+)$/.exec(match.status.trim());
  const scoreA =
    match.scoreA !== undefined
      ? match.scoreA
      : statusScore === null
        ? null
        : Number(statusScore[1]);
  const scoreB =
    match.scoreB !== undefined
      ? match.scoreB
      : statusScore === null
        ? null
        : Number(statusScore[2]);
  const status = statusScore === null ? match.status : '已結束';
  const statusKey: StatusKey = match.reserved ? 'hold' : status === '進行中' ? 'live' : status === '已結束' || status === '完成' || status === ST.done.label ? 'done' : status === '輪空' ? 'bye' : status === '不用打' ? 'nop' : status.includes('等待') ? 'wait' : 'sched';
  const TEAM_CELL: React.CSSProperties = {
    ...TEAM,
    ...(match.dimmed ? { color: 'var(--text-muted)' } : null),
  };

  return (
    <div
      className={`schedule-cell ${styles.cell}${statusKey === 'live' ? ' bocce-live-cell' : ''}`}
      data-dimmed={match.dimmed ? 'true' : undefined}
      title={match.actualClock ? `實際 ${match.actualClock}` : undefined}
      role="group"
      aria-label={match.dimmed ? '其他組別，未選取' : undefined}
      style={{
        borderRadius: 'var(--radius-md)',
        border: `var(--border-w) solid ${
          match.conflicted ? 'var(--danger)' : 'var(--border)'
        }`,
        background: match.conflicted
          ? 'color-mix(in srgb, var(--danger) 9%, var(--surface))'
          : match.dimmed
            ? 'var(--surface-3)'
            : 'var(--surface-2)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 'var(--space-1)',
        }}
      >
        <span style={{ display: 'grid', gap: 'var(--space-1)', minWidth: 0 }}>
          <span className={styles.matchMeta}>
            {match.matchNoLabel && <span>{match.matchNoLabel} · </span>}
            <span>{label.primary}</span>
            {label.secondary !== null && <span> {label.secondary}</span>}
          </span>
          {match.divisionLabel !== undefined && match.divisionLabel !== null && (
            <span className={styles.divisionMeta} data-dimmed={match.dimmed ? 'true' : undefined}>
              {match.divisionLabel}
            </span>
          )}
        </span>
        {match.action}
      </div>

      <div className={styles.fixtureScore}>
        <div className={styles.fixture}>
          {match.reserved ? (
            <span className={styles.team} style={TEAM_CELL}>時段預留，尚未配對</span>
          ) : (
            <>
              <span className={styles.team} style={TEAM_CELL} data-team-id={match.teamAId ?? undefined}>{match.teamA}</span>
              <span className={styles.versus} aria-hidden="true">-</span>
              <span className={styles.team} style={TEAM_CELL} data-team-id={match.teamBId ?? undefined}>{match.teamB}</span>
            </>
          )}
        </div>
        {!match.reserved && (
          <div className={styles.score}>
            <span>{scoreA ?? '—'}</span>
            <span className={styles.scoreSeparator}>:</span>
            <span>{scoreB ?? '—'}</span>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        <StatusBadge status={statusKey} label={statusKey === "done" ? finishedLabel : undefined} />
        <StartTimingBadge timing={match.timing ?? null} overdueWindow={match.overdueWindow ?? null} />
        {match.conditional && <StatusBadge status="cond" />}
        {estimated && <StatusBadge status="est" />}
        {match.conflicted && <StatusBadge status="conflict" />}
      </div>
      {match.statusDetail && (
        <p
          style={{
            font: 'var(--fw-regular) var(--fs-2xs)/var(--lh-normal) var(--font-sans)',
            color: 'var(--text-muted)',
          }}
        >
          {match.statusDetail}
        </p>
      )}
    </div>
  );
}

export function ScheduleGrid({
  scrollLabel,
  courts,
  rows,
  caption = '賽程網格：時間 × 場地',
  finishedLabel,
  emptyMessage = '還沒有任何已排定場地與時間的比賽。',
}: {
  courts: readonly number[];
  rows: readonly ScheduleGridRow[];
  caption?: string;
  scrollLabel?: string;
  emptyMessage?: string;
  finishedLabel?: string;
}) {
  const columns: DataTableColumn<ScheduleGridRow>[] = [
    {
      key: 'time',
      header: '時間',
      numeric: true,
      align: 'left',
      width: 'calc(var(--space-32) * 0.5)',
      render: (row) => {
        const estimated = row.label.startsWith('約 ');

        return (
          <span className={styles.time} data-estimated={estimated ? 'true' : undefined}>
            <span>{estimated ? row.label.slice(2) : row.label}</span>
            {row.current && <span className={styles.currentLabel}>目前</span>}
            {estimated && <span className={styles.estimateLabel}>估算</span>}
          </span>
        );
      },
    },
    ...courts.map(
      (court, index): DataTableColumn<ScheduleGridRow> => ({
        key: `court-${court}`,
        header: `場地 ${court}`,
        width: 'calc(var(--space-32) * 1.5)',
        render: (row) => {
          const cell = row.cells[index] ?? [];

          if (cell.length === 0) {
            return <span style={{ color: 'var(--text-subtle)' }}>—</span>;
          }

          return (
            <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
              {cell.map((match) => (
                <Cell key={match.id} match={match} estimated={row.label.startsWith('約 ')} finishedLabel={finishedLabel} />
              ))}
            </div>
          );
        },
      }),
    ),
  ];

  return (
    <DataTable
      scrollLabel={scrollLabel}
      className={`schedule-grid ${styles.grid}`}
      columns={columns}
      rows={rows}
      rowKey={(row) => String(row.minute)}
      caption={caption}
      emptyMessage={emptyMessage}
      minWidth={`calc(var(--space-32) * ${(courts.length * 1.5 + 0.5).toFixed(2)})`}
    />
  );
}
