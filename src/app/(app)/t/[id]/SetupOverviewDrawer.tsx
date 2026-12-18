'use client';

import Link from 'next/link';
import type { RefObject } from 'react';
import { Drawer, Icon } from '@/ds';
import { formatClockMinute } from '@/lib/clock-text';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import { divisionStagesPath, divisionTeamsPath } from '@/lib/divisions/routing';
import { overviewMissingItem, overviewRoster } from '@/lib/organizer-overview';
import {
  divisionRailItemHref,
  isDivisionScheduleDone,
  type OrganizerFlowDaySummary,
  type OrganizerFlowDivision,
  type OrganizerFlowSnapshot,
} from '@/lib/organizer-flow';
import styles from './OrganizerFlowShell.module.css';

function summarizeDays(days: readonly OrganizerFlowDaySummary[] | undefined, eventDayCount: number): {
  dateText: string;
  hoursText: string;
  breakText: string;
} {
  if (!days || days.length === 0) {
    return {
      dateText: eventDayCount > 0 ? `${eventDayCount} 天` : '尚未設定',
      hoursText: '尚未設定',
      breakText: '—',
    };
  }

  const dateText = days.map((day) => shortDateWithWeekday(day.date)).join('、');
  const first = days[0];
  const sameHours = days.every(
    (day) => day.startMinute === first.startMinute && day.endMinute === first.endMinute,
  );
  const hoursText = sameHours
    ? `${formatClockMinute(first.startMinute)}–${formatClockMinute(first.endMinute)}`
    : '各天不同';

  const formatBreaks = (day: OrganizerFlowDaySummary) =>
    day.breaks
      .map((entry) => `${formatClockMinute(entry.startMinute)}–${formatClockMinute(entry.startMinute + entry.durationMinutes)}`)
      .join('、');
  const firstBreaks = formatBreaks(first);
  const sameBreaks = days.every((day) => formatBreaks(day) === firstBreaks);
  const breakText = !sameBreaks ? '各天不同' : firstBreaks || '無';

  return { dateText, hoursText, breakText };
}

function drawCellSummary(division: OrganizerFlowDivision): { done: boolean; label: string } {
  if (division.stageCount === 0) return { done: false, label: '—' };
  switch (division.drawState) {
    case 'drawn':
      return { done: true, label: '已抽籤' };
    case 'not-needed':
      return { done: true, label: '不用抽籤' };
    case 'stale':
      return { done: false, label: '需重新抽籤' };
    default:
      return { done: false, label: '尚未抽籤' };
  }
}

function SmallDot({ done }: { done: boolean }) {
  return (
    <span
      className={`${styles.overviewDot} ${done ? styles.dotDone : styles.dotPending}`}
      aria-hidden="true"
    >
      {done ? <Icon name="check" size={14} /> : null}
    </span>
  );
}

export function OverviewDrawerContent({
  snapshot,
  onNavigate,
}: {
  snapshot: OrganizerFlowSnapshot;
  onNavigate?: () => void;
}) {
  const sorted = [...snapshot.divisions].sort((a, b) => a.divisionOrder - b.divisionOrder);
  const { dateText, hoursText, breakText } = summarizeDays(snapshot.days, snapshot.eventDayCount);
  const base = `/t/${snapshot.tournamentId}`;

  return (
    <div className={styles.overviewBody}>
      <div className={styles.overviewShared}>
        <div>
          <small>日期</small>
          <b>{dateText}</b>
        </div>
        <div>
          <small>每天</small>
          <b>{hoursText}</b>
        </div>
        <div>
          <small>午休</small>
          <b>{breakText}</b>
        </div>
        <div>
          <small>場地</small>
          <b>{snapshot.courtCount} 面</b>
        </div>
        <Link
          href={`${base}?step=resources`}
          className={styles.overviewEditLink}
          onClick={onNavigate}
        >
          <Icon name="pencil" size={14} />
          修改
        </Link>
      </div>

      <table className={styles.overviewTable}>
        <thead>
          <tr>
            <th aria-label="組別" />
            <th>隊伍</th>
            <th>賽制</th>
            <th>抽籤</th>
            <th>賽程</th>
            <th>尚缺</th>
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr>
              <th scope="row">尚無組別</th>
              <td colSpan={5} className={styles.overviewMissing}>
                <Link
                  href={`${base}?step=divisions`}
                  className={styles.overviewCellLink}
                  onClick={onNavigate}
                >
                  <span>尚無組別，請先到「組別」新增。</span>
                  <Icon name="chevron-right" size={14} />
                </Link>
              </td>
            </tr>
          ) : (
            sorted.map((division) => {
              const teams = overviewRoster(division);
              const stagesDone = division.stageCount > 0;
              const draw = drawCellSummary(division);
              const scheduleDone = isDivisionScheduleDone(division);
              const scheduleHref = divisionRailItemHref('generate', snapshot.tournamentId, division);

              return (
                <tr key={division.id}>
                  <th scope="row">{division.name}</th>
                  <td>
                    <Link
                      href={divisionTeamsPath(snapshot.tournamentId, division.id)}
                      className={styles.overviewCellLink}
                      onClick={onNavigate}
                    >
                      <SmallDot done={teams.done} />
                      <span>{teams.label}</span>
                      <Icon name="chevron-right" size={14} />
                    </Link>
                  </td>
                  <td>
                    <Link
                      href={divisionStagesPath(snapshot.tournamentId, division.id)}
                      className={styles.overviewCellLink}
                      onClick={onNavigate}
                    >
                      <SmallDot done={stagesDone} />
                      <span>
                        {division.stageSummary
                          ?? (stagesDone ? `${division.stageCount} 個階段` : '尚未設定賽制')}
                      </span>
                      <Icon name="chevron-right" size={14} />
                    </Link>
                  </td>
                  <td>
                    <Link
                      href={divisionStagesPath(snapshot.tournamentId, division.id)}
                      className={styles.overviewCellLink}
                      onClick={onNavigate}
                    >
                      <SmallDot done={draw.done} />
                      <span>{draw.label}</span>
                      <Icon name="chevron-right" size={14} />
                    </Link>
                  </td>
                  <td>
                    <Link
                      href={scheduleHref}
                      className={styles.overviewCellLink}
                      onClick={onNavigate}
                    >
                      <SmallDot done={scheduleDone} />
                      <span>
                        {scheduleDone
                          ? (division.scheduleSummary ?? `${division.matchCount} 場`)
                          : '尚未產生'}
                      </span>
                      <Icon name="chevron-right" size={14} />
                    </Link>
                  </td>
                  <td className={styles.overviewMissing}>
                    {overviewMissingItem(division)}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

export function SetupOverviewDrawer({
  open,
  onClose,
  snapshot,
  topOffset,
  returnFocusRef,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: OrganizerFlowSnapshot;
  topOffset: number;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="設定總覽"
      width={900}
      topOffset={topOffset}
      returnFocusRef={returnFocusRef}
    >
      <OverviewDrawerContent snapshot={snapshot} onNavigate={onClose} />
    </Drawer>
  );
}
