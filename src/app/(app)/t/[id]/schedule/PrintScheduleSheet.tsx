import { PrintPage, PrintTable } from '@/ds';
import type { EventDay } from '@/lib/divisions/types';
import { rangeText } from '@/lib/print/page-range';
import { truncateTeamName } from '@/lib/print/team-name';
import { formatClock } from '@/lib/stages/config';
import { scheduleMatchLabel } from '@/lib/stages/schedule-view-model';
import styles from '../schedule-step/InspectionPrint.module.css';
import { dayLocalMinute, type MatchView } from './model';

const groupFontSize = 14;
// The 122px column includes 6px of padding on each side and a 1px inline border.
const groupContentWidth = 122 - 2 * 6 - 1;
// A4 WebKit body rules are 23.23pt apart for a one-line row and 35.22pt apart
// for a two-line group label. Convert points to CSS pixels at 4/3 scale.
const singleLineRowHeight = 31;
const wrappedGroupRowHeight = 47;
const wrappedTimeOrBreakHeight = 53; // Two 22px lines, 8px padding and 1px border.
const slotDividerExtraHeight = 3; // 4px replaces the 1px rule included in the measured rows.
// These budgets leave room for the heading, page gap and table frame.
const firstPageBodyHeight = 821;
const continuationBodyHeight = 857;

const headers = ['場次', '時間', '場地', '組別', '隊伍 A', '隊伍 B', '成績'];
const tableHeader = <tr>{headers.map((label, index) =>
  <th scope="col" key={label}
    className={index < 3 || index === 6 ? styles.centered : undefined}>{label}</th>,
)}</tr>;

type ScheduleGroup = { key: string; time: string; rows: MatchView[]; continued?: boolean } | { key: string; breakLabel: string };

function scheduleRange(page: ScheduleGroup[]) {
  const numbers = page.flatMap(group => 'rows' in group
    ? group.rows.flatMap(row => row.matchNo === null ? [] : [row.matchNo])
    : []);
  if (numbers.length) return `場次 ${rangeText(Math.min(...numbers), Math.max(...numbers))}`;
  const labels = page.map(group => 'breakLabel' in group ? group.breakLabel : group.time === '—' ? '輪空' : group.time);
  return labels.length ? rangeText(labels[0], labels[labels.length - 1]) : '尚無賽程';
}

function printGroupLabel(view: MatchView) {
  // Keeping both stage and round in this column adds pages to the schedule.
  const title = view.printTitle ? view.printTitle.round ?? view.stageName : null;
  return [view.divisionName, title].filter(Boolean).join(' · ');
}

function matchRowHeight(view: MatchView) {
  const label = printGroupLabel(view).replace(/[ \t\r\n\f]+/g, ' ').trim();
  let widthEm = 0;
  for (const character of label) {
    if (character === '·') widthEm += 0.5;
    // The sample PDF's 14px Saira spaces are 3.28px wide.
    else if (character === ' ') widthEm += 0.25;
    else if (character >= ' ' && character <= '~') widthEm += 0.55;
    else widthEm += 1;
  }
  return widthEm * groupFontSize <= groupContentWidth ? singleLineRowHeight : wrappedGroupRowHeight;
}

function scheduleGroups(views: readonly MatchView[], breaks: EventDay['breaks']): ScheduleGroup[] {
  const byMinute = new Map<number, MatchView[]>();
  const untimed: MatchView[] = [];
  const byes: MatchView[] = [];
  const ordered = [...views].sort((a, b) =>
    (a.court ?? Infinity) - (b.court ?? Infinity) || (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity));

  for (const row of ordered) {
    if (row.walkover || row.availability.kind === 'bye') {
      byes.push(row);
    } else if (row.minute === null) {
      untimed.push(row);
    } else {
      const minute = dayLocalMinute(row.minute);
      const group = byMinute.get(minute) ?? [];
      group.push(row);
      byMinute.set(minute, group);
    }
  }

  const scheduled = [
    ...breaks.map(({ label, startMinute, durationMinutes }, index) => {
      const end = startMinute + durationMinutes;
      return {
        key: `break-${index}`, minute: startMinute,
        breakLabel: `${formatClock(startMinute)}–${end === 1440 ? '24:00' : formatClock(end)} ${label?.trim() || '休息'} · 不排賽`,
      };
    }),
    ...[...byMinute].map(([minute, rows]) => ({
      key: `slot-${minute}`, minute, rows,
      time: `${rows.some(row => !row.exactTime) ? '約 ' : ''}${formatClock(minute)}`,
    })),
  ].sort((a, b) => a.minute - b.minute);

  return [
    ...scheduled,
    ...(untimed.length > 0 ? [{ key: 'untimed', time: '時間未定', rows: untimed }] : []),
    ...(byes.length > 0 ? [{ key: 'byes', time: '—', rows: byes }] : []),
  ];
}

function paginateSchedule(groups: ScheduleGroup[], bodyHeight: { first: number; continuation: number }) {
  let page: ScheduleGroup[] = [];
  const pages = [page];
  let budget = bodyHeight.first;
  let usedHeight = 0;

  const nextPage = () => {
    page = [];
    pages.push(page);
    budget = bodyHeight.continuation;
    usedHeight = 0;
  };
  const dividerHeight = () => page.length > 0 ? slotDividerExtraHeight : 0;
  const remainingHeight = () => budget - usedHeight - dividerHeight();
  const add = (group: ScheduleGroup, height: number) => {
    usedHeight += height + dividerHeight();
    page.push(group);
  };

  for (const group of groups) {
    if ('breakLabel' in group) {
      if (page.length > 0 && wrappedTimeOrBreakHeight > remainingHeight()) nextPage();
      add(group, wrappedTimeOrBreakHeight);
      continue;
    }

    const rowHeights = group.rows.map(matchRowHeight);
    const minHeight = group.time === '時間未定' || group.time.startsWith('約 ')
      ? wrappedTimeOrBreakHeight
      : singleLineRowHeight;

    let start = 0;
    while (start < rowHeights.length) {
      const available = remainingHeight();
      let end = start;
      let height = 0;
      while (end < rowHeights.length && Math.max(minHeight, height + rowHeights[end]) <= available) {
        height += rowHeights[end++];
      }

      // Start the slot on the next page when only one of its rows fits here.
      if (page.length > 0 && end - start < Math.min(2, rowHeights.length - start)) {
        nextPage();
        continue;
      }
      // Keep the last row with its predecessor when the slot spans pages.
      if (rowHeights.length - end === 1 && end - start >= 2) height -= rowHeights[--end];
      // A row can still be printed when the first-page title exceeds its budget.
      if (end === start) height = rowHeights[end++];
      add({ ...group, rows: group.rows.slice(start, end), continued: start > 0 }, Math.max(minHeight, height));
      start = end;
      if (start < rowHeights.length) nextPage();
    }
  }
  return pages;
}

function MatchRow({ view, time, rowSpan, continued, separator }: {
  view: MatchView; time?: string; rowSpan?: number; continued?: boolean; separator: boolean;
}) {
  const entry = view.scoreEntry;
  const bye = view.walkover || view.availability.kind === 'bye';
  const { scoreA, scoreB } = entry;
  const hasScore = !bye && entry.status === 'done' && scoreA !== null && scoreB !== null;
  const winner = hasScore ? Math.sign(scoreA - scoreB) : 0;
  const printSourceA = entry.teamAId === null ? view.printSources?.a : null;
  const printSourceB = entry.teamBId === null ? view.printSources?.b : null;
  const byeSideA = entry.teamAId === null && (entry.teamBId !== null || (!printSourceA && !!printSourceB));
  const groupLabel = printGroupLabel(view);

  return <tr data-print-match-id={view.id} data-print-bye={bye ? '' : undefined}
    data-print-separator={separator ? '' : undefined}>
    <td className={styles.number}>{scheduleMatchLabel(view.matchNo) ?? '—'}</td>
    {time !== undefined && <td rowSpan={rowSpan} className={styles.time}
      data-print-continued-time={continued ? '' : undefined}>{time}</td>}
    <td className={styles.number}>{view.court ?? '—'}</td>
    <td className={styles.group}><span title={groupLabel}>{groupLabel}</span></td>
    {view.reserved ? <><td className={styles.pending}>時段預留，尚未配對</td><td /></> : <>
      <td className={styles.team}><span data-pending={entry.teamAId === null || undefined} data-winner={winner > 0 || undefined}>
        {bye && byeSideA ? '輪空' : printSourceA ?? truncateTeamName(view.teamA)}
      </span></td>
      <td className={styles.team}><span data-pending={entry.teamBId === null || undefined} data-winner={winner < 0 || undefined}>
        {bye && !byeSideA ? '輪空' : printSourceB ?? truncateTeamName(view.teamB)}
      </span></td>
    </>}
    <td className={styles.score}>{bye ? '—' : hasScore ? <>
      <span data-winner={winner > 0 || undefined}>{scoreA}</span>{' : '}
      <span data-winner={winner < 0 || undefined}>{scoreB}</span>
    </> : null}</td>
  </tr>;
}

export function PrintScheduleSheet({ eventName, dayTitle, detail, views, breaks = [], continuation = false }: {
  eventName: string;
  dayTitle: string;
  detail: string;
  views: readonly MatchView[];
  breaks?: EventDay['breaks'];
  continuation?: boolean;
}) {
  // Reserve additional line height for long first-page titles and division details.
  const extraTitleHeight = Math.max(0, Math.ceil(eventName.length / 24) - 1) * 32.2;
  const extraDetailHeight = Math.max(0, Math.ceil(detail.length / 30) - 1) * 19.6;
  const firstBudget = continuation ? continuationBodyHeight : firstPageBodyHeight - extraTitleHeight - extraDetailHeight;
  const pages = paginateSchedule(scheduleGroups(views, breaks), {
    first: firstBudget, continuation: continuationBodyHeight,
  });

  return pages.map((page, pageIndex) => <PrintPage key={pageIndex} eventName={eventName}
    documentName={`賽程表 · ${dayTitle}`} detail={detail} range={scheduleRange(page)}
    className={`schedule-print-sheet ${styles.schedulePage}`}>
    <div className={styles.tableBlock}>
      <PrintTable className={styles.table} data-print-schedule-table="" header={tableHeader}>
        {page.length === 0 && <tbody><tr><td colSpan={7} className={styles.pending}>此範圍尚無賽程。</td></tr></tbody>}
        {page.map((group, groupIndex) => <tbody key={group.key}>
          {'breakLabel' in group
            ? <tr data-print-separator={groupIndex > 0 ? '' : undefined}><td colSpan={7}>{group.breakLabel}</td></tr>
            : group.rows.map((view, index) => <MatchRow key={view.id} view={view}
              time={index === 0 ? group.time : undefined} rowSpan={group.rows.length}
              continued={group.continued} separator={groupIndex > 0 && index === 0} />)}
        </tbody>)}
      </PrintTable>
    </div>
  </PrintPage>);
}
