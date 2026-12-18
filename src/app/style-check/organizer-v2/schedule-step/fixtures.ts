import type { EventDay } from '@/lib/divisions/types';
import type { ScheduleDivision } from '@/lib/stages/schedule-overview';
import { summarizeSchedule } from '@/lib/stages/schedule-overview';
import { scheduleAllRail, scheduleDivisionRail } from '@/lib/stages/schedule-rail';
import type { OrganizerFlowSnapshot } from '@/lib/organizer-flow';

export const specimenDays: EventDay[] = ['2026-12-12', '2026-12-13'].map((date, index) => ({
  id: date, dayOrder: index + 1, date, startMinute: 480, endMinute: 1020,
  breaks: [{ startMinute: 720, durationMinutes: 60, label: '午休' }],
}));

export const states = [
  ['all', '453 全部組別'], ['one', '454 單組已產生'], ['over', '482 排不進'],
  ['over-open', '498 排不進原因'], ['partial', '506 部分已產生'], ['one-new', '507 單組尚未產生'],
  ['all-confirm-2', '493 全部重新產生・強度 2'], ['all-confirm-1', '494 全部重新產生・強度 1'],
  ['one-confirm-2', '494 單組重新產生・強度 2'], ['last', '457 最後一組'],
] as const;

const byTime = (dayIndex: number, minute: number) => ({ dayIndex, minute });
const courts = [1, 2, 3, 4, 5, 6, 7, 8];
const names = ['公開組', '全齡組', 'U13'];
const early = [480, 600, 780, 900];
const finalRounds = [[480, 560, 640, 840], [480, 560, 780, 910], []];
const endTimes = [910, 980, 930];

export function specimen(state: string) {
  const isOver = state === 'over' || state === 'over-open';
  const selectedId = state === 'one-new' ? '2' : state === 'one' || state === 'one-confirm-2' ? '1'
    : state === 'last' ? '3' : null;
  const divisions = names.map((name, index): ScheduleDivision => {
    const id = String(index + 1);
    const first = `${id}-1`;
    const second = `${id}-2`;
    const isU13 = index === 2;
    const overflow = isOver && isU13 ? { date: specimenDays[1].date, minute: 1120, closingMinute: 1020, minutes: 100 } : null;
    const generated = state === 'one' || state.includes('confirm') || (state === 'last' && index !== 1)
      || (state === 'partial' || state === 'one-new') && index === 0;
    const start = byTime(0, 480);
    const end = overflow ? byTime(1, overflow.minute) : byTime(isU13 ? 0 : 1, endTimes[index]);
    const stages: ScheduleDivision['stages'] = [{
      id: first, order: 1, label: isU13 ? '單一循環' : '預賽 · 分組雙敗', final: false,
      matchCount: isU13 ? 19 : 40, start, end: isU13 ? end : byTime(0, index === 0 ? 970 : 1000), courts,
    }];
    if (!isU13) stages.push({
      id: second, order: 2, label: '決賽 · 單敗 16 強', final: true, matchCount: 15,
      start: byTime(1, 480), end, courts,
    });
    const roundTimes = isU13 ? overflow ? [480, 540, 600, 660, 780, 840, 900, 960] : [480, 550, 620, 780, 830, 880] : early;
    const rounds = roundTimes.map((minute, round) => ({
      ...byTime(0, minute), stageId: first, round: round + 1, label: `預賽 第 ${round + 1} 輪`,
    }));
    if (overflow) rounds.push(...roundTimes.map((minute, round) => ({
      ...byTime(1, minute), stageId: first, round: round + 9, label: `第 ${round + 9} 輪`,
    })));
    rounds.push(...finalRounds[index].map((minute, round) => ({
      ...byTime(1, minute), stageId: second, round: round + 1, label: ['16 強', '8 強', '4 強', '冠亞軍'][round],
    })));
    return {
      id, name, divisionOrder: index + 1, generation: { state: generated ? 'generated' : 'ready', partial: false, checksFailed: false },
      fit: overflow ? 'unplaced' : 'fits', matchCount: isU13 ? 19 : 55, start, end, overflow,
      unplaced: overflow ? 4 : 0, stages, rounds,
      spans: overflow ? [0, 1].map(dayIndex => ({ stageId: first, dayIndex, start: 480, end: 1020, final: false }))
        : stages.flatMap(stage => stage.start && stage.end ? [{ stageId: stage.id, dayIndex: stage.start.dayIndex,
          start: stage.start.minute, end: stage.end.minute, final: stage.final }] : []),
    };
  });
  const overview = summarizeSchedule(divisions, specimenDays, 8);
  const generated = divisions.filter(division => division.generation.state === 'generated');
  const snapshot: OrganizerFlowSnapshot = {
    tournamentId: 'schedule-step', isPublic: false, eventDayCount: 2, courtCount: 8,
    matchCount: generated.reduce((sum, division) => sum + division.matchCount, 0), completedMatchCount: 0,
    generateRail: scheduleAllRail(overview),
    divisions: divisions.map((division, index) => ({
      id: division.id, name: division.name, divisionOrder: division.divisionOrder, teamCount: [32, 32, 12][index],
      stageCount: division.stages.length, completedMatchCount: 0, resourcesReady: true, rosterConfirmed: true,
      matchCount: generated.includes(division) ? division.matchCount : 0, scheduleGenerated: generated.includes(division),
      generateRail: scheduleDivisionRail(division, specimenDays),
    })),
  };
  return { selectedId, overview, snapshot };
}
