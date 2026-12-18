import { matchCourtLabel } from '@participant/model/court-label';
import { matchOutcome } from '@participant/model/outcome';
import { DrawScore } from '@/components/DrawScore';
/**
 * 賽程表, read-only.
 *
 * The question this answers is not the director's ("what is on court 3?") but
 * the player's: **when do I play next?** So the day is a list of time slots —
 * each heading pinned while its matches scroll past, the matches in court
 * order, two lines each on a phone and the existing card from 40rem — and it
 * opens on the slot being played. From 64rem the list can be swapped for the
 * wall grid (場地 × 時間). Which of those is shown, and 只看我的隊伍, is decided
 * on the client by `PublicScheduleView`; everything is drawn here.
 *
 * Everything is derived by `buildMatchViews`, the same module the private
 * schedule page uses, so the two cannot disagree about what a fixture is called
 * or what time it reads as. What is *not* reused is the private page's row
 * component: it carries an 調整 column, and an edit affordance — even one that
 * renders nothing — has no business on a page anybody can open.
 *
 * A Server Component; timing badges hydrate as client leaves.
 */

import { StartTimingBadge } from '@/components/StartTimingBadge';
import { Icon } from '@/ds';
import { StatusBadge } from '@/components/StatusBadge';

import { DataTable, type DataTableColumn } from '@/components/DataTable';
import type { ScheduleGridRow } from '@/components/ScheduleGrid';
import {
  buildMatchViews,
  groupByStageAndRound,
  isPlacedView,
  dayLocalMinute,
  selectScheduleDay,
  matchStatusKey,
  type MatchView,
} from '@/app/(app)/t/[id]/schedule/model';
import { buildScheduleGrid } from '@/lib/stages/schedule';
import { planPropagation } from '@/lib/stages/propagate';
import { publicScheduleScrollTarget, publicScheduleSlots } from '@/lib/public/schedule';
import type { Division } from '@/lib/divisions/types';
import type { MatchRecord, StageRecord } from '@/lib/stages/types';
import type { TeamRecord } from '@/lib/teams/repository';
import { CompactFixture } from './CompactFixture';
import { PublicScheduleView, type PublicScheduleSlotItem } from './PublicScheduleView';
import styles from './panels.module.css';

const COLUMNS: readonly DataTableColumn<MatchView & { courtName?: string | null }>[] = [
  {
    key: 'time',
    header: '時間',
    numeric: true,
    align: 'left',
    width: 'calc(var(--space-16) * 1.1)',
    render: (view) => (
      <span style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
        <span
          className={`tnum ${styles.time}`}
          data-estimated={view.exactTime ? undefined : 'true'}
        >
          {view.timeLabel ?? '—'}
        </span>
        {view.actualClock != null && <span data-start-timing style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}><Icon name="play" size={12} />實際 {view.actualClock}</span>}
      </span>
    ),
  },
  {
    key: 'court',
    header: '場地',
    align: 'left',
    width: 'calc(var(--space-16) * 1.25)',
    render: (view) => (
      <span className={`tnum ${styles.court}`}>
        {matchCourtLabel(view.court, view.courtName, '—')}
      </span>
    ),
  },
  {
    key: 'fixture',
    header: '對戰',
    render: (view) => (
      <span className={styles.fixtureStack}>
        {view.matchNoLabel && <span className={styles.divisionLabel}>{view.matchNoLabel}</span>}
        {view.divisionName !== null && view.divisionName !== undefined && (
          <span className={styles.divisionLabel}>{view.divisionName}</span>
        )}
        <span className={styles.fixture}>
          {view.reserved
            ? '時段預留，尚未配對'
            : <>{view.teamA}<span className={styles.versus}>vs</span>{view.teamB}</>}
        </span>
      </span>
    ),
  },
  {
    key: 'status',
    header: '比分',
    width: 'calc(var(--space-32) * 0.8)',
    render: (view) => (
      <span className={styles.statusStack}>
        <span className={styles.statusBadges}>
          <StatusBadge status={matchStatusKey(view)} label={matchStatusKey(view) === "done" ? "已完賽" : undefined} />
          <StartTimingBadge timing={view.timing ?? null} overdueWindow={view.overdueWindow ?? null} />
          {!view.reserved && (view.scoreEntry.scoreA !== null || view.scoreEntry.scoreB !== null) && <strong className={styles.resultScore}><DrawScore score={`${view.scoreEntry.scoreA ?? '—'} : ${view.scoreEntry.scoreB ?? '—'}`} draw={matchOutcome({ ...view.scoreEntry, status: matchStatusKey(view) === 'done' ? 'done' : '' }) === 'draw'} /></strong>}
          {!view.reserved && view.conditional && (
            <StatusBadge status="cond" label="若需要才打" />
          )}
        </span>
        {!view.reserved && view.availability.kind === 'waiting' && (
          <span className={styles.waitingReason}>
            {view.availability.reason}
          </span>
        )}
      </span>
    ),
  },
];

export interface PublicScheduleProps {
  now?: Date | null;
  stages: readonly StageRecord[];
  matches: readonly MatchRecord[];
  teams: readonly TeamRecord[];
  divisions: readonly Pick<Division, 'id' | 'divisionOrder' | 'name'>[];
  /** `null` means all trusted divisions; otherwise this is a trusted id. */
  selectedDivisionId: string | null;
  /** When supplied, overrides selectedDivisionId. Empty or null selects all. */
  selectedDivisionIds?: readonly string[] | null;
  /** The selected Taipei calendar date. */
  selectedDayDate: string | null;
  /** 賽程表要畫幾欄場地。見 `courtColumnCount`。 */
  courtCount: number;
  courtNames?: ReadonlyMap<number, string | null>;
  eventDate: string | null;
  preview?: boolean;
}

/** Shared server derivation: the print view and phone wall chart use identical cells. */
export function buildPublicScheduleData(props: PublicScheduleProps) {
  const views = buildMatchViews({
    stages: props.stages,
    matches: props.matches,
    teamNames: new Map(props.teams.map((team) => [team.id, team.name])),
    eventDate: props.eventDate,
    divisions: props.divisions,
    // Clashes are the director's problem, not a spectator's. A public page that
    // shouted 時間衝突 at players would send forty of them to the desk about
    // something only one person can act on.
    conflictRefs: new Set<string>(),
    voided: new Set(planPropagation(props.stages, props.matches).voided),
  }, props.now ?? null);

  const stageDivisionIds = new Map(props.stages.map((stage) => [stage.id, stage.divisionId]));
  const effectiveIds = props.selectedDivisionIds === undefined
    ? (props.selectedDivisionId === null ? null : [props.selectedDivisionId])
    : (props.selectedDivisionIds?.length ? props.selectedDivisionIds : null);
  const selectedIds = effectiveIds === null ? null : new Set(effectiveIds);
  const focusedViews = selectedIds === null ? views : views.filter((view) => {
    const id = stageDivisionIds.get(view.stageId);
    return id !== undefined && selectedIds.has(id);
  });
  // Filter by division first, then by absolute day. This prevents a day-two
  // 10:00 match from sharing a grid row with day one at 10:00 after localising.
  const visibleViews = selectScheduleDay(focusedViews, props.selectedDayDate, props.eventDate);
  const showDivisionLabels = effectiveIds === null ? props.divisions.length > 0 : effectiveIds.length > 1;
  const labelledViews = showDivisionLabels
    ? visibleViews
    : visibleViews.map((view) => ({ ...view, divisionLabel: null }));
  const placed = labelledViews.filter(isPlacedView);
  const groups = groupByStageAndRound(
    labelledViews.filter((view) => !view.walkover),
    props.stages,
  );

  const slots = publicScheduleSlots(labelledViews);
  const target = publicScheduleScrollTarget(slots, {
    now: props.now ?? null,
    selectedDate: props.selectedDayDate,
  });
  const currentSlot = slots.find((slot) => slot.current);
  const currentMinute =
    currentSlot === undefined || currentSlot.key === 'unplaced' ? null : dayLocalMinute(Number(currentSlot.key));

  const grid = buildScheduleGrid(
    placed.map((view) => ({
      court: view.court,
      minute: dayLocalMinute(view.minute),
      exact: view.exactTime,
      view,
    })),
    props.courtCount,
  );

  const gridRows: ScheduleGridRow[] = grid.slots.map((slot) => ({
    minute: slot.minute,
    label: slot.label,
    current: slot.minute === currentMinute,
    cells: slot.cells.map((cell) =>
      cell.map(({ view }) => ({
        id: view.id,
        label: view.label,
        matchNoLabel: view.matchNoLabel,
        teamA: view.teamA,
        teamB: view.teamB,
        teamAId: view.reserved ? null : view.scoreEntry.teamAId,
        teamBId: view.reserved ? null : view.scoreEntry.teamBId,
        scoreA: view.scoreEntry.scoreA,
        scoreB: view.scoreEntry.scoreB,
        status: view.status,
        statusTone: view.statusTone,
        timing: view.timing,
        overdueWindow: view.overdueWindow,
        actualClock: view.actualClock,
        reserved: view.reserved,
        statusDetail:
          !view.reserved && view.availability.kind === 'waiting' ? view.availability.reason : null,
        conditional: view.conditional,
        conflicted: false,
        divisionLabel: showDivisionLabels ? view.divisionName : null,
      })),
    ),
  }));

  const empty = props.selectedDivisionIds === undefined ? props.matches.length === 0 : focusedViews.length === 0;
  return { groups, slots, target, grid, gridRows, empty };
}

export function PublicSchedule(props: PublicScheduleProps) {
  const { groups, slots, target, grid, gridRows, empty } = buildPublicScheduleData(props);
  const courtName = (view: MatchView) => view.court === null ? undefined : props.courtNames?.get(view.court);

  const slotItems: PublicScheduleSlotItem[] = slots.map((group) => {
    const reservationCount = group.rows.filter((view) => view.reserved).length;
    const matchCount = group.rows.length - reservationCount;
    const state = reservationCount === group.rows.length
      ? '時段已預留'
      : group.complete
        ? '已完賽'
        : '尚有未完成';

    return {
      key: group.key,
      state: group.current ? 'current' : group.complete ? 'done' : 'upcoming',
      heading: <>
        <span className={styles.slotTime}>{group.label}</span>
        {group.current && <span className={styles.slotCurrent}>目前 · 第一個尚未全部結束的時段</span>}
        <small>
          {matchCount} 場{reservationCount > 0 ? ` · ${reservationCount} 個預留時段` : ''} · {state}
        </small>
      </>,
      rows: group.rows.map((view) => {
        const name = courtName(view);
        const status = matchStatusKey(view);
        // Over matches show one info line and no start-timing label (#196).
        const finished = status === 'done';

        return {
          id: view.id,
          teamIds: view.reserved ? [] : [view.scoreEntry.teamAId, view.scoreEntry.teamBId],
          conditional: view.conditional,
          content: <>
            <div className={styles.timelineCompact}>
              <CompactFixture view={view} courtName={name} status={status} score={status === 'live' || status === 'done'} />
            </div>
            <div className={styles.timelineCard}>
              <div className={styles.timelineTopline}><strong>{view.matchNoLabel ?? (view.reserved ? '保留時段' : view.label)}</strong><span className={styles.statusBadges}><StatusBadge status={status} label={finished ? "已完賽" : undefined} /><StartTimingBadge timing={finished ? null : view.timing ?? null} overdueWindow={view.overdueWindow ?? null} /></span></div>
              <span className={styles.timelineNote}>{finished
                ? [view.divisionName, view.matchNo === null ? view.matchNoLabel : `#${view.matchNo}`, view.actualClock ?? view.timeLabel].filter(Boolean).join(' · ')
                : [view.divisionName, view.stageName, view.label].filter(Boolean).join(' · ')}</span>
              {view.reserved ? <p className={styles.timelineNote}>時段預留，尚未配對</p> : <div className={styles.timelineFixture}>
                {([[view.teamA, view.scoreEntry.scoreA, view.scoreEntry.teamAId], [view.teamB, view.scoreEntry.scoreB, view.scoreEntry.teamBId]] as const).map(([name, score, teamId], index) => <div key={index} className={styles.timelineTeam}>
                  <span title={name} data-team-id={teamId ?? undefined}>{name}</span><strong data-draw={matchOutcome({ ...view.scoreEntry, status: finished ? 'done' : '' }) === 'draw' || undefined}>{score ?? '—'}</strong>{index === 0 && matchOutcome({ ...view.scoreEntry, status: finished ? 'done' : '' }) === 'draw' && <span className={styles.drawMark}>和</span>}
                </div>)}
              </div>}
              {!finished && <div className={styles.timelineDetails}><span><Icon name="clock" size={14} />{view.timeLabel ?? '時間待定'}</span>{view.actualClock != null && <span data-start-timing><Icon name="play" size={12} />實際 {view.actualClock}</span>}<span><Icon name="map-pin" size={14} />{matchCourtLabel(view.court, name, '場地待定')}</span></div>}
              {!view.reserved && view.availability.kind === 'waiting' && <span className={styles.timelineNote}><Icon name="hourglass" size={14} />{view.availability.reason}</span>}
              {!view.reserved && view.conditional && <span className={styles.timelineNote}>若需要才打</span>}
            </div>
          </>,
        };
      }),
    };
  });

  if (empty) {
    return <p className={styles.meta}>{props.preview
      ? '賽程尚未排定。產生後重新開啟預覽即可查看。'
      : '賽程尚未排定。主辦單位排好之後，這一頁會自動更新。'}</p>;
  }

  if (slots.length === 0) {
    return <p className={styles.meta}>這一天目前沒有場次，請切換其他比賽日。</p>;
  }

  return (
    <div className={styles.panel}>
      <PublicScheduleView
        intro={<div className={styles.timelineHeading}>
          <h2 className={styles.viewTitle}>賽程</h2>
          <p className={styles.meta}>依時段排列，標示「約」的時間是估算。</p>
        </div>}
        slots={slotItems}
        target={target}
        scrollKey={`${props.selectedDayDate ?? 'all'}:${props.selectedDivisionId ?? 'all'}`}
        grid={gridRows.length === 0 ? null : { courts: [...grid.courts], rows: gridRows }}
      />

      <h2 className={`no-print ${styles.stageTitle}`}>依階段查看</h2>
      {groups.map((group) => {
        const reservationCount = group.views.filter((view) => view.reserved).length;
        const matchCount = group.views.length - reservationCount;

        return (
          <section
            key={`${group.stageId}-${group.roundNo}`}
            className={`no-print board-block ${styles.block}`}
          >
            <h3 className={styles.label}>
              {group.stageName} · 第 {group.roundNo} 輪 · {matchCount} 場
              {reservationCount > 0 ? ` · ${reservationCount} 個預留時段` : ''}
            </h3>

            <DataTable
              columns={COLUMNS}
              rows={group.views.map((view) => ({ ...view, courtName: courtName(view) }))}
              rowKey={(view) => view.id}
              caption={`${group.stageName} 第 ${group.roundNo} 輪賽程`}
              minWidth="calc(var(--space-32) * 3)"
            />
          </section>
        );
      })}
    </div>
  );
}
