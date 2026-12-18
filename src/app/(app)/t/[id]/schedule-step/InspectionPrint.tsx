import type { EventSchedule } from '@/lib/divisions/types';
import { shortDateWithWeekday } from '@/lib/divisions/board';
import type { ScheduleInspection, ScheduleViewSelection } from '@/lib/stages/schedule-view-model';
import { PrintDocument } from '@/lib/print/PrintDocument';
import { PrintScheduleSheet } from '../schedule/PrintScheduleSheet';
import styles from './InspectionPrint.module.css';

export { PrintBracketSheets as BracketInspectionPrint } from '../bracket/PrintBracketSheets';

export function ScheduleInspectionPrint({ schedule, eventName, query, data, dates }: {
  schedule: EventSchedule;
  eventName: string;
  venue: string | null;
  query: ScheduleViewSelection;
  data: ScheduleInspection;
  dates?: ReadonlySet<string>;
}) {
  const { selection, view } = query;
  const division = schedule.divisions.find(entry => entry.divisionOrder === selection.divisionOrder);
  const detail = `${division?.name ?? '全部組別'} · ${division?.courtNos.length ?? schedule.courts.length} 個場地`;
  const undated = [...data.undatedPrintMatches, ...data.undatedPrintByes];
  const firstDayIndex = dates ? schedule.days.findIndex(day => dates.has(day.date)) : 0;
  return <div className={styles.schedulePrint}>
    <PrintDocument>
      {schedule.days.map((day, dayIndex) => {
        if (dates && !dates.has(day.date)) return null;
        if (view !== 'list' && selection.dayIndex !== dayIndex) return null;
        const dayData = data.tableByDay[dayIndex];
        const rows = view === 'list' ? dayData.listPrintRows : dayData.printRows;
        return <PrintScheduleSheet key={day.id} eventName={eventName} detail={detail}
          dayTitle={shortDateWithWeekday(day.date)} breaks={day.breaks}
          continuation={view === 'list' && dayIndex !== firstDayIndex}
          views={rows.filter(row => (selection.divisionOrder === null || row.divisionOrder === selection.divisionOrder)
            && (!dates || row.minute !== null || row.walkover))} />;
      })}
      {view === 'list' && !dates && data.outsidePrintDays.map(({ date, printRows }, index) =>
        <PrintScheduleSheet key={date} eventName={eventName} detail={detail}
          continuation={schedule.days.length > 0 || index > 0}
          dayTitle={`${shortDateWithWeekday(date)} · 時段外`} views={printRows} />)}
      {view === 'list' && !dates && undated.length > 0 &&
        <PrintScheduleSheet eventName={eventName} detail={detail} dayTitle="比賽日未定" views={undated}
          continuation={schedule.days.length > 0 || data.outsidePrintDays.length > 0} />}
    </PrintDocument>
  </div>;
}
