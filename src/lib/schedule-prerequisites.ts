import type { EventSchedule } from '@/lib/divisions/types';

export interface SchedulePrerequisiteItem {
  key: string;
  label: string;
  ready: boolean;
  detail: string;
  href: string;
  applyAllDivisionId?: string;
}

export interface SchedulePrerequisiteModel {
  ready: boolean;
  items: SchedulePrerequisiteItem[];
}

export type ResourceFormField = readonly [name: string, value: string];

/** Formats a stored resource minute for forms, including the 24:00 end sentinel. */
export function formatResourceClock(value: number | null): string {
  if (value === null) return '';
  if (value === 24 * 60) return '24:00';
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

/** Produces one complete replacement request for the existing atomic server action. */
export function applyAllResourceFields(
  tournamentId: string,
  divisionId: string,
  revision: number,
  schedule: EventSchedule,
): ResourceFormField[] {
  const division = schedule.divisions.find((entry) => entry.id === divisionId);
  const overrideFields = schedule.days.flatMap((day, dayIndex): ResourceFormField[] => {
    if (!division?.dayIndexes.includes(dayIndex)) return [];
    // 保留這一天全部的時段；整天（兩邊都空）不送欄位。只填一邊的舊資料照舊只送
    // 有值的那一邊，由伺服端用場館時間補。
    return division.dayWindows
      .filter((window) => window.eventDayId === day.id
        && (window.startMinute !== null || window.endMinute !== null))
      .flatMap((window, n): ResourceFormField[] => [
        ...(window.startMinute === null
          ? []
          : [[`dayWindow:${day.id}:${n}:start`, formatResourceClock(window.startMinute)] as ResourceFormField]),
        ...(window.endMinute === null
          ? []
          : [[`dayWindow:${day.id}:${n}:end`, formatResourceClock(window.endMinute)] as ResourceFormField]),
      ]);
  });

  return [
    ['tournamentId', tournamentId],
    ['divisionId', divisionId],
    ['revision', String(revision)],
    ...schedule.courts.map((court): ResourceFormField => ['courtIds', court.id]),
    ...schedule.days.map((day): ResourceFormField => ['dayIds', day.id]),
    ...overrideFields,
  ];
}

/** Builds the user-facing resource checklist without weakening the generator gate. */
export function schedulePrerequisites(
  schedule: EventSchedule,
  generatorBlockedReason: string | null,
): SchedulePrerequisiteModel {
  const hasDays = schedule.days.length > 0;
  const hasCourts = schedule.courts.length > 0;
  const hasDivisions = schedule.divisions.length > 0;
  const courtNos = new Set(schedule.courts.map((court) => court.courtNo));
  const allocationItems: SchedulePrerequisiteItem[] = [];

  for (const division of schedule.divisions) {
    const href = `#division-resources-${division.id}`;
    const canApplyAll = hasDays && hasCourts ? division.id : undefined;
    const hasAssignedDay = division.dayIndexes.some(
      (index) => Number.isInteger(index) && index >= 0 && index < schedule.days.length,
    );
    const hasAssignedCourt = division.courtNos.some((courtNo) => courtNos.has(courtNo));
    let offeredApplyAll = false;

    if (!hasAssignedDay) {
      offeredApplyAll = canApplyAll !== undefined;
      allocationItems.push({
        key: `${division.id}-days`,
        label: `${division.name} · 比賽日配給`,
        ready: false,
        detail: `${division.name}尚未配給比賽日。`,
        href,
        ...(canApplyAll === undefined ? {} : { applyAllDivisionId: canApplyAll }),
      });
    }

    if (!hasAssignedCourt) {
      allocationItems.push({
        key: `${division.id}-courts`,
        label: `${division.name} · 場地配給`,
        ready: false,
        detail: `${division.name}尚未配給場地。`,
        href,
        ...(canApplyAll === undefined || offeredApplyAll
          ? {}
          : { applyAllDivisionId: canApplyAll }),
      });
    }

    if (hasAssignedDay && hasAssignedCourt) {
      allocationItems.push({
        key: `${division.id}-resources`,
        label: `${division.name} · 資源配給`,
        ready: true,
        detail: '已配給比賽日與場地。',
        href,
      });
    }
  }
  const resourceReady =
    hasDays && hasCourts && hasDivisions && allocationItems.every((item) => item.ready);
  const generatorItem: SchedulePrerequisiteItem[] =
    resourceReady && generatorBlockedReason !== null
      ? [
          {
            key: 'generator',
            label: '其他產生條件',
            ready: false,
            detail: generatorBlockedReason,
            href: '#division-readiness',
          },
        ]
      : [];

  return {
    ready: resourceReady && generatorBlockedReason === null,
    items: [
      {
        key: 'event-days',
        label: '比賽日',
        ready: hasDays,
        detail: hasDays ? `已設定 ${schedule.days.length} 天。` : '尚未設定任何比賽日。',
        href: '#event-days',
      },
      {
        key: 'courts',
        label: '場地',
        ready: hasCourts,
        detail: hasCourts ? `已設定 ${schedule.courts.length} 面。` : '尚未設定任何場地。',
        href: '#courts',
      },
      {
        key: 'divisions',
        label: '組別',
        ready: hasDivisions,
        detail: hasDivisions ? `已建立 ${schedule.divisions.length} 個組別。` : '尚未建立任何組別。',
        href: '#divisions',
      },
      ...allocationItems,
      ...generatorItem,
    ],
  };
}
