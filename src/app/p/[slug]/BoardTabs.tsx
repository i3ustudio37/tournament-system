import { ViewerNavigation } from '../../_viewer/ViewerNavigation';
import { Icon } from '@/ds';

import type { EventSchedule } from '@/lib/divisions/types';
import {
  canonicalPublicBoardHref,
  trustedPublicDays,
  trustedPublicDivisions,
  type PublicBoardSelection,
  type PublicBoardView,
} from '@/lib/public/board';
import { formatEventDate } from '@/lib/tournaments/format';
import { PublicBoardLink, PublicBoardSelect } from './PublicBoardLink';
import styles from './board.module.css';

/**
 * Published viewers keep the five tabs at the content bottom at every width.
 * The organizer preview retains the original 48rem top-bar presentation.
 */
export const PUBLIC_BOARD_TABS: readonly { value: PublicBoardView; label: string; icon: string }[] = [
  { value: 'now', label: '現在', icon: '5071-tab-now' },
  { value: 'schedule', label: '賽程', icon: '5071-tab-schedule' },
  { value: 'bracket', label: '賽程圖', icon: '5071-tab-bracket' },
  { value: 'standings', label: '排名', icon: '5071-tab-standings' },
  { value: 'info', label: '資訊', icon: '5071-tab-info' },
];

/** `2026-10-10` → `10/10`, short enough for the day pill; anything else as-is. */
function shortDayDate(value: string): string {
  const parts = /^\d{4}-(\d{2})-(\d{2})$/.exec(value);

  return parts === null ? value : `${Number(parts[1])}/${Number(parts[2])}`;
}

export interface BoardTabsProps {
  viewer?: boolean;
  basePath: string;
  schedule: EventSchedule;
  selection: PublicBoardSelection;
  nowPanel?: React.ReactNode;
  schedulePanel: React.ReactNode;
  bracketPanel: React.ReactNode;
  standingsPanel: React.ReactNode;
  infoPanel?: React.ReactNode;
  /** 只看我的隊伍 and the 列表／場地 × 時間 switch, after the schedule's day and division. */
  scheduleTools?: React.ReactNode;
  /** Compatibility for the style-check fixture; the public tabs use fixed labels. */
  resultsLabel?: string;
}

export function BoardTabs({
  basePath,
  schedule,
  selection,
  nowPanel,
  schedulePanel,
  bracketPanel,
  standingsPanel,
  infoPanel,
  scheduleTools,
  viewer = false,
}: BoardTabsProps) {
  const divisions = trustedPublicDivisions(schedule.divisions);
  const days = trustedPublicDays(schedule.days);
  const selectedDivision = divisions.find((division) => division.id === selection.divisionId);
  const href = (view: PublicBoardView, divisionOrder = selection.divisionOrder, dayOrder = selection.dayOrder) =>
    canonicalPublicBoardHref(basePath, { view, divisionOrder, dayOrder }, schedule);
  const activeView = selection.view;
  let printDivision = activeView === 'now' ? '全部組別' : selectedDivision?.name ?? '全部組別';
  if (activeView === 'schedule') {
    const scheduleIds = selection.scheduleDivisionIds ?? (selection.divisionId === null ? [] : [selection.divisionId]);
    printDivision = divisions
      .filter((division) => scheduleIds.includes(division.id))
      .map((division) => division.name)
      .join('、') || '全部組別';
  }
  const focusedView = activeView === 'bracket' || activeView === 'standings';
  const panels: Record<PublicBoardView, React.ReactNode> = {
    now: nowPanel,
    schedule: schedulePanel,
    bracket: bracketPanel,
    standings: standingsPanel,
    info: infoPanel,
  };

  return (
    <div className={styles.tabsLayout}>
      <ViewerNavigation enabled={viewer} className={`no-print ${styles.tabBar}`}>
        <div className={styles.tabList} role="tablist" aria-label="公開賽況分頁">
          {PUBLIC_BOARD_TABS.map((item) => {
            const active = activeView === item.value;
            return (
              <PublicBoardLink
                key={item.value}
                href={href(item.value, selection.divisionOrder)}
                id={`public-tab-${item.value}`}
                role="tab"
                aria-selected={active}
                aria-controls={`public-panel-${item.value}`}
                tabIndex={active ? 0 : -1}
                aria-current={active ? 'page' : undefined}
                className={styles.tab}
              >
                <Icon name={item.icon} size={24} selected={active} color={active ? 'var(--accent)' : undefined} />
                <span className={styles.tabLabel}>{item.label}</span>
              </PublicBoardLink>
            );
          })}
        </div>
      </ViewerNavigation>

      {activeView === 'schedule' && (
        <section className={`no-print ${styles.scheduleFilters}`} aria-label="賽程篩選">
          {days.length > 0 && (
            <PublicBoardSelect compact label="比賽日" value={href('schedule')} options={days.map((day) => ({
              value: href('schedule', selection.divisionOrder, day.dayOrder), label: `第 ${day.dayOrder} 天 ${shortDayDate(day.date)}`,
            }))} />
          )}
          {divisions.length > 0 && (
            <PublicBoardSelect compact label="組別" value={href('schedule')} options={[
              { value: href('schedule', null), label: '全部組別' },
              ...divisions.map((division) => ({ value: href('schedule', division.divisionOrder), label: division.name })),
            ]} />
          )}
          {scheduleTools}
        </section>
      )}

      {focusedView && divisions.length > 0 && (
        <section className={`no-print ${styles.filters}`} aria-label={activeView === 'bracket' ? '賽程圖篩選' : '排名篩選'}>
          <PublicBoardSelect label="組別" value={href(activeView)} options={[
            { value: href(activeView, null), label: '全部組別' },
            ...divisions.map((division) => ({ value: href(activeView, division.divisionOrder), label: division.name })),
          ]} />
        </section>
      )}
      {PUBLIC_BOARD_TABS.map((item) => (
        <div
          key={item.value}
          id={`public-panel-${item.value}`}
          role="tabpanel"
          aria-labelledby={`public-tab-${item.value}`}
          tabIndex={0}
          hidden={activeView !== item.value}
          className={styles.viewPanel}
        >
          {activeView === item.value && <>
            <p className={styles.printSelection}>
              {item.label} · {printDivision}
              {activeView === 'schedule' && selection.dayIndex !== null && ` · ${formatEventDate(days[selection.dayIndex]?.date ?? null)}`}
            </p>
            {panels[item.value]}
          </>}
        </div>
      ))}
    </div>
  );
}
