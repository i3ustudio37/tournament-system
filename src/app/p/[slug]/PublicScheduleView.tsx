'use client';

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { ScheduleGrid, type ScheduleGridRow } from '@/components/ScheduleGrid';
import { NeutralSegmented } from '@/components/StageGroupNav';
import { Icon } from '@/ds';
import { gridRowsForTeam, slotsForTeam } from '@/lib/public/schedule';

import { useBoardFollows } from './BoardFollows';
import { PublicBoardLink } from './PublicBoardLink';
import boardStyles from './board.module.css';
import styles from './panels.module.css';

/**
 * The client half of the 賽程 tab.
 *
 * Everything that is drawn is drawn on the server (`PublicSchedule`); this only
 * decides what is shown: 只看追蹤的隊伍, 列表 or 場地 × 時間, and the slot the tab
 * opens on. The two toggles sit in the filter row above the panel and the list
 * sits in it, so they share their state through `PublicScheduleProvider`, which
 * `PublicBoard` puts around the tabs. Neither toggle is kept in the URL: the
 * URL keeps only orders the server can check, and a team id is not one.
 */

export type PublicScheduleLayout = 'list' | 'grid';

interface ScheduleViewState {
  /** The followed teams, checked against this tournament's teams (`BoardFollowsProvider`). */
  followedIds: readonly string[];
  /** 只看追蹤的隊伍 — only ever true while a team is followed. */
  onlyMine: boolean;
  setOnlyMine: (value: boolean) => void;
  layout: PublicScheduleLayout;
  setLayout: (value: PublicScheduleLayout) => void;
}

const ScheduleViewContext = createContext<ScheduleViewState>({
  followedIds: [],
  onlyMine: false,
  setOnlyMine: () => {},
  layout: 'list',
  setLayout: () => {},
});

export function PublicScheduleProvider({ children }: { children?: ReactNode }) {
  const { followedIds } = useBoardFollows();
  const [onlyMine, setOnlyMine] = useState(false);
  const [layout, setLayout] = useState<PublicScheduleLayout>('list');
  const value = useMemo(
    () => ({ followedIds, onlyMine: onlyMine && followedIds.length > 0, setOnlyMine, layout, setLayout }),
    [followedIds, onlyMine, layout],
  );

  return <ScheduleViewContext.Provider value={value}>{children}</ScheduleViewContext.Provider>;
}

const LAYOUT_OPTIONS: readonly { value: PublicScheduleLayout; label: string }[] = [
  { value: 'list', label: '列表' },
  { value: 'grid', label: '場地 × 時間' },
];

/**
 * 只看追蹤的隊伍, and from 64rem 列表／場地 × 時間.
 *
 * Without a followed team the button is disabled and says where to follow one.
 */
export function PublicScheduleTools({ myTeamHref }: { myTeamHref: string }) {
  const { followedIds, onlyMine, setOnlyMine, layout, setLayout } = useContext(ScheduleViewContext);
  const hintId = useId();
  const disabled = followedIds.length === 0;

  return (
    <>
      <button
        type="button"
        className={boardStyles.filterPill}
        aria-pressed={onlyMine}
        disabled={disabled}
        aria-describedby={disabled ? hintId : undefined}
        onClick={() => setOnlyMine(!onlyMine)}
        data-only-mine
      >
        <Icon name={onlyMine ? '5071-star-filled' : '5071-star'} size={20} color={onlyMine ? 'var(--info)' : undefined} />只看追蹤的隊伍
      </button>
      <div className={boardStyles.layoutSwitch}>
        <NeutralSegmented ariaLabel="賽程檢視方式" options={LAYOUT_OPTIONS} value={layout} onChange={setLayout} />
      </div>
      {disabled && (
        <p id={hintId} className={boardStyles.filterHint}>
          尚未追蹤隊伍。<PublicBoardLink href={myTeamHref} className={boardStyles.filterHintLink}>到「現在」追蹤</PublicBoardLink>後，就能只看追蹤的隊伍的場次。
        </p>
      )}
    </>
  );
}

export interface PublicScheduleRowItem {
  id: string;
  /** Both sides' team ids, for 只看追蹤的隊伍. */
  teamIds: (string | null)[];
  conditional: boolean;
  content: ReactNode;
}

export interface PublicScheduleSlotItem {
  key: string;
  state: 'done' | 'current' | 'upcoming';
  heading: ReactNode;
  rows: PublicScheduleRowItem[];
}

export interface PublicScheduleGridData {
  courts: number[];
  rows: ScheduleGridRow[];
}

export function publicScheduleSlotId(key: string): string {
  return `public-slot-${key}`;
}

/**
 * Scrolls the slot `target` into view once, when it mounts.
 *
 * `PublicScheduleView` keys it on the selected day and division, so it runs
 * again when either changes but not when `LiveStatus` refreshes the board: a
 * spectator reading the afternoon must not be pulled back to 目前 every minute.
 */
function ScrollToSlot({ target }: { target: string | null }) {
  const [initialTarget] = useState(target);

  useEffect(() => {
    if (initialTarget === null) return;

    // Effects run after Next.js has applied its own navigation scroll, so this
    // one wins. No animation frame: a tab opened in the background does not run
    // frames, and it should already be on 目前 when it is first looked at.
    const slot = document.getElementById(publicScheduleSlotId(initialTarget));

    // Hidden by 只看追蹤的隊伍 or by the grid: leave the page where it is.
    if (slot !== null && slot.getClientRects().length > 0) slot.scrollIntoView({ block: 'start' });
  }, [initialTarget]);

  return null;
}

export function PublicScheduleView({
  intro,
  slots,
  target,
  scrollKey,
  grid,
}: {
  intro?: ReactNode;
  slots: readonly PublicScheduleSlotItem[];
  /** The slot to open on (`publicScheduleScrollTarget`), or null. */
  target: string | null;
  /** The selected day and division; the scroll runs again when it changes. */
  scrollKey: string;
  grid: PublicScheduleGridData | null;
}) {
  const { followedIds, onlyMine, layout } = useContext(ScheduleViewContext);
  const teamId = onlyMine ? followedIds : null;
  const visibleSlots = slotsForTeam(slots, teamId);
  const gridRows = grid === null ? [] : gridRowsForTeam(grid.rows, teamId);
  const noMatchesForTeam = (
    <p className={styles.meta} data-only-mine-empty>目前的比賽日與組別中，追蹤的隊伍沒有場次。</p>
  );

  return (
    <div className={styles.scheduleViews} data-layout={layout}>
      <section className={styles.publicTimeline} aria-label="賽程時間軸">
        {intro}
        {teamId !== null && visibleSlots.length === 0 && noMatchesForTeam}
        {visibleSlots.map((slot) => (
          <section
            key={slot.key}
            id={publicScheduleSlotId(slot.key)}
            className={styles.timelineGroup}
            data-slot-state={slot.state}
            data-scroll-target={slot.key === target || undefined}
          >
            <h3 className={styles.slotHeading}>{slot.heading}</h3>
            <ul className={styles.timelineMatches}>
              {slot.rows.map((row) => (
                <li
                  key={row.id}
                  className={`${styles.timelineMatch} ${row.conditional ? styles.conditionalMatch : ''}`}
                  data-my-team-row
                >
                  {row.content}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </section>
      {grid !== null && (
        <section className={`no-print ${styles.scheduleGridView}`} aria-label="場地 × 時間">
          {teamId !== null && gridRows.length === 0
            ? noMatchesForTeam
            : (
              <div className={styles.wideContent}>
                <ScheduleGrid scrollLabel="賽程矩陣，可左右捲動" courts={grid.courts} rows={gridRows} caption="賽程：時間 × 場地（唯讀）" finishedLabel="已完賽" />
              </div>
            )}
        </section>
      )}
      <ScrollToSlot key={scrollKey} target={target} />
    </div>
  );
}
